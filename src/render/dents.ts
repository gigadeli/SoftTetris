import { CELLS, WIDE, WIDES, type BlobId } from '../game/types'
import type { SoftBody } from '../physics/body'
import type { Contact } from '../physics/world'
import { LOOK } from '../tuning'
import { WIDE_GLSL } from './liquid'

/** 一度に描く沈みの数。面が広いほど触れる所も増えるので、広さに合わせる */
export const limit = (cells: number): number => Math.round((24 * cells) / 16)
export const MAX_DENTS = limit(Math.max(...WIDES) ** 2)
/** 沈みが上へ届く高さ、上へ1マスごとに横へ広がる割合(載った側は曲がらず全体で沈む)、下へ届く深さ、横へ張り出す厚み、その上を絞って体積を保つ割合、台座の上で消える高さ、壁の手前で張り出しをやめる幅(マス) */
const UP = 6, SPREAD = 0.9, DOWN = 0.9, LIP = 0.62, WAIST = 0.95, FLOOR = 0.8, WALL = 0.35

type Dent = { x: number; y: number; z: number; rx: number; rz: number; depth: number; aim: number; skirt: number }

/**
 * 支えの面が沈む表示。物理が報告する潰れを、接触面のまわりの滑らかな空間のたわみに直す。
 * 上下のゼリーと気泡に同じたわみを掛けるので、合わせ目は開かず、めり込みもしない。
 * 表示だけの処理で、粒子・接触・音へは何も戻さない。
 */
export class Dents {
  /** シェーダーへ渡す [中心xyz, 深さ] と [半幅x, 半幅z, 裾の張り出し, 0] */
  readonly a = new Float32Array(MAX_DENTS * 4)
  readonly b = new Float32Array(MAX_DENTS * 4)
  count = 0
  private touch = new Map<number, { pair: number; y: number; press: number }>()
  private all = new Map<string, Dent>()
  private held: Support[] = []
  private layout = ''
  private frozen: readonly number[] = []

  clear(): void { this.touch.clear(); this.all.clear(); this.held = []; this.layout = ''; this.frozen = []; this.count = 0 }

  /** 層が溶けるあいだ、この高さにある沈みをそのまま保つ。空にすると、支えを失った沈みがゆっくり戻り始める */
  freeze(planes: readonly number[]): void { this.frozen = planes }

  /** 上下に押し合う接触の潰れだけを覚える */
  feel(contacts: readonly Contact[]): void {
    for (const c of contacts) {
      if (c.phase === 'end' || c.pair[1] === 'wall' || Math.abs(c.normal[1]) < 0.35) this.touch.delete(c.id)
      else this.touch.set(c.id, { pair: pairKey(c.pair[0], typeof c.pair[1] === 'number' ? c.pair[1] : FLOORED), y: c.point[1], press: c.compression })
    }
  }

  update(dt: number, bodies: Iterable<SoftBody>): void {
    const rest: SoftBody[] = []
    let layout = ''
    for (const b of bodies) if (b.mode === 'rest') { rest.push(b); layout += `${b.id}:${b.aimPos.join()};` }
    if (layout !== this.layout) { this.layout = layout; this.held = supports(rest); this.inherit() }

    const on = new Set(this.held.map(s => s.key))
    for (const [key, d] of this.all) if (!on.has(key)) d.aim = this.frozen.includes(d.y) ? d.depth : 0
    for (const s of this.held) {
      let press = 0
      for (const t of this.touch.values()) if (t.pair === s.pair && Math.abs(t.y - s.at.y) < 0.5) press = Math.max(press, t.press)
      // 台座は沈まないので、着地の勢いの間だけ足元をつぶす
      const aim = s.at.y === 0 ? Math.min(LOOK.dentMax, LOOK.dentFloor * Math.max(0, press - 0.02)) : Math.min(LOOK.dentMax, LOOK.dentRest + LOOK.dent * press), d = this.all.get(s.key)
      if (d) Object.assign(d, s.at, { aim })
      else if (aim > 0) this.all.set(s.key, { ...s.at, depth: 0, aim, skirt: 0 })
    }
    // 支えを失った沈みは、塊が落ち始める速さを追い越さない速さで戻す
    const k = 1 - Math.exp(-dt * LOOK.dentRate), loose = 1 - Math.exp(-dt * LOOK.dentLoose), cling = 1 - Math.exp(-dt * LOOK.dentCling)
    for (const [key, d] of this.all) {
      d.depth = Math.abs(d.aim - d.depth) > 2e-4 ? d.depth + (d.aim - d.depth) * (on.has(key) ? k : loose) : d.aim
      // 足元の裾は、押されるとすぐ広がり、戻るときは面に粘って最後まで残る
      const out = d.aim * LOOK.dentFlare
      d.skirt = Math.abs(out - d.skirt) > 2e-4 ? d.skirt + (out - d.skirt) * (out > d.skirt ? k : cling) : out
      if (d.aim === 0 && d.depth < 1e-3 && d.skirt < 1e-3) this.all.delete(key)
    }
    // 上限を超えたら、選に漏れた中で最も深い分を全体から引く。順位が入れ替わっても沈みが飛ばない
    const top = [...this.all.values()].sort((p, q) => q.depth - p.depth), most = limit(CELLS), spill = top[most]?.depth ?? 0
    this.count = Math.min(top.length, most)
    for (let i = 0; i < this.count; i++) {
      const d = top[i]!
      this.a.set([d.x, d.y, d.z, d.depth - spill], i * 4); this.b.set([d.rx, d.rz, Math.max(0, d.skirt - spill * LOOK.dentFlare), 0], i * 4)
    }
  }

