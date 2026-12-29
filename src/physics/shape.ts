import type { V3 } from '../game/types'
import { LOOK, PHYS } from '../tuning'

/**
 * セルの和をぼかした場の等値面で、継ぎ目のない丸い立体を作る。
 * 平らな面はセル境界に、外角・内角は同じ幅でなめらかになる。
 */
const W = LOOK.roundWidth
export const step5 = (t: number): number => {
  const u = Math.min(1, Math.max(0, t / (2 * W) + 0.5))
  return u * u * u * (u * (6 * u - 15) + 10)
}
const dStep5 = (t: number): number => {
  const u = Math.min(1, Math.max(0, t / (2 * W) + 0.5))
  return (30 * u * u * (u - 1) * (u - 1)) / (2 * W)
}
export const ISO = step5(PHYS.inset)

/** 場の値と勾配。out = [f, gx, gy, gz] */
export function field(cells: readonly V3[], x: number, y: number, z: number, out: Float64Array): void {
  let f = 0, gx = 0, gy = 0, gz = 0
  for (const c of cells) {
    const ax = x - c[0], ay = y - c[1], az = z - c[2]
    const bx = step5(ax) - step5(ax - 1), by = step5(ay) - step5(ay - 1), bz = step5(az) - step5(az - 1)
    f += bx * by * bz
    gx += (dStep5(ax) - dStep5(ax - 1)) * by * bz
    gy += bx * (dStep5(ay) - dStep5(ay - 1)) * bz
    gz += bx * by * (dStep5(az) - dStep5(az - 1))
  }
  out[0] = f; out[1] = gx; out[2] = gy; out[3] = gz
}

const tmp = new Float64Array(4)

/** 点を等値面へ寄せる。lock の軸は動かさない。 */
export function project(cells: readonly V3[], p: number[], lock = -1, onlyOutside = false): void {
  for (let k = 0; k < 24; k++) {
    field(cells, p[0]!, p[1]!, p[2]!, tmp)
    const e = tmp[0]! - ISO
    if (onlyOutside && e >= 0) return
    if (Math.abs(e) < 1e-6) return
    const g = [tmp[1]!, tmp[2]!, tmp[3]!]
    if (lock >= 0) g[lock] = 0
    const n2 = g[0]! ** 2 + g[1]! ** 2 + g[2]! ** 2
    if (n2 < 1e-10) return
    const s = Math.max(-0.06, Math.min(0.06, -e / Math.sqrt(n2))) / Math.sqrt(n2)
    p[0]! += g[0]! * s; p[1]! += g[1]! * s; p[2]! += g[2]! * s
  }
}

export type Surface = {
  pos: Float32Array; nor: Float32Array; index: Uint32Array
  /** 切断直後の形。切り口は平らで、残りは元の塊の表面のまま */
  startPos?: Float32Array; startNor?: Float32Array
  /** 丸める前の、マスの境目に載った位置。溶けた層が隣との溝を埋めるときの行き先 */
  raw: Float32Array
}

const DIRS: readonly V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]

export function buildSurface(cells: readonly V3[], params: readonly number[], parent?: readonly V3[]): Surface {
  const has = (set: readonly V3[], x: number, y: number, z: number) => set.some(c => c[0] === x && c[1] === y && c[2] === z)
  const N = params.length - 1
  const ids = new Map<string, number>()
  const pos: number[] = [], nor: number[] = [], sp: number[] = [], sn: number[] = [], index: number[] = []
  const cutAxis: number[] = []
  const grid: number[][] = []
  for (const c of cells) for (const d of DIRS) {
    if (has(cells, c[0] + d[0], c[1] + d[1], c[2] + d[2])) continue
    const cut = !!parent && has(parent, c[0] + d[0], c[1] + d[1], c[2] + d[2])
    const a = d[0] ? 0 : d[1] ? 1 : 2
    const sgn = d[a]!
    const u = (a + 1) % 3, v = (a + 2) % 3
    const row: number[] = []
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
      const g = [0, 0, 0]
      g[a] = (c[a]! + (sgn > 0 ? 1 : 0)) * N
      g[u] = c[u]! * N + i
      g[v] = c[v]! * N + j
      const key = g.join()
      let id = ids.get(key)
      if (id === undefined) {
        id = grid.length
        ids.set(key, id)
        const p = [0, 0, 0]
        p[a] = g[a]! / N
        p[u] = c[u]! + params[i]!
        p[v] = c[v]! + params[j]!
        grid.push(p); cutAxis.push(-1)
      }
      if (cut) cutAxis[id] = a
      row.push(id)
    }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const p = row[j * (N + 1) + i]!, q = row[j * (N + 1) + i + 1]!, r = row[(j + 1) * (N + 1) + i + 1]!, s = row[(j + 1) * (N + 1) + i]!
      // 角の対角線を角に向けて、丸みが欠けて見えないようにする
      const flip = (i < N / 2) === (j < N / 2)
      const quad = flip ? [p, q, r, p, r, s] : [p, q, s, q, r, s]
      if (sgn < 0) quad.reverse()
      index.push(...quad)
    }
  }
  grid.forEach((g, i) => {
    const p = [...g]
    project(cells, p)
    field(cells, p[0]!, p[1]!, p[2]!, tmp)
    const l = -1 / Math.hypot(tmp[1]!, tmp[2]!, tmp[3]!)
    pos.push(...p); nor.push(tmp[1]! * l, tmp[2]! * l, tmp[3]! * l)
    if (!parent) return
    const q = [...g]
    const ax = cutAxis[i]!
    if (ax >= 0) project(parent, q, ax, true)
    else project(parent, q)
    field(parent, q[0]!, q[1]!, q[2]!, tmp)
    const len = Math.hypot(tmp[1]!, tmp[2]!, tmp[3]!)
    sp.push(...q)
    if (len > 0.4) sn.push(-tmp[1]! / len, -tmp[2]! / len, -tmp[3]! / len)
    else sn.push(...nor.slice(-3))
  })
  const s: Surface = { pos: new Float32Array(pos), nor: new Float32Array(nor), index: new Uint32Array(index), raw: new Float32Array(grid.flat()) }
  if (parent) { s.startPos = new Float32Array(sp); s.startNor = new Float32Array(sn) }
  return s
}

