import { curve } from '../curve'
import type { V3 } from '../game/types'
import { blended, type Bond, type Side } from '../physics/bonds'
import type { SoftBody } from '../physics/body'
import { field, ISO, project, type Surface } from '../physics/shape'
import { FUSE, LOOK } from '../tuning'

const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
const seen = curve(FUSE.clear)
/** 面がすき間なく重なるよう、合わせ目の頂点を互いに押し込む量 */
const LAP = 0.006
/** 面がつながって見える割合。離れ始めたら、元の丸みへ戻る */
export const joined = (b: Bond): number => (b.state === 'new' ? 0 : blended(b.age) * (b.state === 'on' ? 1 : Math.exp(-(b.parted + b.snapped) / FUSE.relax)))
/** 内側の合わせ目が見えなくなる割合 */
export const cleared = (b: Bond): number => (b.state === 'on' ? seen(b.age) * (1 - smooth(0.05, 0.16, Math.hypot(...b.gap))) : 0)   // ずれて重ならなくなった面は、また見える
/** 形に効いている面か */
const live = (b: Bond): boolean => b.state !== 'new' && (b.state === 'on' || joined(b) >= 0.004 || !!b.core)
/** 点のまわりが、すべて塊で埋まっているか */
const buried = (cells: readonly V3[], p: readonly number[]): boolean => {
  for (let o = 0; o < 8; o++) {
    const x = p[0]! + (o & 1 ? 1e-3 : -1e-3), y = p[1]! + (o & 2 ? 1e-3 : -1e-3), z = p[2]! + (o & 4 ? 1e-3 : -1e-3)
    if (!cells.some(c => x > c[0] && x < c[0] + 1 && y > c[1] && y < c[1] + 1 && z > c[2] && z < c[2] + 1)) return false
  }
  return true
}
const spot = (a: Float32Array, v: number): number => (Math.round(a[v * 3]! * 4000) * 65536 + Math.round(a[v * 3 + 1]! * 4000)) * 65536 + Math.round(a[v * 3 + 2]! * 4000)

const W = LOOK.roundWidth
/** 継ぎ目の影響が届く距離。丸みの幅より外では、つないだ形ともとの形に差がない */
const FROM = W * 1.1, TO = W * 2.1

/** 塊の側から見た、くっついた一面 */
type Grip = { bond: Bond; mine: Side; other: Side; end: 1 | -1; axis: number; dir: number; cell: V3; near: V3[] }
/** 頂点とくっついた面の組ごとに並べる値。k: 影響の強さ、c: 向かいの面へ寄せる割合、u v: 面の中の位置、r: 面の中心からの距離(面の上の頂点だけ。外は負) */
const K = 0, C = 1, U = 2, V = 3, D = 4, STEP = 5

/**
 * くっついた塊の、つなぎ目まわりの形。
 * 二つの塊を一つとみなした丸い面を作り、触れていた時間に応じて、もとの面からそこへ寄せる。
 * 物理の粒子には何も返さない。
 */
export class Weld {
  private grips: Grip[] = []
  private vert = new Int32Array(0)
  private start = new Int32Array(1)
  private hook = new Int32Array(0)
  private link = new Float32Array(0)
  /** 完全にくっついたときの、位置と法線の差(ローカル) */
  private to = new Float32Array(0)
  /** いま表示している差 */
  private now = new Float32Array(0)
  readonly base: Float32Array
  readonly baseN: Float32Array
  /** 頂点ごと・ローカル軸ごとの、合わせ目の見えなさ */
  readonly seam: Float32Array
  /** 行き先の形ができているか。まだなら、いまの形のまま待つ */
  private ready = false
  private moving = true
  /** 形の進みは秒単位でゆっくりなので、毎画面は計算しない。塊ごとに時刻をずらし、同じ画面に集めない */
  private wait = 0
  private level = -1
  /** 合わせ目の頂点を [seam の番号の並び順, 面] で並べたもの。seamAt は並び順から seam の番号を引く */
  private faces = new Int32Array(0)
  private seamAt = new Int32Array(0)
  private peak = new Float64Array(0)

  constructor(private body: SoftBody, private surf: Surface, pos: Float32Array, nor: Float32Array) {
    this.base = pos.slice(); this.baseN = nor.slice()
    this.seam = new Float32Array(surf.pos.length)
  }

  /** 面の組み合わせ。これが同じなら、作り直さなくてよい */
  static key(body: SoftBody, bonds: readonly Bond[]): string {
    let k = ''
    for (const b of bonds) if ((b.a.body === body || b.b.body === body) && live(b)) k += `${b.serial},`
    return k
  }

