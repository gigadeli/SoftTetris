import { Game } from '../game/game'
import type { V3 } from '../game/types'
import { PHYS, RULES } from '../tuning'
import type { App } from './app'

/** 触れ続けたときの融け合いを、同じ条件で見比べる固定の盤面。検証場(?lab)だけが使う */
type Setup = {
  label: string
  blobs: [cells: V3[], color: number][]
  /** 下の層を溶かせるか */
  melts?: boolean
}
const row = (y: number, colors: readonly number[]): Setup['blobs'] => [
  [[[0, y, 0], [1, y, 0], [0, y, 1]], colors[0]!], [[[2, y, 0], [3, y, 0], [3, y, 1]], colors[1]!], [[[1, y, 1], [1, y, 2], [0, y, 2]], colors[2]!],
  [[[2, y, 1], [2, y, 2]], colors[3]!], [[[3, y, 2], [3, y, 3], [2, y, 3]], colors[4]!], [[[0, y, 3], [1, y, 3]], colors[5]!],
]
export const KNEAD = {
  pair: { label: '異色・上下', blobs: [[[[1, 0, 1], [1, 0, 2], [2, 0, 2]], 1], [[[1, 1, 1], [1, 1, 2], [1, 2, 1]], 0]] },
  same: { label: '同色・上下', blobs: [[[[1, 0, 1], [1, 0, 2], [2, 0, 2]], 1], [[[1, 1, 1], [1, 1, 2], [1, 2, 1]], 1]] },
  side: { label: '異色・横', blobs: [[[[1, 0, 1], [1, 1, 1], [1, 0, 2]], 3], [[[2, 0, 1], [2, 1, 1], [2, 0, 2]], 4]] },
  three: { label: '三色', blobs: [[[[1, 0, 2], [1, 0, 1]], 1], [[[2, 0, 2], [2, 1, 2]], 3], [[[1, 1, 2], [1, 1, 1], [1, 2, 2]], 0]] },
  apart: { label: '離れたまま', blobs: [[[[0, 0, 1], [0, 0, 2], [0, 1, 1]], 1], [[[2, 0, 1], [2, 0, 2], [2, 1, 1]], 0], [[[1, 0, 3]], 3]] },
  part: {
    label: '途中で離れる', melts: true,
    blobs: [
      [[[0, 0, 0], [1, 0, 0], [0, 0, 1], [1, 0, 1]], 5], [[[0, 0, 2], [1, 0, 2], [0, 0, 3], [1, 0, 3]], 3],
      ...row(1, [2, 5, 3, 1, 4, 2]),
      [[[1, 2, 2], [1, 3, 2], [2, 3, 2]], 0], [[[2, 2, 2]], 1],
    ],
  },
  melt: { label: '下が溶ける', melts: true, blobs: [...row(0, [2, 5, 3, 1, 4, 0]), [[[1, 1, 2], [1, 2, 2], [1, 1, 1]], 0], [[[2, 1, 2], [2, 1, 3], [2, 1, 1]], 1], [[[2, 2, 2], [2, 2, 1]], 3]] },
} as const satisfies Record<string, Setup>
export type KneadCase = keyof typeof KNEAD

export class Knead {
  private game = new Game(1)
  private half = 0
  private melting = false
  constructor(private app: App, readonly kind: KneadCase) {
    const s: Setup = KNEAD[kind], { stage } = app
    app.show('toy')
    stage.widen(4)
    app.audio.reset()
    app.bench = this
    for (const [cells, color] of s.blobs) { const b = this.game.board.add(cells.map(c => [...c] as V3), color); stage.place(b.id, b.cells, b.color) }
    this.game.drain()
    const all: V3[] = s.blobs.flatMap(b => b[0]), rig = app.view.rig, lo = [0, 1, 2].map(i => Math.min(...all.map(c => c[i]!))), hi = [0, 1, 2].map(i => Math.max(...all.map(c => c[i]!)) + 1)
    rig.frameX = (lo[0]! + hi[0]!) / 2; rig.frameZ = (lo[2]! + hi[2]!) / 2
    rig.frameHalf = Math.max(hi[0]! - lo[0]!, hi[2]! - lo[2]!) / 2 + 0.12
    rig.frameLow = -0.2; rig.frameTop = hi[1]! + 0.1
    rig.snap()
  }

  /** 触れてから sec 秒の状態まで、音を出さずに進める */
  age(sec: number): void {
    const n = Math.round(sec * PHYS.hz)
    for (let i = 0; i < n; i++) { this.app.stage.step(); this.app.stage.bonds.drain() }
  }

  get canMelt(): boolean { return !this.melting && !!(KNEAD[this.kind] as Setup).melts }
  /** そろった層を溶かす。上の塊は、いつもの連鎖と同じ順で落ちる */
  melt(): void {
    if (!this.canMelt) return
    this.melting = true
    ;(this.game as unknown as { enter(p: string, n: number): void }).enter('impact', RULES.impactWait)
    this.app.stage.handle({ type: 'land', blob: [...this.game.board.blobs.values()].at(-1)!, gain: 0, score: 0 }, this.game)
  }

  /** 120 Hzで呼ぶ */
  follow(): void {
    if (this.melting && this.half === 0 && !['supply', 'hold', 'over'].includes(this.game.phase)) {
      this.game.tick()
      for (const e of this.game.drain()) {
        this.app.stage.handle(e, this.game)
        if (e.type === 'clear') this.app.audio.dissolve(this.game.tickCount, e.wave.layers.length)
      }
    }
    this.half ^= 1
  }
}
