import * as THREE from 'three'
import { curve } from '../curve'
import { CELLS, SIZE, WIDE, type V3 } from '../game/types'
import type { Bond, Side } from '../physics/bonds'
import type { SoftBody } from '../physics/body'
import { FUSE, JELLIES } from '../tuning'

const depth = curve(FUSE.depth), streak = curve(FUSE.streak)
const NY = SIZE[1]
const clamp = (x: number): number => Math.min(1, Math.max(0, x))
const smooth = (a: number, b: number, x: number): number => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t) }
const at = (c: V3): number => (c[1] < 0 || c[1] >= NY || c[0] < 0 || c[0] >= WIDE || c[2] < 0 || c[2] >= WIDE ? -1 : (c[1] * WIDE + c[2]) * WIDE + c[0])

/** 色がにじむ深さと、筋の長さ。先に入り込む側と、遅れて回り込む側で少し違う */
export function spread(b: Bond): { d: number; pos: number; neg: number; on: number } {
  const lead = b.seed % 2 ? FUSE.late : 0, k = 1 + FUSE.press * (b.hit - 0.4), left = b.state === 'on' || b.state === 'new' ? 1 : b.left
  return { d: depth(b.age), pos: streak(Math.max(0, b.age - lead)) * k, neg: streak(Math.max(0, b.age - FUSE.late + lead)) * k, on: smooth(0.45, 1.1, b.age) * left }
}

/**
 * 面からの符号つき距離 s の場所で、b の側の色が占める割合。u と v は面に固定した座標(マス)。
 * 境目そのものがゆっくりうねり、その先へ細い筋が互いに入り込む
 */
export function share(b: Bond, w: { d: number; pos: number; neg: number }, u: number, v: number, s: number, veins: boolean): number {
  const p = b.seed * 1.7, turn = FUSE.swirl * (1 - Math.exp(-b.age / 3.5))
  // 滑った向きへ、奥へ行くほど模様を傾ける
  const lu = b.drag[((b.axis + 1) % 3) as 0] * 9, lv = b.drag[((b.axis + 2) % 3) as 0] * 9, lean = Math.max(1, Math.hypot(lu, lv) / 1.1)
  u -= (lu / lean) * s; v -= (lv / lean) * s
  const x = u + 0.16 * Math.sin(5.1 * v + p + turn) + 0.22 * Math.sin(5.6 * s + p * 1.3), y = v + 0.16 * Math.sin(4.7 * u - p * 0.7) + 0.22 * Math.sin(6.1 * s + p * 2.1 + turn)
  const h = 0.62 * Math.sin(4.4 * x + p + turn) * Math.cos(3.7 * y - p * 1.9) + 0.38 * Math.sin(8.3 * (x * 0.8 + y * 0.6) + p * 2.3)
  const edge = h * (h > 0 ? w.pos : w.neg) * 1.25, d = Math.max(0.012, w.d)
  let q = smooth(-d, d, s - edge)
  if (!veins) return q
  // 細い筋。a の色は b の奥へ、b の色は a の奥へ。筋の先より奥では、色は変わらない
  const far = s > 0 ? w.pos : w.neg
  if (far * 2 <= 0.02 || Math.abs(s) >= far * 2) return q
  const reach = far * 2 * (0.68 + 0.32 * Math.sin(4.1 * (x + y) + p * 1.1))
  if (reach > 0.02 && Math.abs(s) < reach) {
    const r = 0.5 + 0.5 * Math.cos(12.5 * (x * 0.86 - y * 0.62) + 2.6 * Math.sin(4.6 * s + p) + p * 3.1), thin = r ** 6
    const k = 0.85 * thin * (1 - smooth(reach * 0.5, reach, Math.abs(s)))
    q = s > 0 ? q * (1 - k) : q + (1 - q) * k
  }
  return q
}

