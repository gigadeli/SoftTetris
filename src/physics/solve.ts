import { WIDE } from '../game/types'
import { PHYS } from '../tuning'
import type { SoftBody } from './body'
import url from './solve.wasm?url'
import type { ContactPool } from './world'

type Wasm = { memory: WebAssembly.Memory; __heap_base: WebAssembly.Global; solve(bodies: number, count: number, contacts: number, n: number, way: number): void }
/** 形に固有で変わらない部分を写した番地 */
type Shape = { edge: number; edges: number; hex: number; hexes: number; tet: number; inv: number }

/** 1件の大きさ。並びは solve.rs の Body, Edges, Hexes, Contact, Way と同じ */
const BODY = 48, EDGE = 80, HEX = 88, CONTACT = 256, WAY = 56
/** 形の写しがこれを超えたら、いちど捨てて要る分だけ写し直す(バイト) */
const KEEP = 6 << 20

/**
 * 粒子を共有しないものを2つずつ組にして、並べて解ける順に直す。相手がいなければ、同じ番号を2つ並べる。
 * 粒子を共有するものどうしの前後は変えないので、もとの順に一つずつ解いたのと同じ結果になる
 */
export function pairs(nodes: Int32Array, each: number, n: number): Int32Array {
  const m = nodes.length / each, last = new Int32Array(n).fill(-1), after: number[][] = Array.from({ length: m }, () => []), wait = new Int32Array(m), out: number[] = []
  for (let i = 0; i < m; i++) for (let e = 0; e < each; e++) {
    const p = nodes[i * each + e]!, q = last[p]!
    if (q >= 0) { after[q]!.push(i); wait[i]!++ }
    last[p] = i
  }
  // 解けるものはどれも互いに無関係。古いものから取ると、次に同じ粒子へ触れるまでの間も空く
  const ready: number[] = []
  for (let i = 0; i < m; i++) if (!wait[i]) ready.push(i)
  for (let k = 0; k < ready.length;) {
    const a = ready[k++]!, b = k < ready.length ? ready[k++]! : a
    out.push(a, b)
    for (const i of a === b ? [a] : [a, b]) for (const j of after[i]!) if (!--wait[j]!) ready.push(j)
  }
  return Int32Array.from(out)
}

/**
 * 小刻みの解を WebAssembly で進める。式と順番は World.substep と同じで、結果も末尾の桁まで一致する。
 * 読み込めない端末と、読み込み終わるまでの間は on が偽のままで、これまでの計算が受け持つ。
 */
class Solver {
  on = false
  private wasm!: Wasm
  private f = new Float64Array(0)
  private u = new Int32Array(0)
  private base = 0
  private top = 0
  private key = 0
  private readonly shapes = new Map<Float64Array, Shape>()
  private readonly place = new Map<SoftBody, number>()

  async load(bytes?: BufferSource): Promise<void> {
    try {
      const { instance } = await WebAssembly.instantiate(bytes ?? (await (await fetch(url)).arrayBuffer()))
      this.wasm = instance.exports as unknown as Wasm
      this.base = this.top = (this.wasm.__heap_base.value + 15) & ~15
      this.on = true
    } catch (e) { console.warn('速い計算を準備できないので、ふつうの計算で続けます', e) }
  }

  /** at から先に size バイトを使えるようにして、次の空きを返す */
  private room(at: number, size: number): number {
    const end = (at + size + 15) & ~15, { memory } = this.wasm
    if (end > memory.buffer.byteLength) memory.grow(Math.ceil((end - memory.buffer.byteLength) / 65536) + 16)
    if (this.f.buffer !== memory.buffer) { this.f = new Float64Array(memory.buffer); this.u = new Int32Array(memory.buffer) }
    return end
  }

  private shape(b: SoftBody, g: number, h: number): Shape {
    let s = this.shapes.get(b.edgeLen)
    if (s) return s
    const { edge, edgeLen, edgeK, inv, hexNode, hexSide, hex } = b, E = pairs(edge, 2, b.n), H = pairs(hexNode, 8, b.n), edges = E.length / 2, hexes = H.length / 2
    s = { edge: this.top, edges, hex: 0, hexes, tet: 0, inv: 0 }
    s.hex = this.room(s.edge, edges * EDGE); s.tet = this.room(s.hex, hexes * HEX); s.inv = this.room(s.tet, hex.length * 4)
    this.top = this.room(s.inv, inv.length * 24)
    const { f, u } = this
    E.forEach((i, k) => {
      const r = k & 1, p = s!.edge + (k >> 1) * EDGE, q = (p >> 3) + r, a = edge[i * 2]!, c = edge[i * 2 + 1]!
      u[(p >> 2) + r] = a * 3; u[(p >> 2) + 2 + r] = c * 3
      f[q + 2] = edgeLen[i]!; f[q + 4] = 1 / ((1 + g) * (inv[a]! + inv[c]!) + 1 / (h * h * (edgeK[i]! / PHYS.edgeStiffness) * PHYS.edgeStiffness))
      f[q + 6] = inv[a]!; f[q + 8] = inv[c]!
    })
    H.forEach((i, k) => {
      const r = k & 1, p = s!.hex + (k >> 1) * HEX
      for (let e = 0; e < 8; e++) u[(p >> 2) + e * 2 + r] = hexNode[i * 8 + e]! * 3
      f[(p >> 3) + 8 + r] = hexSide[i]!; u[(p >> 2) + 20 + r] = i
    })
    u.set(hex, s.tet >> 2)
    for (let i = 0; i < inv.length; i++) f[(s.inv >> 3) + i * 3] = inv[i]!
    this.shapes.set(edgeLen, s)
    return s
  }

