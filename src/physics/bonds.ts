import { curve } from '../curve'
import type { BlobId, V3 } from '../game/types'
import { FUSE, PHYS } from '../tuning'
import type { SoftBody } from './body'

const S = PHYS.sub
const shape = curve(FUSE.shape)
/** なじみ具合 0..1。形・糸の強さ・音がこの一つの値を読む */
export const blended = (age: number): number => shape(age)

/** 向かい合う面の、片側。cell は塊のローカル座標、world は落ち着く先のマス */
export type Side = {
  id: BlobId; color: number; cell: V3; world: V3
  /** 消えた塊なら null。色と形は、液膜へ渡し終えるまで最後の値を保つ */
  body: SoftBody | null
  /** 面の内寄りの4粒子と、四隅の4粒子(u, v の順) */
  near: Int32Array; corner: Int32Array
}
/**
 * new: 隣り合っただけ、on: 触れ続けている、part: 離れ始めて伸びている、off: 切れて、端に色だけが残る
 */
export type BondState = 'new' | 'on' | 'part' | 'off'

/** 1マスぶんの接触面。a から b へ、座標軸 axis の正の向き */
export type Bond = {
  readonly serial: number; readonly axis: 0 | 1 | 2
  /** 模様の元。同じ組の同じ向きの面では共通で、マスの境目で模様が途切れない */
  readonly seed: number
  /** 触れ始めたときの面の位置。色の筋はここに固定し、塊が動いても模様は滑らない */
  readonly at: V3
  a: Side; b: Side
  state: BondState
  age: number
  /** b の面が a の面からどれだけずれているか */
  gap: [number, number, number]
  /** 着地で押し込まれた強さ 0..1 と、面に沿って引きずられた向き */
  hit: number; drag: [number, number, number]
  /** 離れ始めてから、切れてからの秒 */
  parted: number; snapped: number
  /** 切れたあとに残っている色 1→0 */
  left: number
  /** 首の中心。同じ組で一緒に離れた面は、一つの首にまとまる */
  core: Core | null
  seen: number; miss: number
  /** 落ち着く先ではもう隣り合わない。実際に離れるまでは、くっついたまま一緒に動く */
  loose: boolean
}
/** 引き離されて伸びる首。根元は、中央の面の粒子に留まる */
export type Core = { serial: number; root: Bond; faces: number; strength: number; age: number; gap: [number, number, number]; snapped: number; reach: number }

/** 音に渡す、面の動き */
export type BondEvent = {
  kind: 'slip' | 'part' | 'snap'
  pair: readonly [BlobId, BlobId]
  timeSec: number; point: V3
  /** slip: 動いた道のり、part と snap: 伸びた長さ */
  length: number
  faces: number
  /** なじみ具合 0..1 */
  strength: number
}

const key = (c: V3): number => (c[1] * 64 + c[2]) * 64 + c[0]
const pairKey = (p: BlobId, q: BlobId): number => Math.max(p, q) * 2 ** 24 + Math.min(p, q)
type Drift = { pair: readonly [BlobId, BlobId]; path: number; quiet: number; told: boolean; sum: number; n: number; age: number; x: number; y: number; z: number; seen: boolean }

/**
 * 異なる塊の、実際に触れている面を一枚ずつ追う。
 * 接触の記録は塊が眠ると途切れるため、粒子の位置から面のすき間を測って続いているかを決める。
 */
export class Bonds {
  readonly all: Bond[] = []
  readonly cores: Core[] = []
  /** 面の組み合わせが変わった回数。描画が作り直しの要否を見る */
  stamp = 0
  private log: BondEvent[] = []
  private layout = ''
  private serial = 0
  private drifts = new Map<number, Drift>()

  clear(): void { this.all.length = this.cores.length = 0; this.log = []; this.layout = ''; this.drifts.clear(); this.stamp++ }
  drain(): BondEvent[] { const l = this.log; if (l.length) this.log = []; return l }

  /** いま触れている面のうち、この組でいちばん長く続いている時間 */
  age(p: BlobId, q: BlobId): number {
    let t = 0
    for (const b of this.all) if (b.state === 'on' && ((b.a.id === p && b.b.id === q) || (b.a.id === q && b.b.id === p))) t = Math.max(t, b.age)
    return t
  }