type Near = { bond: Bond; mine: Side; other: Side; end: 1 | -1; group: number }
/** 塊の1マスぶんの色。塊が動いても塗り直さず、置き場所だけを移す */
type Cell = {
  near: Near[]; color: number; owner: SoftBody | null
  /** いま表示しているマスの番号 */
  at: number
  /** 塗ったときの進み具合と、面の組み合わせ */
  sum: number; key: string
  used: boolean; frozen: boolean
  a: Uint8Array | null; s: Uint8Array | null
  /** 溶け始めた瞬間の色と、その細かさ。画質を替えても、ここから写し直す */
  kept: { a: Uint8Array; s: Uint8Array; res: number } | null
}
/** 立体の色見本を、別の細かさへなめらかに写す */
export function resample(from: Uint8Array, n: number, m: number): Uint8Array {
  if (n === m) return from.slice()
  const out = new Uint8Array(m * m * m * 4), lo = new Int32Array(m), k = new Float32Array(m)
  for (let i = 0; i < m; i++) { const x = Math.min(n - 1, Math.max(0, ((i + 0.5) * n) / m - 0.5)); lo[i] = Math.min(n - 2, Math.floor(x)); k[i] = x - lo[i]! }
  for (let z = 0, o = 0; z < m; z++) for (let y = 0; y < m; y++) for (let x = 0; x < m; x++) for (let c = 0; c < 4; c++) {
    let v = 0
    for (let q = 0; q < 8; q++) {
      const dx = q & 1, dy = (q >> 1) & 1, dz = q >> 2, w = (dx ? k[x]! : 1 - k[x]!) * (dy ? k[y]! : 1 - k[y]!) * (dz ? k[z]! : 1 - k[z]!)
      if (w) v += w * from[(((lo[z]! + dz) * n + lo[y]! + dy) * n + lo[x]! + dx) * 4 + c]!
    }
    out[o++] = v + 0.5
  }
  return out
}

/**
 * 混ざった色の地図。盤面のマスに並べた立体の色見本で、塊が落ち着く先の座標で引く。
 * 塊が揺れたり落ちたりしている間は、その分だけずらして引くので、模様は塊から離れない。
 */
export class Blend {
  /** [吸収/4 rgb, 色が入っているか] と [散乱 rgb, つなぎ目からの近さ] */
  absorb!: THREE.Data3DTexture
  scatter!: THREE.Data3DTexture
  private cells = new Map<string, Cell>()
  private shown: (Cell | null)[] = Array.from({ length: CELLS * NY }, () => null)
  private stamp = -1
  private turn = 0
  private dirty = false
  private sent = 0
  private brushed = 0
  /** 画質を替えて地図を作り直した。止まっていても一度は送る */
  private remade = false
  private A!: Uint8Array
  private S!: Uint8Array
  // 塗るときの作業用
  private q!: Float32Array
  private sum!: Float32Array
  private sq!: Float32Array
  private top!: Float32Array
  private mixA!: Float32Array
  private mixS!: Float32Array
  private close!: Float32Array

  constructor(private res: number, private veins: boolean) { this.make() }

  private make(): void {
    const n = this.res, all = n * n * n, tex = (): THREE.Data3DTexture => {
      const t = new THREE.Data3DTexture(new Uint8Array(CELLS * NY * all * 4), WIDE * n, NY * n, WIDE * n)
      t.format = THREE.RGBAFormat; t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true
      return t
    }
    this.absorb?.dispose(); this.scatter?.dispose()
    this.absorb = tex(); this.scatter = tex()
    this.A = this.absorb.image.data as Uint8Array; this.S = this.scatter.image.data as Uint8Array
    this.q = new Float32Array(all); this.sum = new Float32Array(all); this.sq = new Float32Array(all); this.top = new Float32Array(all); this.close = new Float32Array(all)
    this.mixA = new Float32Array(all * 3); this.mixS = new Float32Array(all * 3)
  }

  /** 細かさを変える。見えている色が抜けないよう、混ざったマスはその場ですべて塗り直す */
  setQuality(res: number, veins: boolean): boolean {
    if (res === this.res && veins === this.veins) return false
    this.res = res; this.veins = veins
    this.make()
    for (const c of this.shown) if (c) {
      if (c.frozen && c.kept) { c.a = resample(c.kept.a, c.kept.res, res); c.s = resample(c.kept.s, c.kept.res, res); this.blit(c); continue }
      c.a = c.s = null; c.sum = -1; if (c.used) this.paint(c)
    }
    this.dirty = this.remade = true; this.sent = 0
    return true
  }

  clear(): void {
    this.A.fill(0); this.S.fill(0)
    this.cells.clear(); this.shown.fill(null)
    this.stamp = -1; this.dirty = true
  }

  /** 溶け始めた層の色を、液膜へ渡し終えるまで今のまま保つ */
  freeze(cells: readonly V3[]): void { for (const c of cells) { const o = this.shown[at(c)]; if (o) { o.frozen = o.used; o.near = []; o.kept = o.used && o.a && o.s ? { a: o.a, s: o.s, res: this.res } : null } } }
  thaw(): void { for (const [i, c] of this.shown.entries()) if (c?.frozen) { c.frozen = false; c.kept = null; this.wipe(i) } }

  /** いま混ざった色を持っているマスか */
  holds(c: V3): boolean { return !!this.shown[at(c)]?.used }

