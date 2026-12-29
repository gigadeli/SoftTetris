import { matToQuat, quatToMat, type Quat } from '../game/carry'
import type { BlobId, V3 } from '../game/types'
import { PHYS, RULES } from '../tuning'
import { ContactShape, contactSamples } from './shape'

const S = PHYS.sub

/** squeeze は溶けている層。接触時の形を保って上を支え、見た目は render/melt が別に描く */
export type BodyMode = 'held' | 'fall' | 'rest' | 'squeeze'

const TETS = [
  [[1, 2, 4, 7], [0, 1, 2, 4], [3, 2, 1, 7], [5, 1, 4, 7], [6, 4, 2, 7]],
  [[0, 3, 5, 6], [1, 0, 3, 5], [2, 0, 3, 6], [4, 0, 5, 6], [7, 3, 5, 6]],
] as const

export { matToQuat, quatToMat, type Quat }

/** 形に固有の格子: 粒子、辺、小立方体、接触標本。変形しないので使い回せる。 */
class Lattice {
  readonly n: number
  readonly X: Float64Array
  readonly mass: Float64Array
  readonly inv: Float64Array
  readonly edge: Int32Array
  readonly edgeLen: Float64Array
  readonly edgeK: Float64Array
  readonly hex: Int32Array
  readonly hexNode: Int32Array
  readonly hexSide: Int8Array
  readonly hexVol: number
  readonly along: Int32Array
  readonly shape: ContactShape
  readonly sIdx: Int32Array
  readonly sW: Float64Array
  readonly sArea: Float64Array
  private readonly min: V3
  private readonly dim: V3
  private readonly nodeGrid: Int32Array