/** 接触に使う表面の標本点。表示面と同じ等値面に載せる。 */
export function contactSamples(cells: readonly V3[]): { p: V3; area: number }[] {
  const has = new Set(cells.map(c => c.join()))
  const out: { p: V3; area: number }[] = []
  const t = [0.06, 0.32, 0.68, 0.94], wt = [0.19, 0.31, 0.31, 0.19]
  for (const c of cells) for (const d of DIRS) {
    if (has.has([c[0] + d[0], c[1] + d[1], c[2] + d[2]].join())) continue
    const a = d[0] ? 0 : d[1] ? 1 : 2
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const p = [0, 0, 0]
      p[a] = c[a]! + (d[a]! > 0 ? 1 : 0)
      p[(a + 1) % 3] = c[(a + 1) % 3]! + t[i]!
      p[(a + 2) % 3] = c[(a + 2) % 3]! + t[j]!
      project(cells, p)
      out.push({ p: [p[0]!, p[1]!, p[2]!], area: wt[i]! * wt[j]! })
    }
  }
  return out
}

/** 接触相手としての形。角丸ぶん縮めた箱の和までの距離から半径を引く。 */
export class ContactShape {
  /** 箱ごとに、中心と、中心から面までの長さ */
  private boxes: Float64Array
  constructor(cells: readonly V3[]) {
    const has = new Set(cells.map(c => c.join()))
    const r = PHYS.cornerRadius + PHYS.inset
    const b: number[] = []
    const push = (lo: V3, hi: V3) => b.push(lo[0] + r, lo[1] + r, lo[2] + r, hi[0] + 1 - r, hi[1] + 1 - r, hi[2] + 1 - r)
    for (const c of cells) {
      push(c, c)
      for (let a = 0; a < 3; a++) {
        const n = [...c] as [number, number, number]; n[a]!++
        if (!has.has(n.join())) continue
        push(c, n)
        for (let e = a + 1; e < 3; e++) {
          const m = [...c] as [number, number, number]; m[e]!++
          const k = [...n] as [number, number, number]; k[e]!++
          if (has.has(m.join()) && has.has(k.join())) push(c, k)
        }
      }
    }
    const f = new Float32Array(b)
    this.boxes = new Float64Array(b.length)
    for (let i = 0; i < b.length; i += 6) for (let a = i; a < i + 3; a++) this.boxes[a + 3] = f[a + 3]! - (this.boxes[a] = (f[a]! + f[a + 3]!) / 2)
  }

  /** out = [距離, 法線xyz]。内側は負。 */
  eval(x: number, y: number, z: number, out: Float64Array): void {
    const b = this.boxes
    let best = Infinity, nx = 0, ny = 1, nz = 0
    for (let i = 0; i < b.length; i += 6) {
      const dx = x - b[i]!, dy = y - b[i + 1]!, dz = z - b[i + 2]!
      const qx = Math.abs(dx) - b[i + 3]!, qy = Math.abs(dy) - b[i + 4]!, qz = Math.abs(dz) - b[i + 5]!
      const m = Math.max(qx, qy, qz)
      let d: number, gx = 0, gy = 0, gz = 0
      if (m > 0) {
        const ox = Math.max(qx, 0), oy = Math.max(qy, 0), oz = Math.max(qz, 0)
        d = Math.sqrt(ox * ox + oy * oy + oz * oz)
        gx = ox / d; gy = oy / d; gz = oz / d
      } else {
        d = m
        if (m === qy) gy = 1; else if (m === qx) gx = 1; else gz = 1
      }
      if (d < best) { best = d; nx = dx < 0 ? -gx : gx; ny = dy < 0 ? -gy : gy; nz = dz < 0 ? -gz : gz }
    }
    out[0] = best - PHYS.cornerRadius
    out[1] = nx; out[2] = ny; out[3] = nz
  }
}