  /** 物理の1刻み。bodies は構え中と溶けている層を含んでよい */
  step(bodies: Iterable<SoftBody>, time: number): void {
    const dt = 1 / PHYS.hz, live: SoftBody[] = []
    let layout = ''
    for (const b of bodies) if (b.mode === 'rest' || b.mode === 'fall') { live.push(b); layout += `${b.id}:${b.aimPos.join()};` }
    if (layout !== this.layout) { this.layout = layout; this.link(live) }

    for (const d of this.drifts.values()) { d.sum = d.n = d.x = d.y = d.z = 0; d.seen = false }
    let gone = false
    const torn: Bond[] = []
    for (const b of this.all) {
      if (b.state === 'off') {
        b.snapped += dt
        b.left *= Math.exp(-dt / FUSE.stain)
        if (spent(b)) gone = true
        continue
      }
      const before = b.gap, asleep = b.state !== 'part' && b.a.body!.asleep && b.b.body!.asleep
      if (!asleep) b.gap = this.measure(b)
      const n = b.gap[b.axis], move = asleep ? 0 : Math.hypot(b.gap[0] - before[0], b.gap[1] - before[1], b.gap[2] - before[2])
      const side = Math.hypot(b.gap[(b.axis + 1) % 3]!, b.gap[(b.axis + 2) % 3]!), near = n < FUSE.near && n > -0.4 && side < FUSE.slack
      if (b.state === 'new') {
        b.seen = near && move < FUSE.calm * dt ? b.seen + dt : 0
        if (b.seen >= FUSE.hold) { b.state = 'on'; b.age = b.seen; this.stamp++ }
      } else if (b.state === 'on') {
        b.miss = near ? 0 : b.miss + dt
        if (n > FUSE.tear || side > FUSE.slack || b.miss > FUSE.grace) { torn.push(b); continue }
        // 揺れで少し浮いている間は、進みを止めて待つ
        if (near) b.age += dt
        if (b.age < 0.5) b.hit = Math.max(b.hit, Math.min(1, Math.max(b.a.body!.press, b.b.body!.press) * 4))
        if (!asleep) this.slide(b, before)
      } else {
        b.parted += dt
        // 切れる前に元の面へ戻って落ち着いたら、伸びをほどいて、なじんだ続きから数える
        b.seen = near && !b.loose && move < FUSE.calm * dt ? b.seen + dt : 0
        if (b.seen >= FUSE.hold) this.rejoin(b)
      }
    }
    if (torn.length) for (const group of regions(torn)) this.part(group, time)
    this.stretch(dt, time)
    for (const [k, d] of this.drifts) {
      const v = d.n ? d.sum / d.n / dt : 0
      if (v > 0.3) { d.path += v * dt; d.quiet = 0 } else d.quiet += dt
      if (!d.told && d.path > 0.05 && d.n) {
        d.told = true
        this.log.push({ kind: 'slip', pair: d.pair, timeSec: time, point: [d.x / d.n, d.y / d.n, d.z / d.n], length: d.path, faces: d.n, strength: blended(d.age) })
      }
      // 止まってから、次の一動きを数え直す
      if (d.quiet > 0.2) { d.path = 0; d.told = false; if (!d.seen) this.drifts.delete(k) }
    }
    if (gone) this.sweep()
  }

  private slide(b: Bond, before: readonly number[]): void {
    let s = 0
    for (let i = 0; i < 3; i++) if (i !== b.axis) { const v = b.gap[i]! - before[i]!; s += v * v; b.drag[i as 0]! += v }
    const k = pairKey(b.a.id, b.b.id)
    let d = this.drifts.get(k)
    if (!d) this.drifts.set(k, (d = { pair: [b.a.id, b.b.id], path: 0, quiet: 0, told: false, sum: 0, n: 0, age: 0, x: 0, y: 0, z: 0, seen: true }))
    const p = centre(b)
    d.seen = true; d.sum += Math.sqrt(s); d.n++; d.age = Math.max(d.age, b.age); d.x += p[0]; d.y += p[1]; d.z += p[2]
  }

  /** a の面から b の面へのずれ。内寄りの4点の平均で測り、角のめくれに振り回されない */
  private measure({ a, b }: Bond): [number, number, number] {
    const p = a.body!.x, q = b.body!.x, g: [number, number, number] = [0, 0, 0]
    for (let i = 0; i < 4; i++) for (let k = 0; k < 3; k++) g[k as 0] += (q[b.near[i]! * 3 + k]! - p[a.near[i]! * 3 + k]!) / 4
    return g
  }