  constructor(private readonly cells: readonly V3[]) {
    const lo = [0, 1, 2].map(i => Math.min(...cells.map(c => c[i]!)))
    const hi = [0, 1, 2].map(i => Math.max(...cells.map(c => c[i]!)))
    this.min = lo as unknown as V3
    this.dim = lo.map((l, i) => (hi[i]! - l + 1) * S + 1) as unknown as V3
    this.nodeGrid = new Int32Array(this.dim[0] * this.dim[1] * this.dim[2]).fill(-1)
    const X: number[] = [], tets: number[] = [], hexNode: number[] = [], side: number[] = []
    const node = (i: number, j: number, k: number): number => {
      const g = this.gridIndex(i, j, k)
      if (this.nodeGrid[g]! < 0) {
        this.nodeGrid[g] = X.length / 3
        X.push(i / S + lo[0]!, j / S + lo[1]!, k / S + lo[2]!)
      }
      return this.nodeGrid[g]!
    }
    const edges = new Map<number, number>()
    const mass: number[] = []
    const h = 1 / S
    for (const c of cells) for (let a = 0; a < S; a++) for (let b = 0; b < S; b++) for (let d = 0; d < S; d++) {
      const i = (c[0] - lo[0]!) * S + a, j = (c[1] - lo[1]!) * S + b, k = (c[2] - lo[2]!) * S + d
      const q: number[] = []
      for (let e = 0; e < 8; e++) q.push(node(i + (e & 1), j + ((e >> 1) & 1), k + (e >> 2)))
      for (const n of q) mass[n] = (mass[n] ?? 0) + (h * h * h) / 8
      const parity = (i + j + k + (lo[0]! + lo[1]! + lo[2]!) * S) & 1
      // 分割の鏡像はX方向に並べ替えて、体積計算を1通りにまとめる(符号は side で戻す)
      for (let e = 0; e < 8; e++) hexNode.push(q[parity ? e ^ 1 : e]!)
      side.push(parity ? 1 : -1)
      const local = new Set<number>()
      for (const t of TETS[parity]!) {
        const p = t.map(e => q[e]!)
        if (det(X, p) < 0) [p[2], p[3]] = [p[3]!, p[2]!]
        tets.push(...p)
        for (let u = 0; u < 4; u++) for (let w = u + 1; w < 4; w++)
          local.add(Math.min(p[u]!, p[w]!) * 65536 + Math.max(p[u]!, p[w]!))
      }
      for (const e of local) edges.set(e, (edges.get(e) ?? 0) + 1)
    }
    const n = (this.n = X.length / 3)
    this.X = new Float64Array(X)
    this.mass = new Float64Array(mass)
    this.inv = this.mass.map(m => 1 / m)
    this.hex = new Int32Array(tets)
    this.hexNode = new Int32Array(hexNode)
    this.hexSide = new Int8Array(side)
    this.hexVol = h * h * h
    // 走査方向の偏りを避けるため、決まった乱数で順番を混ぜる
    const list = [...edges.entries()]
    let r = 12345
    for (let i = list.length - 1; i > 0; i--) {
      r = (Math.imul(r, 1103515245) + 12345) & 0x7fffffff
      const j = r % (i + 1);
      [list[i], list[j]] = [list[j]!, list[i]!]
    }
    this.edge = new Int32Array(list.length * 2)
    this.edgeLen = new Float64Array(list.length)
    this.edgeK = new Float64Array(list.length)
    list.forEach(([key, share], i) => {
      const a = Math.floor(key / 65536), b = key % 65536
      const len = Math.hypot(X[a * 3]! - X[b * 3]!, X[a * 3 + 1]! - X[b * 3 + 1]!, X[a * 3 + 2]! - X[b * 3 + 2]!)
      this.edge[i * 2] = a; this.edge[i * 2 + 1] = b
      this.edgeLen[i] = len
      this.edgeK[i] = PHYS.edgeStiffness * h * (len < h * 1.2 ? share / 4 : share / 4)
    })
    this.along = new Int32Array(n * 6).fill(-1)
    for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) for (const s of [1, -1]) {
      const g = [0, 1, 2].map(k => Math.round(X[i * 3 + k]! * S) + (k === a ? s * S : 0))
      this.along[i * 6 + a * 2 + (s > 0 ? 0 : 1)] = this.nodeAt(g[0]!, g[1]!, g[2]!)
    }
    this.shape = new ContactShape(cells)
    const s = contactSamples(cells)
    this.sIdx = new Int32Array(s.length * 8)
    this.sW = new Float64Array(s.length * 8)
    this.sArea = new Float64Array(s.map(q => q.area))
    s.forEach((q, i) => this.embed(q.p[0], q.p[1], q.p[2], this.sIdx, this.sW, i * 8))
  }

  private gridIndex(i: number, j: number, k: number): number { return (i * this.dim[1] + j) * this.dim[2] + k }

  /** 格子番号(静止形状×S)から粒子。なければ -1 */
  nodeAt(i: number, j: number, k: number): number {
    i -= this.min[0] * S; j -= this.min[1] * S; k -= this.min[2] * S
    if (i < 0 || j < 0 || k < 0 || i >= this.dim[0] || j >= this.dim[1] || k >= this.dim[2]) return -1
    return this.nodeGrid[this.gridIndex(i, j, k)]!
  }

  /** セルの箱の和までの、おおまかな距離 */
  gap(x: number, y: number, z: number): number {
    let best = Infinity
    for (const c of this.cells) best = Math.min(best, Math.max(c[0] - x, x - c[0] - 1, c[1] - y, y - c[1] - 1, c[2] - z, z - c[2] - 1))
    return best
  }

  cu = 0; cv = 0; cw = 0
  /** ローカル座標を含む(外なら最寄りの)小立方体の8粒子と重み。外側は線形に延長する。 */
  embed(x: number, y: number, z: number, idx: Int32Array, w: Float64Array, at: number): void {
    const { cells, nodeGrid, min, dim } = this
    let best = cells[0]!, bd = Infinity
    for (let n = 0; n < cells.length; n++) {
      const c = cells[n]!, dx = Math.max(c[0] - x, x - c[0] - 1, 0), dy = Math.max(c[1] - y, y - c[1] - 1, 0), dz = Math.max(c[2] - z, z - c[2] - 1, 0)
      const d = dx * dx + dy * dy + dz * dz
      if (d < bd) { bd = d; best = c }
      if (d === 0) break
    }
    const fx = (x - best[0]) * S, fy = (y - best[1]) * S, fz = (z - best[2]) * S
    const i = Math.min(S - 1, Math.max(0, Math.floor(fx))), j = Math.min(S - 1, Math.max(0, Math.floor(fy))), k = Math.min(S - 1, Math.max(0, Math.floor(fz)))
    const u = (this.cu = fx - i), v = (this.cv = fy - j), t = (this.cw = fz - k)
    const g = this.gridIndex((best[0] - min[0]) * S + i, (best[1] - min[1]) * S + j, (best[2] - min[2]) * S + k), dj = dim[2], di = dim[1] * dj
    idx[at] = nodeGrid[g]!; idx[at + 1] = nodeGrid[g + di]!; idx[at + 2] = nodeGrid[g + dj]!; idx[at + 3] = nodeGrid[g + di + dj]!
    idx[at + 4] = nodeGrid[g + 1]!; idx[at + 5] = nodeGrid[g + di + 1]!; idx[at + 6] = nodeGrid[g + dj + 1]!; idx[at + 7] = nodeGrid[g + di + dj + 1]!
    const t0 = 1 - t, p0 = (1 - u) * (1 - v), p1 = u * (1 - v), p2 = (1 - u) * v, p3 = u * v
    w[at] = p0 * t0; w[at + 1] = p1 * t0; w[at + 2] = p2 * t0; w[at + 3] = p3 * t0
    w[at + 4] = p0 * t; w[at + 5] = p1 * t; w[at + 6] = p2 * t; w[at + 7] = p3 * t
  }

}

