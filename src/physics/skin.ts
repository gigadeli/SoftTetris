import { PHYS } from '../tuning'
import type { SoftBody } from './body'
import type { Surface } from './shape'

const S = PHYS.sub

/**
 * 表示面の頂点を粒子格子に2次Bスプラインで結びつける。
 * 補間が1階微分までつながるので、反射帯が格子の境目で折れない。
 * 格子の外側に必要な点は、内側の粒子を直線的に延長した組み合わせで置き換える。
 */
class Binding {
  readonly start: Int32Array
  readonly node: Int32Array
  readonly w: Float32Array   // [w, dw/dx, dw/dy, dw/dz] ×
  constructor(body: SoftBody, pos: Float32Array) {
    const ghosts = new GhostTable(body)
    const start: number[] = [0], node: number[] = [], w: number[] = []
    const acc = new Float64Array(body.n * 4), seen = new Uint8Array(body.n), used: number[] = []
    const wx = [0, 0, 0], wy = [0, 0, 0], wz = [0, 0, 0], dx = [0, 0, 0], dy = [0, 0, 0], dz = [0, 0, 0]
    for (let i = 0; i < pos.length; i += 3) {
      const px = pos[i]! * S, py = pos[i + 1]! * S, pz = pos[i + 2]! * S
      const bx = Math.round(px), by = Math.round(py), bz = Math.round(pz)
      spline(px - bx, wx, dx); spline(py - by, wy, dy); spline(pz - bz, wz, dz)
      used.length = 0
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) for (let c = 0; c < 3; c++) {
        const f = wx[a]! * wy[b]! * wz[c]!
        const gx = dx[a]! * wy[b]! * wz[c]! * S, gy = wx[a]! * dy[b]! * wz[c]! * S, gz = wx[a]! * wy[b]! * dz[c]! * S
        const g = ghosts.at(bx + a - 1, by + b - 1, bz + c - 1)
        for (let q = 0; q < g.length; q += 2) {
          const n = g[q]!, k = g[q + 1]!, o = n * 4
          if (!seen[n]) { seen[n] = 1; used.push(n) }
          acc[o]! += f * k; acc[o + 1]! += gx * k; acc[o + 2]! += gy * k; acc[o + 3]! += gz * k
        }
      }
      for (const n of used) {
        const o = n * 4
        if (Math.abs(acc[o]!) + (Math.abs(acc[o + 1]!) + Math.abs(acc[o + 2]!) + Math.abs(acc[o + 3]!)) * 0.1 >= 1e-5) {
          node.push(n * 3); w.push(acc[o]!, acc[o + 1]!, acc[o + 2]!, acc[o + 3]!)
        }
        acc[o] = acc[o + 1] = acc[o + 2] = acc[o + 3] = 0; seen[n] = 0
      }
      start.push(node.length)
    }
    this.start = new Int32Array(start); this.node = new Int32Array(node); this.w = new Float32Array(w)
  }
}

function spline(d: number, w: number[], g: number[]): void {
  w[0] = 0.5 * (0.5 - d) ** 2; w[1] = 0.75 - d * d; w[2] = 0.5 * (0.5 + d) ** 2
  g[0] = d - 0.5; g[1] = -2 * d; g[2] = d + 0.5
}

type Combo = readonly (readonly [number, number])[]
class GhostTable {
  private memo = new Map<number, Float64Array>()
  constructor(private body: SoftBody) {}
  /** [粒子, 重み, 粒子, 重み, …] */
  at(i: number, j: number, k: number): Float64Array {
    const key = ((i + 64) * 256 + j + 64) * 256 + k + 64
    let c = this.memo.get(key)
    if (!c) { c = new Float64Array(this.solve(i, j, k).flat()); this.memo.set(key, c) }
    return c
  }
  private solve(i: number, j: number, k: number): Combo {
    const n = this.body.nodeAt(i, j, k)
    if (n >= 0) return [[n, 1]]
    const p = [i, j, k]
    // 1軸で延長できる方向を平均。なければ、まず隣の仮想点を作って延長する
    for (const depth of [1, 2, 3]) {
      const found: Combo[] = []
      for (let a = 0; a < 3; a++) for (const s of [1, -1]) {
        const q = [...p]; q[a]! += s
        const r = [...p]; r[a]! += 2 * s
        const qa = this.reach(q, depth - 1), ra = this.reach(r, depth - 1)
        if (qa && ra) found.push([...qa.map(([m, u]) => [m, 2 * u] as const), ...ra.map(([m, u]) => [m, -u] as const)])
      }
      if (!found.length) continue
      const sum = new Map<number, number>()
      for (const f of found) for (const [m, u] of f) sum.set(m, (sum.get(m) ?? 0) + u / found.length)
      return [...sum.entries()].filter(([, u]) => Math.abs(u) > 1e-9)
    }
    throw new Error('表示頂点が柔体の格子から離れすぎています')
  }
  private reach(p: number[], depth: number): Combo | null {
    const n = this.body.nodeAt(p[0]!, p[1]!, p[2]!)
    if (n >= 0) return [[n, 1]]
    if (depth === 0) return null
    const found: Combo[] = []
    for (let a = 0; a < 3; a++) for (const s of [1, -1]) {
      const q = [...p]; q[a]! += s
      const r = [...p]; r[a]! += 2 * s
      const qa = this.reach(q, depth - 1), ra = this.reach(r, depth - 1)
      if (qa && ra) found.push([...qa.map(([m, u]) => [m, (2 * u)] as const), ...ra.map(([m, u]) => [m, -u] as const)])
    }
    if (!found.length) return null
    const sum = new Map<number, number>()
    for (const f of found) for (const [m, u] of f) sum.set(m, (sum.get(m) ?? 0) + u / found.length)
    return [...sum.entries()]
  }
}

