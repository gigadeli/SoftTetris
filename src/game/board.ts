import { CELLS, SIZE, cellKey, type BlobId, type V3 } from './types'
import { normalizeCells, orientations } from './shapes'

export type Blob = { id: BlobId; color: number; cells: V3[] }
export type Placement = { u: number; v: number; y: number }
export type Fragment = { id: BlobId; parent: BlobId; color: number; from: V3[]; to: V3[]; drop: number }
export type ClearWave = {
  layers: number[]
  /** 消える側の断片。描画と柔体が絞り切るために使う */
  removed: { parent: BlobId; color: number; cells: V3[] }[]
  /** 残る塊。切られていないものは id === parent */
  fragments: Fragment[]
}

/** 列ごとの「最上部セル+1」。heights[z][x] */
export type Heights = number[][]

/** 正規化済みの形を (u,v) に置いたときの着地点。ガイド・配置・終了判定のすべてがここを通る。 */
export function landing(heights: Heights, local: readonly V3[], u: number, v: number): Placement | null {
  const [W, H, D] = SIZE, bottom = new Map<number, number>()
  let top = 0
  for (const [x, y, z] of local) {
    const wx = x + u, wz = z + v
    if (wx < 0 || wx >= W || wz < 0 || wz >= D) return null
    const k = wz * W + wx
    bottom.set(k, Math.min(bottom.get(k) ?? Infinity, y))
    top = Math.max(top, y)
  }
  let base = -Infinity
  for (const [k, b] of bottom) base = Math.max(base, heights[Math.floor(k / W)]![k % W]! - b)
  return base + top <= H - 1 ? { u, v, y: base } : null
}

export function placements(heights: Heights, shape: readonly V3[]): { cells: V3[]; at: Placement }[] {
  const [W, , D] = SIZE, out: { cells: V3[]; at: Placement }[] = []
  for (const o of orientations(shape))
    for (let v = 0; v < D; v++) for (let u = 0; u < W; u++) {
      const at = landing(heights, o, u, v)
      if (at) out.push({ cells: o, at })
    }
  return out
}

/** 平たい板を、水平のまま置ける所すべて */
export function platesFit(heights: Heights, [a, b]: readonly [number, number]): { cells: V3[]; at: Placement }[] {
  const [W, , D] = SIZE, out: { cells: V3[]; at: Placement }[] = []
  for (const [w, d] of a === b ? [[a, b]] : [[a, b], [b, a]] as const) {
    const cells = Array.from({ length: w! * d! }, (_, i) => [i % w!, 0, Math.floor(i / w!)] as V3)
    for (let v = 0; v < D; v++) for (let u = 0; u < W; u++) { const at = landing(heights, cells, u, v); if (at) out.push({ cells, at }) }
  }
  return out
}

export const canFit = (heights: Heights, shape: readonly V3[]): boolean => placements(heights, shape).length > 0

const NEIGHBORS: readonly V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]

/** 面で隣り合う6方向だけを連結とみなす */
export function components(cells: readonly V3[]): V3[][] {
  const left = new Map(cells.map(c => [cellKey(c), c] as const))
  const out: V3[][] = []
  for (const start of cells) {
    if (!left.delete(cellKey(start))) continue
    const comp: V3[] = [], stack: V3[] = [start]
    while (stack.length) {
      const c = stack.pop()!
      comp.push(c)
      for (const n of NEIGHBORS) {
        const m = left.get(`${c[0] + n[0]},${c[1] + n[1]},${c[2] + n[2]}`)
        if (m) { left.delete(cellKey(m)); stack.push(m) }
      }
    }
    out.push(comp)
  }
  return out
}

export class Board {
  readonly blobs = new Map<BlobId, Blob>()
  private nextId = 1

  allocId(): BlobId { return this.nextId++ }

  grid(): Map<string, BlobId> {
    const g = new Map<string, BlobId>()
    for (const b of this.blobs.values()) for (const c of b.cells) g.set(cellKey(c), b.id)
    return g
  }