const lattices = new Map<string, Lattice>()

/**
 * 1個のゼリー。セルを S×S×S に割った格子の粒子を共有して持ち、
 * 辺のばねと小立方体ごとの体積(四面体5個の和)で変形する。
 */
export class SoftBody {
  readonly n: number
  readonly X: Float64Array        // 静止形状(ローカル、マス)
  readonly x: Float64Array
  readonly prev: Float64Array     // サブステップ直前
  readonly tick0: Float64Array    // 直前の120 Hz刻み。描画補間に使う
  readonly v: Float64Array
  readonly acc: Float64Array
  readonly goal: Float64Array
  readonly goal0: Float64Array
  readonly mass: Float64Array
  readonly inv: Float64Array
  readonly hold: Float64Array     // 基準セルからの近さ 0..1
  readonly edge: Int32Array
  readonly edgeLen: Float64Array
  readonly edgeK: Float64Array
  readonly hex: Int32Array        // 四面体5個 × 4頂点
  readonly hexNode: Int32Array    // 8頂点
  readonly hexSide: Int8Array
  readonly along: Int32Array      // 各粒子から軸方向に1マス先の粒子(+x,-x,+y,…)
  readonly edgeDen: Float64Array  // 辺の拘束の分母の逆数。硬さを変えたら作り直す
  denKey = 0
  baseK?: Float64Array
  readonly hexVol: number
  readonly totalMass: number
  readonly shape: ContactShape
  // 接触標本
  readonly sN: number
  readonly sIdx: Int32Array
  readonly sW: Float64Array
  readonly sArea: Float64Array
  readonly sPos: Float64Array
  readonly sVel: Float64Array
  readonly aabb = new Float64Array(6)