  /** 面の組み合わせが変わった。いまの形を保ったまま、行き先を作り直す */
  bind(bonds: readonly Bond[]): void {
    const { body, surf } = this, aim = body.aimAxes(), had = new Map(this.grips.map(g => [g.bond, g] as const))
    this.grips = []
    this.ready = true
    for (const b of bonds) for (const [mine, other, end] of [[b.a, b.b, 1], [b.b, b.a, -1]] as const) {
      if (mine.body !== body || !live(b)) continue
      const old = had.get(b)
      if (old && old.mine === mine && (b.state !== 'on' || b.loose)) { this.grips.push(old); continue }
      let axis = 0
      for (let k = 0; k < 3; k++) if (aim[b.axis * 3 + k]) axis = k
      const near: V3[] = [], lo = mine.cell
      // 相手の塊のうち、この面の丸みに関わるマスを自分の座標へ写す。溶けた相手は、触れていたマスだけを覚えている
      const cells = other.body ? other.body.restCells() : [other.world]
      for (const w of cells) {
        const d = [0, 1, 2].map(i => w[i]! - mine.world[i]!), l = [0, 1, 2].map(k => lo[k]! + aim[k]! * d[0]! + aim[3 + k]! * d[1]! + aim[6 + k]! * d[2]!) as unknown as V3
        if (Math.max(Math.abs(l[0] - lo[0]), Math.abs(l[1] - lo[1]), Math.abs(l[2] - lo[2])) < 2.5) near.push(l)
      }
      this.grips.push({ bond: b, mine, other, end, axis, dir: end * aim[b.axis * 3 + axis]!, cell: lo, near })
    }
    // 行き先の形
    const own = new Set(body.cells.map(c => c.join())), all = new Map<string, V3>()
    for (const c of body.cells) all.set(c.join(), c)
    for (const g of this.grips) for (const c of g.near) if (!own.has(c.join())) all.set(c.join(), c)
    const union = [...all.values()], { raw, pos, nor } = surf, n = raw.length / 3
    const was = new Int32Array(n).fill(-1)
    this.vert.forEach((v, i) => { was[v] = i })
    const vert: number[] = [], start = [0], hook: number[] = [], link: number[] = [], to: number[] = [], now: number[] = [], f = new Float64Array(4), m = [0, 0, 0], p = [0, 0, 0], q = [0, 0, 0], cells: V3[] = []
    const faces: number[] = [], seamAt = new Map<number, number>()
    for (let v = 0; v < n; v++) {
      p[0] = raw[v * 3]!; p[1] = raw[v * 3 + 1]!; p[2] = raw[v * 3 + 2]!
      let lock = -1
      const at = hook.length
      for (let i = 0; i < this.grips.length; i++) {
        const g = this.grips[i]!, { axis, dir, cell } = g, dn = Math.abs(p[axis]! - (cell[axis]! + (dir > 0 ? 1 : 0)))
        if (dn >= TO) continue
        let dl = 0, out = 0
        for (let k = 0; k < 3; k++) {
          m[k] = p[k]! - cell[k]! - 0.5
          if (k !== axis) { const o = Math.max(0, Math.abs(m[k]!) - 0.5); dl += o * o; out = Math.max(out, o) }
        }
        const d = Math.sqrt(dn * dn + dl)
        if (d >= TO) continue
        // 接触面の中の位置を、ワールドの並びで表す
        const a = (g.bond.axis + 1) % 3, b = (g.bond.axis + 2) % 3
        const u = aim[a * 3]! * m[0]! + aim[a * 3 + 1]! * m[1]! + aim[a * 3 + 2]! * m[2]!, w = aim[b * 3]! * m[0]! + aim[b * 3 + 1]! * m[1]! + aim[b * 3 + 2]! * m[2]!, on = dn < 1e-4 && out < 1e-4
        if (on) { lock = axis; const k = v * 3 + axis; if (!seamAt.has(k)) seamAt.set(k, seamAt.size); faces.push(seamAt.get(k)!, i) }
        hook.push(i)
        link.push(1 - smooth(FROM, TO, d), 1 - smooth(0, 0.42, d), Math.min(1, Math.max(0, u + 0.5)), Math.min(1, Math.max(0, w + 0.5)), on ? Math.hypot(u, w) : -1)
      }
      const old = was[v]!
      if (hook.length === at && old < 0) continue
      vert.push(v); start.push(hook.length)
      for (let k = 0; k < 6; k++) now.push(old < 0 ? 0 : this.now[old * 6 + k]!)
      if (hook.length === at) { to.push(0, 0, 0, 0, 0, 0); continue }
      cells.length = 0
      for (const c of union) if (Math.abs(p[0] - c[0] - 0.5) < 1 && Math.abs(p[1] - c[1] - 0.5) < 1 && Math.abs(p[2] - c[2] - 0.5) < 1) cells.push(c)
      q[0] = p[0]; q[1] = p[1]; q[2] = p[2]
      // 合わせ目の内側の頂点は面の中に残し、外から見える縁はつないだ面へ載せる。向かいの縁も同じ点から同じ場所へ寄るので、すき間はできない
      const deep = lock >= 0 && buried(cells, p)
      project(cells, q, deep ? lock : -1, deep)
      field(cells, q[0], q[1], q[2], f)
      const len = Math.hypot(f[1]!, f[2]!, f[3]!), ok = len > 0.4 && Math.abs(f[0]! - ISO) < 0.05
      for (let k = 0; k < 3; k++) to.push(q[k]! - pos[v * 3 + k]!)
      for (let k = 0; k < 3; k++) to.push(ok ? -f[k + 1]! / len - nor[v * 3 + k]! : 0)
    }
    this.vert = Int32Array.from(vert); this.start = Int32Array.from(start); this.hook = Int32Array.from(hook); this.link = Float32Array.from(link)
    this.to = Float32Array.from(to); this.now = Float32Array.from(now)
    this.faces = Int32Array.from(faces); this.seamAt = Int32Array.from(seamAt.keys()); this.peak = new Float64Array(seamAt.size)
    this.moving = true; this.level = -1; this.wait = 1
  }