  heights(): Heights {
    const [W, , D] = SIZE, h: Heights = Array.from({ length: D }, () => new Array<number>(W).fill(0))
    for (const b of this.blobs.values()) for (const [x, y, z] of b.cells) h[z]![x] = Math.max(h[z]![x]!, y + 1)
    return h
  }

  add(cells: readonly V3[], color = 0, id = this.allocId()): Blob {
    const [W, H, D] = SIZE, g = this.grid()
    for (const c of cells) {
      if (c[0] < 0 || c[0] >= W || c[1] < 0 || c[1] >= H || c[2] < 0 || c[2] >= D) throw new Error(`盤外 ${cellKey(c)}`)
      if (g.has(cellKey(c))) throw new Error(`重複 ${cellKey(c)}`)
    }
    const b: Blob = { id, color, cells: cells.map(c => [...c] as unknown as V3) }
    this.blobs.set(id, b)
    return b
  }

  fullLayers(): number[] {
    const n = new Array<number>(SIZE[1]).fill(0)
    for (const b of this.blobs.values()) for (const c of b.cells) n[c[1]]!++
    return n.flatMap((k, y) => (k === CELLS ? [y] : []))
  }

  /** 完成層を一括で除き、塊ごとに分け、全片を同時に落とした結果までを確定する。なければ null。 */
  clear(): ClearWave | null {
    const layers = this.fullLayers()
    if (!layers.length) return null
    const removed: ClearWave['removed'] = [], pieces: Omit<Fragment, 'to' | 'drop'>[] = []
    for (const b of this.blobs.values()) {
      const gone = b.cells.filter(c => layers.includes(c[1]))
      if (!gone.length) { pieces.push({ id: b.id, parent: b.id, color: b.color, from: b.cells }); continue }
      for (const cells of components(gone)) removed.push({ parent: b.id, color: b.color, cells })
      for (const cells of components(b.cells.filter(c => !layers.includes(c[1]))))
        pieces.push({ id: this.allocId(), parent: b.id, color: b.color, from: cells })
    }
    const drops = settle(pieces.map(p => p.from))
    const fragments = pieces.map((p, i) => ({
      ...p, drop: drops[i]!, to: p.from.map(c => [c[0], c[1] - drops[i]!, c[2]] as V3),
    }))
    this.blobs.clear()
    for (const f of fragments) this.blobs.set(f.id, { id: f.id, color: f.color, cells: f.to })
    return { layers, removed, fragments }
  }

  /** 盤面を変えずに、次に消える内容だけを調べる(IDは仮のもの)。more は、これから着く塊 */
  peek(more?: Blob): ClearWave | null {
    const b = new Board()
    b.nextId = this.nextId
    for (const [id, x] of this.blobs) b.blobs.set(id, x)
    if (more) b.blobs.set(more.id, more)
    return b.clear()
  }

  cells(): V3[] { return [...this.blobs.values()].flatMap(b => b.cells) }
}

/** 床から支持をたどり、支えのない塊を同時に1段ずつ下げる。各塊の落下段数を返す。 */
export function settle(blobs: readonly (readonly V3[])[]): number[] {
  const drop = blobs.map(() => 0)
  for (;;) {
    const owner = new Map<string, number>()
    blobs.forEach((cells, i) => cells.forEach(c => owner.set(`${c[0]},${c[1] - drop[i]!},${c[2]}`, i)))
    const above: Set<number>[] = blobs.map(() => new Set())
    const supported = new Set<number>()
    blobs.forEach((cells, i) => {
      for (const c of cells) {
        const y = c[1] - drop[i]!
        if (y === 0) { supported.add(i); continue }
        const under = owner.get(`${c[0]},${y - 1},${c[2]}`)
        if (under !== undefined && under !== i) above[under]!.add(i)
      }
    })
    const queue = [...supported]
    while (queue.length) for (const j of above[queue.pop()!]!) if (!supported.has(j)) { supported.add(j); queue.push(j) }
    if (supported.size === blobs.length) return drop
    for (let i = 0; i < drop.length; i++) if (!supported.has(i)) drop[i]!++
  }
}

export { normalizeCells }