  mode: BodyMode = 'rest'
  t = 0                            // 現在の状態に入ってからの秒
  asleep = false
  calm = 0
  collide = true
  /** いま受けている接触の潰れ 0..1。表示の影の広がりに使う */
  press = 0
  /** この落下の着地をもう知らせたか */
  foretold = false
  /** 一度落ち着いてから、下を失って落ち直しているか */
  again = false
  comV = [0, 0, 0]
  // 姿勢: goal = R (X − pivot) + pos
  readonly pivot: V3
  pos: [number, number, number]
  q: Quat = [0, 0, 0, 1]
  readonly R = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1])
  aimPos: [number, number, number]
  aimQ: Quat = [0, 0, 0, 1]
  /** 構え中、受け取った姿勢へ何刻みで着くか */
  aimLeft = 0
  fallFrom = 0
  fallTo = 0

  private readonly lattice: Lattice

  constructor(readonly id: BlobId, readonly cells: readonly V3[], readonly color: number, pivotCell: V3 = cells[0]!) {
    this.pivot = [pivotCell[0] + 0.5, pivotCell[1] + 0.5, pivotCell[2] + 0.5]
    this.pos = [...this.pivot]
    this.aimPos = [...this.pivot]
    // 形に固有で変わらない部分は、同じ形のゼリーで共有する
    const key = cells.join(';')
    let t = lattices.get(key)
    if (!t) {
      if (lattices.size > 400) lattices.delete(lattices.keys().next().value!)
      lattices.set(key, (t = new Lattice(cells)))
    }
    this.lattice = t
    const n = (this.n = t.n)
    this.X = t.X; this.mass = t.mass; this.inv = t.inv
    this.edge = t.edge; this.edgeLen = t.edgeLen; this.edgeK = t.edgeK; this.edgeDen = new Float64Array(t.edgeLen.length)
    this.hex = t.hex; this.hexNode = t.hexNode; this.hexSide = t.hexSide; this.hexVol = t.hexVol
    this.along = t.along; this.shape = t.shape
    this.sN = t.sArea.length; this.sIdx = t.sIdx; this.sW = t.sW; this.sArea = t.sArea
    this.sPos = new Float64Array(this.sN * 3); this.sVel = new Float64Array(this.sN * 3)
    this.totalMass = cells.length
    this.x = new Float64Array(t.X); this.prev = new Float64Array(t.X); this.tick0 = new Float64Array(t.X)
    this.goal = new Float64Array(t.X); this.goal0 = new Float64Array(t.X)
    this.v = new Float64Array(n * 3); this.acc = new Float64Array(n * 3)
    this.hold = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(this.X[i * 3]! - this.pivot[0], this.X[i * 3 + 1]! - this.pivot[1], this.X[i * 3 + 2]! - this.pivot[2])
      this.hold[i] = Math.exp(-((d / 0.62) ** 2))
    }
    this.refresh()
  }

  nodeAt(i: number, j: number, k: number): number { return this.lattice.nodeAt(i, j, k) }
  gap(x: number, y: number, z: number): number { return this.lattice.gap(x, y, z) }
  embed(x: number, y: number, z: number, idx: Int32Array, w: Float64Array, at: number): void { this.lattice.embed(x, y, z, idx, w, at) }

  /** 直前の embed の位置で変形勾配 F(行優先)を求める */
  gradient(idx: Int32Array, at: number, F: Float64Array): void {
    const { cu: u, cv: v, cw: t } = this.lattice
    F.fill(0)
    for (let e = 0; e < 8; e++) {
      const a = e & 1, b = (e >> 1) & 1, c = e >> 2
      const wa = a ? u : 1 - u, wb = b ? v : 1 - v, wc = c ? t : 1 - t
      const gx = (a ? S : -S) * wb * wc, gy = wa * (b ? S : -S) * wc, gz = wa * wb * (c ? S : -S)
      const p = idx[at + e]! * 3
      for (let r = 0; r < 3; r++) {
        const q = this.x[p + r]!
        F[r * 3]! += q * gx; F[r * 3 + 1]! += q * gy; F[r * 3 + 2]! += q * gz
      }
    }
  }

  setPose(pos: V3, q: Quat): void {
    this.pos = [...pos]; this.aimPos = [...pos]; this.q = [...q]; this.aimQ = [...q]; this.aimLeft = 0
    this.updateGoal(); this.goal0.set(this.goal)
    this.x.set(this.goal); this.prev.set(this.goal); this.tick0.set(this.goal); this.v.fill(0)
    this.refresh()
  }

  updateGoal(): void {
    quatToMat(this.q, this.R)
    const { R, X, goal, pivot, pos } = this
    this.goal0.set(goal)
    for (let i = 0; i < this.n; i++) {
      const a = X[i * 3]! - pivot[0], b = X[i * 3 + 1]! - pivot[1], c = X[i * 3 + 2]! - pivot[2]
      goal[i * 3] = R[0]! * a + R[1]! * b + R[2]! * c + pos[0]
      goal[i * 3 + 1] = R[3]! * a + R[4]! * b + R[5]! * c + pos[1]
      goal[i * 3 + 2] = R[6]! * a + R[7]! * b + R[8]! * c + pos[2]
    }
  }

  /** 標本点と外接箱を現在の粒子から更新 */
  refresh(): void {
    const { sIdx, sW, sPos, sVel, x, v, aabb } = this
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
    for (let i = 0, e = 0, o = 0; i < this.sN; i++, o += 3) {
      let px = 0, py = 0, pz = 0, ux = 0, uy = 0, uz = 0
      for (const end = e + 8; e < end; e++) {
        const w = sW[e]!, j = sIdx[e]! * 3
        px += w * x[j]!; py += w * x[j + 1]!; pz += w * x[j + 2]!
        ux += w * v[j]!; uy += w * v[j + 1]!; uz += w * v[j + 2]!
      }
      sPos[o] = px; sPos[o + 1] = py; sPos[o + 2] = pz; sVel[o] = ux; sVel[o + 1] = uy; sVel[o + 2] = uz
      if (px < x0) x0 = px
      if (px > x1) x1 = px
      if (py < y0) y0 = py
      if (py > y1) y1 = py
      if (pz < z0) z0 = pz
      if (pz > z1) z1 = pz
    }
    aabb[0] = x0; aabb[1] = y0; aabb[2] = z0; aabb[3] = x1; aabb[4] = y1; aabb[5] = z1
  }

  enter(mode: BodyMode): void { this.mode = mode; this.t = 0; this.wake() }
  wake(): void { this.asleep = false; this.calm = 0 }

  /** 構え中の姿勢を受け取る。60 Hzの姿勢を120 Hzの2刻みで結ぶ */
  carry(pos: V3, q: Readonly<Quat>): void { this.aimPos = [...pos]; this.aimQ = [...q]; this.aimLeft = PHYS.hz / RULES.tickHz }

  /** 目標の高さまで自由落下させる */
  drop(toY: number): void {
    this.aimPos = [this.aimPos[0], toY, this.aimPos[2]]
    this.fallFrom = this.pos[1]; this.fallTo = toY; this.foretold = false
    this.enter('fall')
  }

  /** 目標の姿勢の回転行列(行優先)。軸に平行なので、成分は 0 か ±1 */
  aimAxes(): number[] {
    const m = new Float64Array(9)
    quatToMat(this.aimQ, m)
    return Array.from(m, Math.round)
  }

  /** 目標の姿勢で占めるマス */
  restCells(): V3[] {
    const m = new Float64Array(9); quatToMat(this.aimQ, m)
    return this.cells.map(c => {
      const d = [c[0] + 0.5 - this.pivot[0], c[1] + 0.5 - this.pivot[1], c[2] + 0.5 - this.pivot[2]] as const
      return [0, 1, 2].map(r => Math.floor(m[r * 3]! * d[0] + m[r * 3 + 1]! * d[1] + m[r * 3 + 2]! * d[2] + this.aimPos[r]!)) as unknown as V3
    })
  }

  /** 切断: 親の粒子から位置と速度をそのまま受け継ぐ。cells は親のローカル座標。 */
  static cutFrom(parent: SoftBody, id: BlobId, cells: readonly V3[]): SoftBody {
    const b = new SoftBody(id, cells, parent.color)
    const R = parent.R, d = [b.pivot[0] - parent.pivot[0], b.pivot[1] - parent.pivot[1], b.pivot[2] - parent.pivot[2]] as const
    b.pos = [0, 1, 2].map(r => R[r * 3]! * d[0] + R[r * 3 + 1]! * d[1] + R[r * 3 + 2]! * d[2] + parent.pos[r]!) as [number, number, number]
    b.aimPos = [...b.pos]; b.q = [...parent.q]; b.aimQ = [...parent.q]
    b.updateGoal(); b.goal0.set(b.goal)
    for (let i = 0; i < b.n; i++) {
      const j = parent.nodeAt(Math.round(b.X[i * 3]! * S), Math.round(b.X[i * 3 + 1]! * S), Math.round(b.X[i * 3 + 2]! * S))
      for (let a = 0; a < 3; a++) {
        b.x[i * 3 + a] = parent.x[j * 3 + a]!; b.prev[i * 3 + a] = parent.prev[j * 3 + a]!
        b.tick0[i * 3 + a] = parent.tick0[j * 3 + a]!; b.v[i * 3 + a] = parent.v[j * 3 + a]!
      }
    }
    b.refresh()
    return b
  }

  /** ワールドの整数セルをローカルへ戻す(姿勢は軸に平行) */
  toLocalCell(c: V3): V3 {
    const R = this.R, d = [c[0] + 0.5 - this.aimPos[0], c[1] + 0.5 - this.aimPos[1], c[2] + 0.5 - this.aimPos[2]] as const
    return [0, 1, 2].map(k => Math.round(R[k]! * d[0] + R[3 + k]! * d[1] + R[6 + k]! * d[2] + this.pivot[k]! - 0.5)) as unknown as V3
  }

  volume(): number {
    let v = 0
    for (let i = 0; i < this.hex.length; i += 4) v += det(this.x, [this.hex[i]!, this.hex[i + 1]!, this.hex[i + 2]!, this.hex[i + 3]!])
    return v / 6
  }

  /** 潰れて裏返った四面体の数 */
  inverted(): number {
    let k = 0
    for (let i = 0; i < this.hex.length; i += 4) if (det(this.x, [this.hex[i]!, this.hex[i + 1]!, this.hex[i + 2]!, this.hex[i + 3]!]) <= 0) k++
    return k
  }
}

function det(X: ArrayLike<number>, t: readonly number[]): number {
  const o = t[0]! * 3, a = t[1]! * 3, b = t[2]! * 3, c = t[3]! * 3
  const ax = X[a]! - X[o]!, ay = X[a + 1]! - X[o + 1]!, az = X[a + 2]! - X[o + 2]!
  const bx = X[b]! - X[o]!, by = X[b + 1]! - X[o + 1]!, bz = X[b + 2]! - X[o + 2]!
  const cx = X[c]! - X[o]!, cy = X[c + 1]! - X[o + 1]!, cz = X[c + 2]! - X[o + 2]!
  return ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)
}