  /** 落ち着く先のマスから、向かい合う面を並べ直す。続いている面はそのまま、隣でなくなった面は離れ始める */
  private link(live: readonly SoftBody[]): void {
    const at = new Map<number, { body: SoftBody; i: number; world: V3 }>(), have = new Set<string>(), rest = new Map(live.map(b => [b, b.restCells()] as const))
    for (const [body, cells] of rest) cells.forEach((world, i) => at.set(key(world), { body, i, world }))
    const find = (s: Side): V3 | null => {
      const cells = s.body && rest.get(s.body)
      if (!s.body || !cells) return null
      const i = s.body.cells.findIndex(c => c[0] === s.cell[0] && c[1] === s.cell[1] && c[2] === s.cell[2])
      return i < 0 ? null : (cells[i] ?? null)
    }
    const leave: Bond[] = []
    for (const b of this.all) {
      const p = find(b.a), q = find(b.b)
      if (p) b.a.world = p
      if (q) b.b.world = q
      // 残った色も、塊と一緒に動く
      if (b.state === 'off') { if (!p) b.a.body = null; if (!q) b.b.body = null; continue }
      if (!p || !q) { this.end(b); continue }
      const next = [0, 1, 2].every(i => q[i]! - p[i]! === (i === b.axis ? 1 : 0))
      if (next) have.add(this.name(b.a, b.b)); else if (b.state === 'new') leave.push(b)
      b.loose = !next
    }
    for (const b of leave) this.end(b)
    for (const { body, i, world } of at.values()) for (const axis of [0, 1, 2] as const) {
      const to = [...world] as [number, number, number]; to[axis]++
      const o = at.get(key(to))
      if (!o || o.body === body) continue
      const a = side(body, body.cells[i]!, world, axis, 1), b = side(o.body, o.body.cells[o.i]!, o.world, axis, -1)
      if (have.has(this.name(a, b))) continue
      this.all.push({
        serial: ++this.serial, axis, seed: (pairKey(body.id, o.body.id) * 7 + axis * 3) % 97, at: [to[0], to[1], to[2]], a, b, state: 'new', age: 0, gap: [0, 0, 0], hit: 0, drag: [0, 0, 0],
        parted: 0, snapped: 0, left: 0, core: null, seen: 0, miss: 0, loose: false,
      })
    }
    this.sweep()
    this.stamp++
  }
  private name(a: Side, b: Side): string { return `${a.id}/${a.cell.join()}/${b.id}/${b.cell.join()}` }
  private sweep(): void {
    let n = 0
    for (const b of this.all) if (!(b.state === 'off' && spent(b))) this.all[n++] = b
    if (n !== this.all.length) this.stamp++
    this.all.length = n
  }

  /** 伸びずに終わる。残す色もない */
  private end(b: Bond): void {
    b.left = b.state === 'new' ? 0 : Math.max(b.left, 1)
    b.state = 'off'; b.snapped = 0
  }

  /** まとまって離れ始める。十分なじんでいた面だけが、一つの首になって伸びる */
  private part(group: readonly Bond[], time: number): void {
    const age = Math.max(...group.map(b => b.age)), strength = blended(age)
    this.stamp++
    for (const b of group) { b.state = 'part'; b.parted = b.seen = 0; b.left = 1; b.gap = this.measure(b) }
    // 同じ組がもう首になっていれば、そこへ加わる
    const [f] = group as [Bond], k = pairKey(f.a.id, f.b.id)
    let core = this.cores.find(c => c.snapped < 0 && pairKey(c.root.a.id, c.root.b.id) === k && c.root.axis === f.axis)
    if (core) { core.faces += group.length; core.strength = Math.max(core.strength, strength) }
    else {
      const m = [0, 1, 2].map(i => group.reduce((s, b) => s + b.a.world[i]!, 0) / group.length)
      const root = [...group].sort((p, q) => far(p.a.world, m) - far(q.a.world, m))[0]!
      core = { serial: ++this.serial, root, faces: group.length, strength, age, gap: root.gap, snapped: -1, reach: FUSE.reach[0] + (FUSE.reach[1] - FUSE.reach[0]) * strength }
      this.cores.push(core)
      this.tell('part', core, time)
    }
    for (const b of group) b.core = core
  }

  /** 離れかけた面が、元の相手へ戻った。切れてはいないので、音にする出来事もない */
  private rejoin(b: Bond): void {
    const c = b.core
    b.state = 'on'; b.core = null; b.parted = b.miss = 0
    this.stamp++
    if (!c) return
    c.faces--
    if (c.root !== b) return
    // 首の根元が戻った。まだ離れている面があれば、そこへ根元を移す
    const next = this.all.find(o => o.core === c && o.state === 'part')
    if (next) { c.root = next; c.gap = next.gap } else this.cores.splice(this.cores.indexOf(c), 1)
  }