  /** 塊が切れて番号が変わっても、同じ場所の沈みは深さを引き継ぐ */
  private inherit(): void {
    const on = new Set(this.held.map(s => s.key)), used = new Set<string>()
    for (const s of this.held) {
      if (this.all.has(s.key)) continue
      let depth = 0, skirt = 0
      for (const [key, d] of this.all) {
        if (on.has(key) || d.y !== s.at.y || Math.abs(d.x - s.at.x) > (d.rx + s.at.rx) * 0.5 || Math.abs(d.z - s.at.z) > (d.rz + s.at.rz) * 0.5) continue
        depth = Math.max(depth, d.depth); skirt = Math.max(skirt, d.skirt); used.add(key)
      }
      if (depth) this.all.set(s.key, { ...s.at, depth, aim: depth, skirt })
    }
    for (const key of used) this.all.delete(key)
  }
}

/** 台座を相手にした接触の番号 */
const FLOORED = -1
const pairKey = (p: BlobId, q: BlobId): number => Math.max(p, q) * 2 ** 24 + Math.min(p, q)

type Support = { key: string; pair: number; at: Omit<Dent, 'depth' | 'aim' | 'skirt'> }
/** 静止位置で上に載っている組と、その足場の広がり */
function supports(bodies: readonly SoftBody[]): Support[] {
  const at = new Map<number, BlobId>(), cell = (x: number, y: number, z: number) => (y * 64 + z) * 64 + x
  const list = bodies.map(b => ({ id: b.id, cells: b.restCells() }))
  for (const { id, cells } of list) for (const c of cells) at.set(cell(...c), id)
  const out = new Map<string, { pair: number; box: [number, number, number, number, number] }>()
  for (const { id, cells } of list) for (const [x, y, z] of cells) {
    const under = y > 0 ? at.get(cell(x, y - 1, z)) : FLOORED
    if (under === undefined || under === id) continue
    const key = `${id},${under},${y}`, b = out.get(key)?.box
    if (b) { b[0] = Math.min(b[0], x); b[1] = Math.max(b[1], x + 1); b[3] = Math.min(b[3], z); b[4] = Math.max(b[4], z + 1) }
    else out.set(key, { pair: pairKey(id, under), box: [x, x + 1, y, z, z + 1] })
  }
  return [...out].map(([key, { pair, box: [x0, x1, y, z0, z1] }]) => ({
    key, pair, at: { x: (x0 + x1) / 2, y, z: (z0 + z1) / 2, rx: (x1 - x0) / 2 + LOOK.dentWidth, rz: (z1 - z0) / 2 + LOOK.dentWidth },
  }))
}

const f = (v: number): string => v.toFixed(4)
/**
 * 頂点シェーダー用。sink(p, n, on) が p を沈め、n をたわみに合わせて傾ける。on は塊ごとの効き 0..1。
 * 足の真下は平らに沈み、外へなだらかに上がって、ふちがわずかに盛り上がる。
 */
