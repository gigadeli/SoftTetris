export type V3 = readonly [number, number, number]
export type BlobId = number
export type Axis = 0 | 1 | 2

/** 盤面の大きさ [幅X, 高さY, 奥行きZ] */
export const SIZE: V3 = [4, 6, 4]

export const cellKey = (c: V3): string => `${c[0]},${c[1]},${c[2]}`
export const addV = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const subV = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