  /** 1フレームぶん進める。塗り直すのは進んだマスだけで、時間を決めて少しずつ。still なら遊びは止まっているので、最後に見せた色のまま待つ */
  sync(bonds: { all: readonly Bond[]; stamp: number }, bodies: Iterable<SoftBody>, still = false): void {
    const moved = bonds.stamp !== this.stamp || this.stamp < 0
    if (still && !moved && !this.remade) return
    this.remade = false
    if (moved) { this.stamp = bonds.stamp; this.lay(bonds.all, bodies) }
    const n = this.shown.length, from = performance.now()
    // ふだんの塗り直しは一度に一つ。変化は秒単位なので、間を空けても段は見えない。大きく遅れたマスだけは続けて塗る
    const rest = !moved && from - this.brushed < 14
    for (let k = 0; k < n; k++) {
      const i = (this.turn + k) % n, c = this.shown[i]
      if (!c || c.frozen || (!c.near.length && !c.used)) continue
      let sum = 0
      for (const { bond } of c.near) { const w = spread(bond); sum += (w.d + w.pos + w.neg + 0.06) * w.on }
      if (Math.abs(sum - c.sum) < 0.015 && (sum > 0.001) === c.used) continue
      const late = Math.abs(sum - c.sum) > 0.4
      if (rest && !late) continue
      c.sum = sum
      this.paint(c)
      this.brushed = from; this.turn = (i + 1) % n
      if (!late || performance.now() - from > 0.9) break
    }
    this.send(from, moved)
  }
  private send(from: number, moved: boolean): void {
    // 地図は大きいので、少しずつの塗り足しはまとめて送る。並べ直したときだけは待たない
    if (this.dirty && (moved || from - this.sent > 60)) { this.absorb.needsUpdate = this.scatter.needsUpdate = true; this.dirty = false; this.sent = from }
  }