export const SINK = WIDE_GLSL + /* glsl */ `
uniform vec4 uDentA[${MAX_DENTS}], uDentB[${MAX_DENTS}];
uniform int uDentN;
vec3 sink(vec3 p, inout vec3 n, float on) {
  if (on <= 0.0 || uDentN == 0) return p;
  vec3 u = vec3(0.0);
  mat3 J = mat3(1.0);                 // J[列][行]
  float fl = clamp(p.y / ${f(FLOOR)}, 0.0, 1.0), ground = fl * fl * (3.0 - 2.0 * fl), dGround = 6.0 * fl * (1.0 - fl) / ${f(FLOOR)};
  vec2 near = min(p.xz, uWide - p.xz) / ${f(WALL)}, room = clamp(near, 0.0, 1.0);
  vec2 dRoom = step(near, vec2(1.0)) * step(vec2(0.0), near) * sign(uWide * 0.5 - p.xz) / ${f(WALL)};
  for (int i = 0; i < uDentN; i++) {
    vec3 q = p - uDentA[i].xyz;
    vec2 R = uDentB[i].xy, e = q.xz / R;
    float wide = 1.0 + ${f(SPREAD)} * max(q.y, 0.0), deep = uDentA[i].w * on;
    e /= wide; R *= wide;
    float s = dot(e, e);
    if (s > 7.0 || abs(q.y) > 4.0) continue;
    float g = exp(-s * s), rim = ${f(LOOK.dentRim)} * exp(-1.2 * (s - 2.0) * (s - 2.0));
    float lat = g - rim, dLat = -2.0 * s * g + 2.4 * (s - 2.0) * rim;
    float H = q.y > 0.0 ? ${f(UP)} : ${f(DOWN)}, ax = exp(-q.y * q.y / (H * H)), dAx = -2.0 * q.y / (H * H) * ax;
    vec2 ds = 2.0 * e / R;
    u.y -= deep * lat * ax * ground;
    J[0].y -= deep * dLat * ds.x * ax * ground;
    J[2].y -= deep * dLat * ds.y * ax * ground;
    J[1].y -= deep * (lat * (dAx * ground + ax * dGround) - (q.y > 0.0 ? dLat * 2.0 * s * ${f(SPREAD)} / wide : 0.0) * ax * ground);
    // 逃げ場のある横へ、合わせ目の肉が張り出す
    float t = q.y * q.y / ${f(LIP * LIP)}, thick = uDentB[i].z * on * exp(-s - t), out_ = thick * (1.0 - ${f(WAIST)} * t);
    vec2 b = out_ * room, side = q.xz * b, wall = q.xz * out_ * dRoom;
    u.xz += side;
    J[0].xz += vec2(b.x + wall.x, 0.0) - side * ds.x;
    J[2].xz += vec2(0.0, b.y + wall.y) - side * ds.y;
    J[1].xz -= q.xz * room * thick * (1.0 + ${f(WAIST)} * (1.0 - t)) * 2.0 * q.y / ${f(LIP * LIP)} - (q.y > 0.0 ? side * 2.0 * s * ${f(SPREAD)} / wide : vec2(0.0));
  }
  n = normalize(transpose(inverse(J)) * n);
  return p + u;
}
`

/** SINK と同じ変位。隙間・裏返り・床抜けが起きないことの検査に使う */
export function sinkAt(d: Dents, p: readonly [number, number, number]): [number, number, number] {
  const [x, y, z] = p, o: [number, number, number] = [x, y, z]
  const c1 = (v: number) => Math.min(1, Math.max(0, v)), fl = c1(y / FLOOR), ground = fl * fl * (3 - 2 * fl)
  for (let i = 0; i < d.count; i++) {
    const [cx, cy, cz, deep] = d.a.subarray(i * 4, i * 4 + 4) as unknown as [number, number, number, number]
    const rx = d.b[i * 4]!, rz = d.b[i * 4 + 1]!, qx = x - cx, qy = y - cy, qz = z - cz
    const wide = 1 + SPREAD * Math.max(qy, 0), s = ((qx / rx) ** 2 + (qz / rz) ** 2) / wide ** 2
    if (s > 7 || Math.abs(qy) > 4) continue
    const H = qy > 0 ? UP : DOWN
    o[1] -= deep * (Math.exp(-s * s) - LOOK.dentRim * Math.exp(-1.2 * (s - 2) ** 2)) * Math.exp(-((qy / H) ** 2)) * ground
    const t = (qy / LIP) ** 2, b = d.b[i * 4 + 2]! * Math.exp(-s - t) * (1 - WAIST * t)
    o[0] += qx * b * c1(Math.min(x, WIDE - x) / WALL); o[2] += qz * b * c1(Math.min(z, WIDE - z) / WALL)
  }
  return o
}
