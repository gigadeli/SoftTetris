import type { Axis, V3 } from './types'

export type ShapeName = 'bar' | 'elbow' | 'square' | 'corner' | 'twist' | 'line' | 'ell' | 'tee' | 'zig'

/** 相対座標。先頭のセルを回転の基準にする。はじめの五つは handoff/cases.json の shapes と一致する。 */
export const SHAPES: Record<ShapeName, readonly V3[]> = {
  bar: [[0, 0, 0], [1, 0, 0]],
  elbow: [[0, 0, 0], [1, 0, 0], [0, 0, 1]],
  square: [[0, 0, 0], [1, 0, 0], [0, 0, 1], [1, 0, 1]],
  corner: [[0, 0, 0], [1, 0, 0], [0, 0, 1], [0, 1, 0]],
  twist: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [1, 1, 1]],
  // 三つ並びを含む形は、まんなかを基準にする。回しても大きく振れない
  line: [[0, 0, 0], [-1, 0, 0], [1, 0, 0]],
  ell: [[0, 0, 0], [-1, 0, 0], [1, 0, 0], [1, 0, 1]],
  tee: [[0, 0, 0], [-1, 0, 0], [1, 0, 0], [0, 0, 1]],
  zig: [[0, 0, 0], [-1, 0, 0], [0, 0, 1], [1, 0, 1]],
}

/** 行優先 3×3 整数行列 */
export type Mat = readonly number[]
export const IDENTITY: Mat = [1, 0, 0, 0, 1, 0, 0, 0, 1]

export const mulMat = (a: Mat, b: Mat): Mat => {
  const r: number[] = []
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
    r.push(a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!)
  return r
}

export const applyMat = (m: Mat, v: V3): V3 => [
  m[0]! * v[0] + m[1]! * v[1] + m[2]! * v[2] + 0,
  m[3]! * v[0] + m[4]! * v[1] + m[5]! * v[2] + 0,
  m[6]! * v[0] + m[7]! * v[1] + m[8]! * v[2] + 0,
]

const det = (m: Mat): number =>
  m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) - m[1]! * (m[3]! * m[8]! - m[5]! * m[6]!) + m[2]! * (m[3]! * m[7]! - m[4]! * m[6]!)

/** 右手系の90°回転。dir=+1 は軸の先端から見て反時計回り。 */
export function quarterTurn(axis: Axis, dir: 1 | -1): Mat {
  const s = dir
  if (axis === 0) return [1, 0, 0, 0, 0, -s, 0, s, 0]
  if (axis === 1) return [0, 0, s, 0, 1, 0, -s, 0, 0]
  return [0, -s, 0, s, 0, 0, 0, 0, 1]
}

/** 行列式+1の符号付き軸置換、24個。鏡像は含まない。 */
export const ROTATIONS: readonly Mat[] = (() => {
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
  const out: Mat[] = []
  for (const p of perms) for (let s = 0; s < 8; s++) {
    const m = [0, 0, 0, 0, 0, 0, 0, 0, 0]
    for (let r = 0; r < 3; r++) m[r * 3 + p[r]!] = (s >> r) & 1 ? -1 : 1
    if (det(m) === 1) out.push(m)
  }
  return out
})()

export const compareCells = (a: V3, b: V3): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/** 各軸の最小値を引き、辞書順に並べる */
export function normalizeCells(cells: readonly V3[]): V3[] {
  const min = [0, 1, 2].map(i => Math.min(...cells.map(c => c[i]!)))
  return cells.map(c => [c[0] - min[0]!, c[1] - min[1]!, c[2] - min[2]!] as V3).sort(compareCells)
}

/** 重複を除いた全姿勢 */
export function orientations(cells: readonly V3[]): V3[][] {
  const seen = new Map<string, V3[]>()
  for (const m of ROTATIONS) {
    const n = normalizeCells(cells.map(c => applyMat(m, c)))
    const k = JSON.stringify(n)
    if (!seen.has(k)) seen.set(k, n)
  }
  return [...seen.values()]
}
