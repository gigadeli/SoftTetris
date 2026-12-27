import { placements } from '../game/board'
import type { Game } from '../game/game'
import { Rng } from '../game/rng'
import { ROTATIONS, SHAPES, applyMat, normalizeCells, type Mat } from '../game/shapes'
import { SIZE, type V3 } from '../game/types'
import { RULES } from '../tuning'

/** think は一手を考える秒数、miss は置き方の雑さ。0 ならほぼ最善に置く */
export type Skill = { think: number; miss: number }

/** 盤の良し悪し。穴・高さ・でこぼこが少なく、そろいかけの段が多いほど良い。塊の分かれ方は無視する */
function rate(g: Uint8Array): number {
  const [W, H] = SIZE, n = W * W, h = new Array<number>(n).fill(0)
  let clears = 0, holes = 0, near = 0, sum = 0, bump = 0, top = 0, r = 0
  for (let y = 0; y < H; y++) {
    let k = 0
    for (let i = 0; i < n; i++) k += g[y * n + i]!
    if (k === n) { clears++; continue }
    for (let i = 0; i < n; i++) if (g[y * n + i]) { holes += r - h[i]!; h[i] = r + 1 }
    near += (k / n) ** 2; r++
  }
  for (let i = 0; i < n; i++) {
    sum += h[i]!; top = Math.max(top, h[i]!)
    if (i % W) bump += Math.abs(h[i]! - h[i - 1]!)
    if (i >= W) bump += Math.abs(h[i]! - h[i - W]!)
  }
  return clears * 6 - holes * 4 - sum * 0.6 - bump * 0.45 - top * top * 0.35 + near * 3
}

/** 手元で対戦を試すための、自動の相手。人と同じ規則の Game を操作する。 */
export class Bot {
  private rng: Rng
  private id = -1
  private due = 0
  private search: Generator<void, { mat: Mat; x: number; z: number } | null> | null = null
  private pick: { mat: Mat; x: number; z: number } | null = null
  constructor(readonly game: Game, public skill: Skill, seed: number) { this.rng = new Rng(seed ^ 0x9e3779) }

  /** ルールの1刻みごとに、game.tick() の前に呼ぶ。候補は小分けに調べ、描画を止めない */
  tick(): void {
    const { game: g } = this, p = g.piece
    if (g.phase !== 'hold' || !p || g.isReleasing) return
    if (p.id !== this.id) {
      this.id = p.id; this.pick = null; this.search = this.look()
      this.due = g.tickCount + this.skill.think * (0.6 + 0.8 * this.rng.next()) * RULES.tickHz
    }
    const r = this.search?.next()
    if (r?.done) { this.pick = r.value; this.search = null }
    if (this.search || g.tickCount < this.due) return
    if (this.pick) g.set(this.pick)
    g.release(false)
  }

  private *look(): Generator<void, { mat: Mat; x: number; z: number } | null> {
    const [W, H] = SIZE, n = W * W, g = new Uint8Array(H * n), shape = SHAPES[this.game.piece!.shape]
    for (const c of this.game.board.cells()) g[c[1] * n + c[2] * W + c[0]] = 1
    let best: { cells: V3[]; u: number; v: number } | null = null, hi = -Infinity, k = 0
    for (const { cells, at } of placements(this.game.board.heights(), shape)) {
      const on = cells.map(c => (c[1] + at.y) * n + (c[2] + at.v) * W + c[0] + at.u)
      for (const i of on) g[i] = 1
      const v = rate(g) + this.rng.next() * this.skill.miss
      for (const i of on) g[i] = 0
      if (v > hi) { hi = v; best = { cells, u: at.u, v: at.v } }
      if (++k % 24 === 0) yield
    }
    if (!best) return null
    const want = JSON.stringify(best.cells)
    for (const mat of ROTATIONS) {
      const rel = shape.map(c => applyMat(mat, c))
      if (JSON.stringify(normalizeCells(rel)) === want) return { mat, x: best.u - Math.min(...rel.map(c => c[0])), z: best.v - Math.min(...rel.map(c => c[2])) }
    }
    return null
  }
}
