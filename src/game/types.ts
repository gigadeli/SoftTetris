export type V3 = readonly [number, number, number]
export type BlobId = number
export type Axis = 0 | 1 | 2

/** 選べる広さ。一辺のマス数で、初めの値が標準 */
export const WIDES = [4, 5, 6, 7] as const
export type Wide = (typeof WIDES)[number]
const size: [number, number, number] = [WIDES[0], 6, WIDES[0]]
/** 盤面の大きさ [幅X, 高さY, 奥行きZ] */
export const SIZE: V3 = size
/** いまの一辺のマス数と、一段のマス数。長さや番号の計算は、どれもこれを使うときに読む */
export let WIDE: Wide = WIDES[0]
export let CELLS = WIDE * WIDE
/** 広さを替える。盤面・物理・描画に物が残っていない、局の切れ目でだけ呼ぶ */
export function setWide(n: Wide): void { size[0] = size[2] = WIDE = n; CELLS = n * n }
/** マスの番号 z×一辺+x から、横と奥行きの位置へ戻す */
export const colOf = (c: number): number => c % WIDE
export const rowOf = (c: number): number => Math.floor(c / WIDE)

export const cellKey = (c: V3): string => `${c[0]},${c[1]},${c[2]}`
export const addV = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const subV = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
