import { carry, heldAt, matToQuat } from '../game/carry'
import type { Piece } from '../game/game'
import { ROTATIONS, SHAPES, applyMat, compareCells, type Mat, type ShapeName } from '../game/shapes'
import { addV, type V3 } from '../game/types'
import { RULES, TOY_LEAD_SEC } from '../tuning'
import type { Stage } from './stage'

/** 基準シーン。盤面のルールを通さず、同じ条件で何度でも落とし直せる。 */
export type ToyCase = 'normal' | 'low' | 'floor' | 'corner'
type Setup = { label: string; base: { cells: V3[]; color: number }[]; cells: V3[]; pivot: V3; gap: number }

const RED: V3[] = [[1, 0, 1], [1, 0, 2]]
export const TOY: Record<ToyCase, Setup> = {
  normal: { label: 'ふつう', base: [{ cells: RED, color: 1 }], cells: [[1, 1, 1], [1, 2, 1], [2, 2, 1]], pivot: [1, 2, 1], gap: RULES.hoverGap },
  low: { label: 'そっと', base: [{ cells: RED, color: 1 }], cells: [[1, 1, 1], [1, 2, 1], [2, 2, 1]], pivot: [1, 2, 1], gap: RULES.lowGap },
  floor: { label: '床へ', base: [], cells: [[1, 0, 1], [1, 1, 1], [2, 1, 1]], pivot: [1, 1, 1], gap: RULES.hoverGap },
  corner: { label: '角へ', base: [{ cells: [[2, 0, 0], [2, 0, 1]], color: 1 }], cells: [[3, 0, 0], [3, 1, 0], [2, 1, 0]], pivot: [3, 1, 0], gap: RULES.hoverGap },
}

export function poseFor(shape: ShapeName, cells: readonly V3[], pivot: V3): Mat {
  const want = JSON.stringify([...cells].sort(compareCells))
  for (const m of ROTATIONS) {
    const got = SHAPES[shape].map(c => { const r = addV(applyMat(m, c), pivot); return [r[0] + 0, r[1] + 0, r[2] + 0] as V3 }).sort(compareCells)
    if (JSON.stringify(got) === want) return m
  }
  throw new Error('姿勢が見つかりません')
}

export class Toy {
  kind: ToyCase = 'normal'
  state: 'ready' | 'dropped' = 'ready'
  droppedAt = 0
  /** もう一度のあと、姿を見せてから自分で落ちるまでの残り刻み */
  private lead = 0
  private half = 0
  private id = 1
  private piece!: Piece
  constructor(private stage: Stage) {}

  /** 前回の接触・速度をすべて捨てて置き直す */
  setup(kind = this.kind): void {
    this.kind = kind
    const s = TOY[kind]
    this.stage.reset()
    this.id = 1
    for (const b of s.base) this.stage.place(this.id++, b.cells, b.color)
    const mat = poseFor('elbow', s.cells, s.pivot), y = s.pivot[1] + s.gap
    this.piece = {
      id: this.id++, shape: 'elbow', color: 0, mat, x: s.pivot[0], z: s.pivot[2], y,
      at: heldAt(s.pivot[0] + 0.5, y + 0.5 + RULES.appearGap, s.pivot[2] + 0.5, mat),
    }
    this.half = 0
    this.stage.handle({ type: 'spawn', piece: this.piece })
    this.state = 'ready'
    this.lead = 0
  }

  /** 構えから着地までに通る範囲 */
  bounds(): { lo: V3; hi: V3 } {
    const s = TOY[this.kind], all = [...s.base.flatMap(b => b.cells), ...s.cells, ...s.cells.map(c => [c[0], c[1] + RULES.hoverGap, c[2]] as const)]
    const pick = (f: (...v: number[]) => number, o: number): V3 => [0, 1, 2].map(a => f(...all.map(c => c[a]!)) + o) as unknown as V3
    return { lo: pick(Math.min, 0), hi: pick(Math.max, 1) }
  }

  /** 一押しで置き直し、姿を見せてから同じ条件で落とす */
  again(): void { this.setup(); this.lead = Math.round(TOY_LEAD_SEC * 120) }
  get waiting(): boolean { return this.lead > 0 }

  drop(): void {
    if (this.state !== 'ready') return
    this.lead = 0
    const y = TOY[this.kind].pivot[1]
    this.stage.handle({
      type: 'release', piece: this.piece, pivotY: y,
      plan: { id: this.piece.id, from: [this.piece.x, this.piece.y, this.piece.z], cells: TOY[this.kind].cells, startTick: 0, impactTick: 0 },
    })
    this.state = 'dropped'
    this.droppedAt = this.stage.world.time
  }

  /** 120 Hzで呼ぶ */
  follow(): void {
    if (this.state !== 'ready') return
    if (this.half === 0) {
      const p = this.piece
      p.at = carry(p.at, { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5, q: matToQuat(p.mat) }, -Infinity)
      this.stage.follow(p)
    }
    this.half ^= 1
    if (this.lead > 0 && --this.lead === 0) this.drop()
  }
  get pieceId(): number { return this.piece.id }
}