  private stretch(dt: number, time: number): void {
    for (const c of this.cores) {
      if (c.snapped >= 0) { c.snapped += dt; continue }
      const { root } = c
      if (root.state !== 'part') { c.snapped = 0; continue }
      c.gap = root.gap
      if (Math.hypot(...c.gap) < c.reach) continue
      c.snapped = 0
      this.tell('snap', c, time)
      for (const b of this.all) if (b.core === c) {
        b.state = 'off'; b.snapped = 0
        // 置き場所はまだ隣どうし。また触れたときに始めから数えられるよう、次の刻みで並べ直す
        if (!b.loose) this.layout = ''
      }
      this.stamp++
    }
    for (let i = this.cores.length - 1; i >= 0; i--) if (this.cores[i]!.snapped > FUSE.recoil) {
      for (const b of this.all) if (b.core === this.cores[i]) b.core = null
      this.cores.splice(i, 1)
    }
  }
  private tell(kind: 'part' | 'snap', c: Core, time: number): void {
    this.log.push({ kind, pair: [c.root.a.id, c.root.b.id], timeSec: time, point: centre(c.root), length: Math.hypot(...c.gap), faces: c.faces, strength: c.strength })
  }

  /**
   * 層が消え、塊が切り分けられた。続いている面は新しい塊へ引き継ぎ、消える側の面は、いまの色と形のまま液膜へ渡す。
   * cells は消える直前に占めていたマス。
   */
  cut(gone: readonly { cells: readonly V3[] }[], left: readonly { body: SoftBody; cells: readonly V3[] }[]): void {
    const lost = new Set(gone.flatMap(g => g.cells.map(key))), to = new Map(left.flatMap(l => l.cells.map(c => [key(c), l.body] as const)))
    for (const b of this.all) {
      for (const [s, end] of [[b.a, 1], [b.b, -1]] as const) {
        const k = key(s.world), body = to.get(k)
        if (!s.body) continue
        if (lost.has(k)) { s.body = null; continue }
        if (body && body !== s.body) Object.assign(s, side(body, s.cell, s.world, b.axis, end))
      }
      if (b.state !== 'off' && (!b.a.body || !b.b.body)) this.end(b)
    }
    this.layout = ''
    this.sweep()
    this.stamp++
  }
}

/** 残った色が消えたか、両側とも溶けて渡し終えた */
const spent = (b: Bond): boolean => b.left < 0.03 || (!b.a.body && !b.b.body && b.snapped > 0.6)
const far = (c: V3, m: readonly number[]): number => (c[0] - m[0]!) ** 2 + (c[1] - m[1]!) ** 2 + (c[2] - m[2]!) ** 2
/** 面の中央の、いまの位置 */
export function centre(b: Bond): [number, number, number] {
  const p: [number, number, number] = [0, 0, 0]
  let n = 0
  for (const s of [b.a, b.b]) if (s.body) { n++; for (let i = 0; i < 4; i++) for (let k = 0; k < 3; k++) p[k as 0] += s.body.x[s.near[i]! * 3 + k]! / 4 }
  if (!n) return [b.at[0], b.at[1], b.at[2]]
  return [p[0] / n, p[1] / n, p[2] / n]
}

/** 同じ組・同じ向き・同じ平面で、辺を共有する面のまとまり */
export function regions(list: readonly Bond[]): Bond[][] {
  const left = new Set(list), out: Bond[][] = []
  for (const s of list) {
    if (!left.delete(s)) continue
    const group = [s]
    for (let i = 0; i < group.length; i++) for (const o of left) {
      const p = group[i]!
      if (o.axis === p.axis && pairKey(o.a.id, o.b.id) === pairKey(p.a.id, p.b.id) && far(o.a.world, p.a.world) === 1 && o.a.world[o.axis] === p.a.world[p.axis]) { left.delete(o); group.push(o) }
    }
    out.push(group)
  }
  return out
}

/** ワールドの軸 axis、向き end の面を、塊の粒子で表す。u・v は軸の次と、その次 */
function side(body: SoftBody, cell: V3, world: V3, axis: 0 | 1 | 2, end: 1 | -1): Side {
  const u = (axis + 1) % 3, v = (axis + 2) % 3
  // 姿勢は軸に平行なので、ワールドの向きをローカルの軸へ写せる。回りきる前でも最も近い軸を選ぶ
  const aim = body.aimAxes()
  const pick = (fu: number, fv: number): number => {
    const w = [0, 0, 0]
    w[axis] = end * 0.5; w[u] = fu - 0.5; w[v] = fv - 0.5
    const l = [0, 1, 2].map(k => Math.round((cell[k]! + 0.5 + aim[k]! * w[0]! + aim[3 + k]! * w[1]! + aim[6 + k]! * w[2]!) * S))
    const n = body.nodeAt(l[0]!, l[1]!, l[2]!)
    if (n < 0) throw new Error('接触面の粒子が見つかりません')
    return n
  }
  const t = 1 / S
  return {
    id: body.id, color: body.color, cell, world, body,
    near: Int32Array.of(pick(t, t), pick(1 - t, t), pick(t, 1 - t), pick(1 - t, 1 - t)),
    corner: Int32Array.of(pick(0, 0), pick(1, 0), pick(0, 1), pick(1, 1)),
  }
}