  /** 起きている塊 live を、120 Hz の1刻みぶん進める。接点の押す力と、初めて触れた小刻みも書き戻す */
  run(live: readonly SoftBody[], P: ContactPool, h: number): void {
    const g = PHYS.edgeDampTime / h, key = PHYS.edgeStiffness + g * 1e-3 + PHYS.substeps * 1e8, { place } = this
    if (key !== this.key || this.top - this.base > KEEP) { this.key = key; this.shapes.clear(); this.top = this.base }
    place.clear()
    for (const b of live) place.set(b, place.size)
    for (let c = 0; c < P.n; c++) {
      const a = P.a[c]!, b = P.b[c]!
      if (a.asleep && !place.has(a)) place.set(a, place.size)
      if (b && b.asleep && !place.has(b)) place.set(b, place.size)
    }
    for (const b of place.keys()) this.shape(b, g, h)
    // ここから先は、毎回書き直す分
    const count = place.size, bodies = this.top, way = bodies + count * BODY + 15 & ~15, list = way + WAY + 15 & ~15
    let at = this.room(list, P.n * CONTACT)
    const data = at
    for (const b of place.keys()) at += b.n * 96
    this.room(data, at - data)
    const { f, u } = this
    at = data
    for (const [b, k] of place) {
      const s = this.shapes.get(b.edgeLen)!, len = b.n * 24, o = (bodies + k * BODY) >> 2, q = at >> 3
      u[o] = b.n; u[o + 1] = b.asleep ? 0 : 1; u[o + 2] = at; u[o + 3] = at + len; u[o + 4] = at + len * 2; u[o + 5] = at + len * 3
      u[o + 6] = s.inv; u[o + 7] = s.edges; u[o + 8] = s.edge; u[o + 9] = s.hexes; u[o + 10] = s.hex; u[o + 11] = s.tet
      f.set(b.x, q); f.set(b.prev, q + b.n * 3)
      if (!b.asleep) { f.set(b.v, q + b.n * 6); f.set(b.acc, q + b.n * 9) }
      at += len * 4
    }
    f[way >> 3] = h; f[(way >> 3) + 1] = g; f[(way >> 3) + 2] = live.length ? live[0]!.hexVol / PHYS.bulk / (h * h) : 0; f[(way >> 3) + 3] = live.length ? live[0]!.hexVol : 0
    f[(way >> 3) + 4] = PHYS.contactCompliance / (h * h); f[(way >> 3) + 5] = PHYS.friction; u[(way >> 2) + 12] = PHYS.substeps
    for (let c = 0, p = list; c < P.n; c++, p += CONTACT) {
      const i = p >> 2, q = p >> 3, k = c * 8, b = P.b[c]!, nx = P.nor[c * 3]!, nz = P.nor[c * 3 + 2]!
      u[i] = place.get(P.a[c]!)!; u[i + 1] = b ? place.get(b)! : -1; u[i + 2] = P.first[c]!
      for (let e = 0; e < 8; e++) { u[i + 4 + e] = P.ia[k + e]! * 3; f[q + 10 + e] = P.wa[k + e]! }
      if (b) for (let e = 0; e < 8; e++) { u[i + 12 + e] = P.ib[k + e]! * 3; f[q + 18 + e] = P.wb[k + e]! }
      f[q + 26] = nx; f[q + 27] = P.nor[c * 3 + 1]!; f[q + 28] = nz; f[q + 29] = nx < 0 || nz < 0 ? WIDE : 0; f[q + 30] = P.push[c]!
    }
    this.wasm.solve(bodies, count, list, P.n, way)
    for (const b of live) {
      const { x, prev, v } = b, len = b.n * 3, q = u[((bodies + place.get(b)! * BODY) >> 2) + 2]! >> 3
      for (let i = 0, e = q; i < len; i++, e++) { x[i] = f[e]!; prev[i] = f[e + len]!; v[i] = f[e + len * 2]! }
    }
    for (let c = 0, p = list; c < P.n; c++, p += CONTACT) { P.first[c] = u[(p >> 2) + 2]!; P.push[c] = f[(p >> 3) + 30]! }
    place.clear()
  }
}
export const solver = new Solver()