/** 同じ形・同じ頂点配置の結びつけは使い回す(粒子の並びはセルの並びで決まる) */
const cache = new Map<string, Binding>()
function binding(body: SoftBody, pos: Float32Array, key: string): Binding {
  let b = cache.get(key)
  if (!b) {
    if (cache.size > 400) cache.delete(cache.keys().next().value!)
    cache.set(key, (b = new Binding(body, pos)))
  }
  return b
}

/** 変形した粒子から、表示する位置と法線を作る */
export class Skin {
  private main: Binding
  private from: Binding | null = null
  readonly count: number
  private lerpX: Float64Array
  private lastMorph = 0
  constructor(private body: SoftBody, private surf: Surface, key: string) {
    this.main = binding(body, surf.pos, key)
    if (surf.startPos) this.from = binding(body, surf.startPos, key + '|cut')
    this.count = surf.pos.length / 3
    this.lerpX = new Float64Array(body.n * 3).fill(1e3)
  }

  /** alpha: 前後の物理状態の補間、morph: 切り口が丸まる度合い 0→1 */
  update(alpha: number, morph: number, outPos: Float32Array, outNor: Float32Array): boolean {
    const { x, tick0 } = this.body, X = this.lerpX
    // 目に見えない微動では面を作り直さない(1マスの2000分の1まで)
    let far = morph < 1 || this.lastMorph < 1 ? 1 : 0
    for (let i = 0; i < X.length && far < 5e-4; i++) far = Math.max(far, Math.abs(tick0[i]! + (x[i]! - tick0[i]!) * alpha - X[i]!))
    if (far < 5e-4) return false
    this.lastMorph = morph
    for (let i = 0; i < X.length; i++) X[i] = tick0[i]! + (x[i]! - tick0[i]!) * alpha
    if (this.from && morph < 1) {
      apply(this.from, X, this.surf.startNor!, outPos, outNor, 1 - morph, true)
      apply(this.main, X, this.surf.nor, outPos, outNor, morph, false)
      for (let i = 0; i < outNor.length; i += 3) {
        const l = 1 / (Math.hypot(outNor[i]!, outNor[i + 1]!, outNor[i + 2]!) || 1)
        outNor[i]! *= l; outNor[i + 1]! *= l; outNor[i + 2]! *= l
      }
    } else apply(this.main, X, this.surf.nor, outPos, outNor, 1, true)
    return true
  }
}

function apply(b: Binding, X: Float64Array, n0: Float32Array, P: Float32Array, N: Float32Array, k: number, set: boolean): void {
  const { start, node, w } = b
  for (let i = 0; i < start.length - 1; i++) {
    let px = 0, py = 0, pz = 0
    let a = 0, b1 = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0, m = 0
    for (let q = start[i]!; q < start[i + 1]!; q++) {
      const j = node[q]!, x = X[j]!, y = X[j + 1]!, z = X[j + 2]!
      const u = w[q * 4]!, gx = w[q * 4 + 1]!, gy = w[q * 4 + 2]!, gz = w[q * 4 + 3]!
      px += u * x; py += u * y; pz += u * z
      a += gx * x; b1 += gy * x; c += gz * x
      d += gx * y; e += gy * y; f += gz * y
      g += gx * z; h += gy * z; m += gz * z
    }
    const t = i * 3, nx = n0[t]!, ny = n0[t + 1]!, nz = n0[t + 2]!
    let ox = (e * m - f * h) * nx + (f * g - d * m) * ny + (d * h - e * g) * nz
    let oy = (c * h - b1 * m) * nx + (a * m - c * g) * ny + (b1 * g - a * h) * nz
    let oz = (b1 * f - c * e) * nx + (c * d - a * f) * ny + (a * e - b1 * d) * nz
    const l = k / (Math.sqrt(ox * ox + oy * oy + oz * oz) || 1)
    ox *= l; oy *= l; oz *= l
    if (set) {
      P[t] = px * k; P[t + 1] = py * k; P[t + 2] = pz * k
      N[t] = ox; N[t + 1] = oy; N[t + 2] = oz
    } else {
      P[t]! += px * k; P[t + 1]! += py * k; P[t + 2]! += pz * k
      N[t]! += ox; N[t + 1]! += oy; N[t + 2]! += oz
    }
  }
}