  /** 切り分けられた塊が、親の着ていた形をそのまま引き継ぐ。ローカル座標は親と同じ */
  inherit(from: Weld): void {
    const { raw } = this.surf, n = raw.length / 3, at = new Map<number, number>()
    from.vert.forEach((v, i) => at.set(spot(from.surf.raw, v), i))
    const vert: number[] = [], now: number[] = []
    for (let v = 0; v < n; v++) {
      const i = at.get(spot(raw, v))
      if (i === undefined) continue
      vert.push(v)
      for (let k = 0; k < 6; k++) now.push(from.now[i * 6 + k]!)
      const w = from.vert[i]!
      for (let k = 0; k < 3; k++) this.seam[v * 3 + k] = from.seam[w * 3 + k]!
    }
    this.vert = Int32Array.from(vert); this.now = Float32Array.from(now); this.start = new Int32Array(vert.length + 1)
    this.hook = new Int32Array(0); this.to = new Float32Array(now.length)
    this.ready = false
  }

  /**
   * 表示する形を作る。fresh: もとの面が動いた、dt: 形の時計(0なら止まっている)、later: 形を進めるのは次の画面以降に回す。
   */
  update(dt: number, fresh: boolean, alpha: number, pos: Float32Array, nor: Float32Array, later = false): { shape: boolean; seam: boolean } {
    const { grips, vert, start, hook, link, to, now, body } = this, amount = grips.map(g => joined(g.bond))
    let moved = 0, seam = false
    this.wait += dt
    const due = dt > 0 && !later && this.ready && this.wait >= (fresh ? 1 / 40 : 1 / 15), sum = amount.reduce((s, v) => s + v, 0)
    if (due && (this.moving || Math.abs(sum - this.level) > 0.001)) {
      this.level = sum
      const rate = 1 - Math.exp(-this.wait / 0.07)
      for (let i = 0, o = 0; i < vert.length; i++, o += 6) {
        let sum = 0, all = 0
        for (let e = start[i]!; e < start[i + 1]!; e++) { const k = link[e * STEP + K]!; sum += k * amount[hook[e]!]!; all += k }
        const w = all > 1 ? sum / all : sum
        for (let k = 0; k < 6; k++) {
          const d = to[o + k]! * w - now[o + k]!, a = d < 0 ? -d : d
          if (a > 2e-5) { now[o + k]! += d * rate; if (k < 3 && a > moved) moved = a }
        }
      }
    }
    if (due && (fresh || this.moving || moved > 0)) {
      const { seam: s, faces, seamAt, peak } = this, clear = grips.map(g => cleared(g.bond))
      peak.fill(0)
      for (let e = 0; e < faces.length; e += 2) { const k = faces[e]!, v = clear[faces[e + 1]!]!; if (v > peak[k]!) peak[k] = v }
      for (let i = 0; i < peak.length; i++) { const k = seamAt[i]!, v = peak[i]!; if (Math.abs(s[k]! - v) > 0.004 || (v === 0 && s[k] !== 0)) { s[k] = v; seam = true } }
    }
    const pull = grips.map(g => this.tug(g)), pulled = pull.some(p => p !== null)
    if (due) { this.wait = (this.body.id % 5) * 0.002; this.moving = moved > 1e-4 }
    if (!fresh && !pulled && !(due && moved > 4e-4)) return { shape: false, seam }
    const [r0, r1, r2, r3, r4, r5, r6, r7, r8] = body.R as unknown as readonly number[] as [number, number, number, number, number, number, number, number, number], { base, baseN } = this, gaps = grips.map((g, i) => (g.bond.state === 'on' && amount[i]! > 0.001 ? gap(g, alpha) : null))
    if (fresh) { pos.set(base); nor.set(baseN) }
    for (let i = 0, o = 0; i < vert.length; i++, o += 6) {
      const v = vert[i]! * 3, a = now[o]!, b = now[o + 1]!, c = now[o + 2]!, d = now[o + 3]!, e = now[o + 4]!, f = now[o + 5]!
      let x = base[v]! + r0 * a + r1 * b + r2 * c, y = base[v + 1]! + r3 * a + r4 * b + r5 * c, z = base[v + 2]! + r6 * a + r7 * b + r8 * c
      let best = 0, bx = 0, by = 0, bz = 0
      for (let q = start[i]!; q < start[i + 1]!; q++) {
        const j = hook[q]!, l = q * STEP, h = gaps[j], t = pull[j], near = link[l + C]!, r = link[l + D]!
        if (h && near > 0) {
          // 向かい合う面を、ちょうど中間で合わせる。複数の面にまたがる角では、いちばん近い面に従う
          const on = Math.min(1, amount[j]! * 4), k = near * on
          if (k > best) {
            best = k
            const u = link[l + U]!, w = link[l + V]!, p = (1 - u) * (1 - w), s = u * (1 - w), g = (1 - u) * w, m = u * w
            bx = k * (p * h[0]! + s * h[3]! + g * h[6]! + m * h[9]!); by = k * (p * h[1]! + s * h[4]! + g * h[7]! + m * h[10]!); bz = k * (p * h[2]! + s * h[5]! + g * h[8]! + m * h[11]!)
          }
          if (r >= 0) {
            // 境目の線が抜けて見えないよう、わずかに重ねる
            const { bond, end } = grips[j]!, g = end * LAP * on
            if (bond.axis === 0) x += g; else if (bond.axis === 1) y += g; else z += g
          }
        }
        if (t && r >= 0) { const k = Math.exp(-((r / 0.2) ** 2)) * (1 - smooth(0.36, 0.5, r)); x += t[0]! * k; y += t[1]! * k; z += t[2]! * k }
      }
      pos[v] = x + bx; pos[v + 1] = y + by; pos[v + 2] = z + bz
      const nx = baseN[v]! + r0 * d + r1 * e + r2 * f, ny = baseN[v + 1]! + r3 * d + r4 * e + r5 * f, nz = baseN[v + 2]! + r6 * d + r7 * e + r8 * f
      const len = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1)
      nor[v] = nx * len; nor[v + 1] = ny * len; nor[v + 2] = nz * len
    }
    return { shape: true, seam }
  }

  /** 首に引かれて、根元の面が伸びる向きと高さ */
  private tug({ bond: b, end }: Grip): [number, number, number] | null {
    const c = b.core
    if (!c || c.root !== b) return null
    const len = Math.hypot(...c.gap)
    if (len < 1e-3) return null
    const h = Math.min(FUSE.bulge, len * 0.34) * (0.35 + 0.65 * c.strength) * (c.snapped < 0 ? 1 : (1 - Math.min(1, c.snapped / FUSE.recoil)) ** 2)
    return [0, 1, 2].map(i => (end * c.gap[i]! * h) / len) as [number, number, number]
  }
}

/** 四隅で測った、自分の面から相手の面までの半分 */
function gap({ mine, other }: Grip, alpha: number): Float64Array {
  const p = mine.body!, q = other.body!, out = new Float64Array(12)
  for (let i = 0; i < 4; i++) for (let k = 0; k < 3; k++) {
    const a = mine.corner[i]! * 3 + k, b = other.corner[i]! * 3 + k
    const d = q.tick0[b]! + (q.x[b]! - q.tick0[b]!) * alpha - p.tick0[a]! - (p.x[a]! - p.tick0[a]!) * alpha
    out[i * 3 + k] = Math.max(-0.12, Math.min(0.12, d)) / 2
  }
  return out
}