  /** どのマスに、どの面の色が届くかを並べ直す */
  private lay(bonds: readonly Bond[], bodies: Iterable<SoftBody>): void {
    const own = new Map<number, { id: number; cell: V3; body: SoftBody }>(), live = new Set<Cell>(), next = this.shown.map(c => (c?.frozen ? c : null)), side = new Map<number, Cell>()
    for (const b of bodies) if (b.mode === 'rest' || b.mode === 'fall') b.restCells().forEach((w, i) => own.set(at(w), { id: b.id, cell: b.cells[i]!, body: b }))
    const old = new Map([...this.cells].map(([, c]) => [c.at, c] as const)), kept = new Map<string, Cell>()
    for (const [i, { id, cell, body }] of own) {
      if (i < 0) continue
      const key = `${id}/${cell.join()}`
      // 番号が変わった塊は、同じ場所に塗ってあった色を引き継ぐ
      let c = this.cells.get(key)
      if (!c) { const o = old.get(i); c = o && !o.frozen && !this.alive(o, own) ? o : { near: [], color: body.color, owner: body, at: -1, sum: 0, key: '', used: false, frozen: false, a: null, s: null, kept: null } }
      c.owner = body; c.color = body.color; c.near = []
      kept.set(key, c); live.add(c); side.set(i, c); next[i] = c
    }
    for (const b of bonds) {
      if (b.state === 'new') continue
      for (const [mine, other, end] of [[b.a, b.b, 1], [b.b, b.a, -1]] as const) {
        if (!mine.body) continue
        const w = mine.world, u = (b.axis + 1) % 3, v = (b.axis + 2) % 3, group = (other.color * 8 + b.axis * 2 + (end > 0 ? 1 : 0)) * 4 + (b.seed % 4)
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
          const c = [...w] as [number, number, number]; c[u]! += i; c[v]! += j
          const k = side.get(at(c))
          if (k?.owner === mine.body) k.near.push({ bond: b, mine, other, end, group })
        }
      }
    }
    this.cells = kept
    for (let i = 0; i < next.length; i++) {
      const c = next[i] ?? null, was = this.shown[i] ?? null
      if (c === was && (!c || c.at === i)) continue
      this.shown[i] = c
      if (c && live.has(c)) { c.at = i; if (c.used) this.blit(c); else if (was?.used) this.wipe(i, false) } else if (was) this.wipe(i)
    }
    for (const c of live) { const key = c.near.map(q => q.bond.serial).join(); if (key !== c.key) { c.key = key; c.sum = -1 } }
  }
  private alive(c: Cell, own: Map<number, { body: SoftBody }>): boolean { for (const o of own.values()) if (o.body === c.owner) return true; return false }

  private wipe(i: number, drop = true): void {
    if (drop) this.shown[i] = null
    this.rows(i, (o, len) => { this.A.fill(0, o, o + len); this.S.fill(0, o, o + len) })
  }
  private blit({ at: i, a, s }: Cell): void {
    if (a && s) this.rows(i, (o, len, k) => { this.A.set(a.subarray(k, k + len), o); this.S.set(s.subarray(k, k + len), o) })
  }
  private rows(i: number, f: (o: number, len: number, k: number) => void): void {
    const n = this.res, cx = i % WIDE, cz = Math.floor(i / WIDE) % WIDE, cy = Math.floor(i / CELLS), len = n * 4
    for (let z = 0, k = 0; z < n; z++) for (let y = 0; y < n; y++, k += len) f((((cz * n + z) * NY * n + cy * n + y) * WIDE * n + cx * n) * 4, len, k)
    this.dirty = true
  }

  /** 面ごとに、面の中の位置で決まる値を先に並べ、奥行きだけを内側で回す */
  private paint(c: Cell): void {
    const { res: n, veins, q, sum, sq, top, mixA, mixS, close } = this, own = JELLIES[c.color % JELLIES.length]!, all = n * n * n
    const world = [c.at % WIDE, Math.floor(c.at / CELLS), Math.floor(c.at / WIDE) % WIDE] as const, groups = new Map<number, Near[]>(), step = [1, n, n * n] as const
    for (const e of c.near) { const g = groups.get(e.group); if (g) g.push(e); else groups.set(e.group, [e]) }
    sum.fill(0); sq.fill(0); top.fill(0); close.fill(0); mixA.fill(0); mixS.fill(0)
    let used = false
    for (const g of groups.values()) {
      const { bond: b, mine, other, end } = g[0]!, a = b.axis, u = (a + 1) % 3, v = (a + 2) % 3, same = other.color === c.color, col = JELLIES[other.color % JELLIES.length]!, ws = g.map(e => spread(e.bond)), w = { d: 0, pos: 0, neg: 0 }
      if (ws.every(k => k.on < 0.004)) continue
      used = true
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const pu = world[u]! + (i + 0.5) / n, pv = world[v]! + (j + 0.5) / n
        let lat = 0, on = 0, d = 0, pos = 0, neg = 0
        g.forEach((e, k) => {
          const fu = pu - e.mine.world[u]!, fv = pv - e.mine.world[v]!, x = ws[k]!, l = 1 - smooth(0.02, 0.34, Math.max(0, -fu, fu - 1, -fv, fv - 1))
          lat += l; on = Math.max(on, l * x.on); d += l * x.d; pos += l * x.pos; neg += l * x.neg
        })
        if (on < 0.004) continue
        w.d = d / lat; w.pos = pos / lat; w.neg = neg / lat
        for (let k = 0; k < n; k++) {
          const deep = (k + 0.5) / n
          if (deep > 0.62) break
          const o = i * step[u]! + j * step[v]! + (end > 0 ? n - 1 - k : k) * step[a]!, near = on * (1 - smooth(0.18, 0.5, deep))
          if (near > close[o]!) close[o] = near
          if (same) continue
          // 位置は触れ始めたときの面に固定する。塊が一緒に動いても模様は変わらない
          const t = share(b, w, b.at[u]! + pu - mine.world[u]!, b.at[v]! + pv - mine.world[v]!, end > 0 ? -deep : deep, veins)
          q[o] = (end > 0 ? t : 1 - t) * on
          const x = q[o]!, xx = x * x
          sum[o]! += x; sq[o]! += xx; if (x > top[o]!) top[o] = x
          for (let m = 0; m < 3; m++) { mixA[o * 3 + m]! += xx * col.absorb[m]!; mixS[o * 3 + m]! += xx * col.scatter[m]! }
        }
      }
    }
    c.used = used
    if (!used) { this.wipe(c.at, false); return }
    const A = (c.a ??= new Uint8Array(all * 4)), S = (c.s ??= new Uint8Array(all * 4))
    for (let o = 0; o < all; o++) {
      // 三つ以上が集まる所では、強い色ほど残して濁らせない
      const keep = top[o]!, r = sq[o]! > 0 ? keep / sq[o]! : 0
      for (let m = 0; m < 3; m++) {
        A[o * 4 + m] = ((own.absorb[m]! * (1 - keep) + mixA[o * 3 + m]! * r) / 4) * 255 + 0.5
        S[o * 4 + m] = (own.scatter[m]! * (1 - keep) + mixS[o * 3 + m]! * r) * 255 + 0.5
      }
      A[o * 4 + 3] = 255; S[o * 4 + 3] = close[o]! * 255
    }
    this.blit(c)
  }

  dispose(): void { this.absorb.dispose(); this.scatter.dispose() }
}
