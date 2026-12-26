import { RULES, SCORE } from '../tuning'
import { Board, canFit, landing, placements, type Blob, type ClearWave } from './board'
import { carry, clearance, heldAt, matToQuat, settled, type Goal, type Held } from './carry'
import { Bag, Rng } from './rng'
import { IDENTITY, ROTATIONS, SHAPES, applyMat, compareCells, mulMat, normalizeCells, quarterTurn, type Mat, type ShapeName } from './shapes'
import { SIZE, addV, type Axis, type BlobId, type V3 } from './types'

export type Phase = 'hold' | 'fall' | 'impact' | 'squeeze' | 'refall' | 'supply' | 'over'

export type Piece = {
  id: BlobId; shape: ShapeName; color: number
  mat: Mat
  /** 基準セル(形の先頭セル)の横位置。回転しても変わらない */
  x: number; z: number
  /** 目標とする構えの高さ */
  y: number
  /** いま実際にある姿勢。毎tick新しい値に差し替わる */
  at: Held
}

export type DropPlan = {
  id: BlobId
  from: V3
  cells: readonly V3[]
  startTick: number
  impactTick: number
}

export type GameEvent =
  | { type: 'spawn'; piece: Piece }
  | { type: 'pose'; piece: Piece }
  | { type: 'release'; plan: DropPlan; piece: Piece; pivotY: number }
  /** gain はこの出来事で入った点、score は入った後の合計 */
  | { type: 'land'; blob: Blob; gain: number; score: number }
  /** total は消した面数の合計 */
  | { type: 'clear'; wave: ClearWave; chain: number; total: number; gain: number; score: number }
  | { type: 'refall'; wave: ClearWave }
  | { type: 'over'; cleared: number; bestChain: number; score: number }

const COLORS = 6
export const fallTicks = (distance: number): number =>
  Math.ceil(Math.sqrt((2 * Math.max(0, distance)) / RULES.gravity) * RULES.tickHz - 1e-9)
/** layers 面を同時に消した波の点。chain はその手の何波目か */
export const waveScore = (layers: number, chain: number): number => SCORE.layer * layers ** 2 * chain

/** 60 Hzで進む、描画も音も知らない盤面の手順。 */
export class Game {
  board = new Board()
  piece: Piece | null = null
  phase: Phase = 'supply'
  tickCount = 0
  score = 0
  cleared = 0
  bestChain = 0
  drops = 0
  /** ピースを動かしたか回した回数。狙いが変わっていないかを、操作の側が見分ける */
  moves = 0
  /** 自動落下までの秒数。0なら手動のみ */
  autoDropSec = 0
  private chain = 0
  private until = 0
  private heldSince = 0
  private low = false
  /** 姿勢が追いつくのを待っている解放。一度だけ予約し、以後の入力は受け付けない */
  private waiting: 'low' | 'free' | null = null
  private still = 0
  private plan: DropPlan | null = null
  private wave: ClearWave | null = null
  private bag: Bag
  private paint: Rng
  private lastColor = -1
  private events: GameEvent[] = []

  constructor(readonly seed: number) {
    this.bag = new Bag(new Rng(seed))
    this.paint = new Rng(seed ^ 0x51f15e)
  }

  drain(): GameEvent[] { const e = this.events; this.events = []; return e }

  /** 基準セルから見た、現在の姿勢のセル */
  relCells(p: Piece): V3[] { return SHAPES[p.shape].map(c => applyMat(p.mat, c)) }

  /** ガイド・配置・離せるかの判定。基準セルの着地位置とワールドセルを返す。 */
  target(p: Piece | null = this.piece): { cells: V3[]; pivotY: number } | null {
    if (!p) return null
    const rel = this.relCells(p)
    const min = [0, 1, 2].map(i => Math.min(...rel.map(c => c[i]!)))
    const at = landing(this.board.heights(), normalizeCells(rel), p.x + min[0]!, p.z + min[2]!)
    if (!at) return null
    const pivotY = at.y - min[1]!
    return { pivotY, cells: rel.map(c => addV(c, [p.x, pivotY, p.z])) }
  }

  /** 構えの高さ。通る山より必ず上にある。 */
  hoverY(p: Piece, low = this.low): number {
    const rel = this.relCells(p)
    const minY = Math.min(...rel.map(c => c[1]))
    const h = this.board.heights()
    if (low) {
      const t = this.target(p)
      if (t) return t.pivotY + RULES.lowGap
      const under = Math.max(...rel.map(c => h[p.z + c[2]]![p.x + c[0]]! - c[1]))
      return under + RULES.lowGap
    }
    const top = Math.max(...h.flat())
    return Math.min(RULES.hoverMax, Math.max(RULES.hoverMin, top + RULES.hoverGap)) - minY
  }

  move(dx: number, dz: number): boolean {
    const p = this.piece
    if (this.phase !== 'hold' || !p || this.waiting) return false
    const n = this.clampInside({ ...p, x: p.x + dx, z: p.z + dz })
    if (n.x === p.x && n.z === p.z) return false
    p.x = n.x; p.z = n.z
    this.moves++
    this.events.push({ type: 'pose', piece: { ...p } })
    return true
  }

  moveTo(x: number, z: number): boolean {
    const p = this.piece
    return p ? this.move(Math.round(x) - p.x, Math.round(z) - p.z) : false
  }

  rotate(axis: Axis, dir: 1 | -1): boolean {
    const p = this.piece
    if (this.phase !== 'hold' || !p || this.waiting) return false
    const n = this.clampInside({ ...p, mat: mulMat(quarterTurn(axis, dir), p.mat) })
    p.mat = n.mat; p.x = n.x; p.z = n.z
    this.moves++
    this.events.push({ type: 'pose', piece: { ...p } })
    return true
  }

  setLow(on: boolean): void { this.low = on }
  get isLow(): boolean { return this.low }
  /** 離す入力を受け付け、姿勢が整うのを待っているか */
  get isReleasing(): boolean { return this.waiting !== null }

  private goal(p: Piece, low = this.waiting ? this.waiting === 'low' : this.low): Goal {
    return { x: p.x + 0.5, y: this.hoverY(p, low) + 0.5, z: p.z + 0.5, q: matToQuat(p.mat), low }
  }

  /**
   * 離す。着地予測と同じ配置を予約し、以後の入力は受け付けない。
   * 「そっと」は低い構えに着いて一拍おくまで、ふつうは通り道の山を越えるまで、一度だけ待つ。
   */
  release(low = this.low): boolean {
    const p = this.piece
    if (this.phase !== 'hold' || !p || this.waiting || !this.target(p)) return false
    this.waiting = low ? 'low' : 'free'
    this.still = 0
    if (!low && this.canLetGo(p)) this.letGo(p)
    return true
  }

  /** いまの実際の姿勢から、下の山に触れずに落とせるか */
  private canLetGo(p: Piece): boolean {
    const to = this.goal(p), y = p.at.p[1], land = this.target(p)!.pivotY + 0.5
    if (this.waiting === 'low') {
      this.still = settled(p.at, to) ? this.still + 1 : 0
      return this.still >= RULES.gentleWait
    }
    // 残りの横移動と回転は落ち始めに終わる。そのぶんの余裕を見る
    return Math.min(y, p.at.tail[1] + 0.3) >= Math.max(land + RULES.lowGap * 0.9, clearance(this.board.heights(), p.shape, p.at, to) + 0.3)
  }

  private letGo(p: Piece): void {
    const t = this.target(p)!, y = p.at.p[1] - 0.5
    this.waiting = null
    this.plan = {
      id: p.id, from: [p.x, y, p.z], cells: t.cells, startTick: this.tickCount,
      impactTick: this.tickCount + Math.max(1, fallTicks(y - t.pivotY)),
    }
    this.phase = 'fall'
    this.chain = 0
    this.drops++
    this.events.push({ type: 'release', plan: this.plan, piece: { ...p, y }, pivotY: t.pivotY })
  }

  tick(): void {
    this.tickCount++
    switch (this.phase) {
      case 'hold': {
        const p = this.piece!
        // 前のtickの姿勢は柔体にも伝わっている。離すならその姿勢から
        if (this.waiting && this.canLetGo(p)) { this.letGo(p); return }
        const to = this.goal(p)
        p.y = to.y - 0.5
        p.at = carry(p.at, to, clearance(this.board.heights(), p.shape, p.at, to))
        if (this.waiting) return
        if (this.autoDropSec > 0 && this.tickCount - this.heldSince >= this.autoDropSec * RULES.tickHz) this.release()
        return
      }
      case 'fall': {
        if (this.tickCount < this.plan!.impactTick) return
        const blob = this.board.add(this.plan!.cells, this.piece!.color, this.plan!.id)
        this.piece = null
        this.plan = null
        this.events.push({ type: 'land', blob, gain: SCORE.place, score: (this.score += SCORE.place) })
        this.enter('impact', RULES.impactWait)
        return
      }
      case 'impact': {
        if (this.tickCount < this.until) return
        this.wave = this.board.clear()
        if (!this.wave) { this.enter('supply', RULES.supplyWait); return }
        this.chain++
        this.cleared += this.wave.layers.length
        this.bestChain = Math.max(this.bestChain, this.chain)
        const gain = waveScore(this.wave.layers.length, this.chain)
        this.events.push({ type: 'clear', wave: this.wave, chain: this.chain, total: this.cleared, gain, score: (this.score += gain) })
        this.enter('squeeze', RULES.squeezeTicks)
        return
      }
      case 'squeeze': {
        if (this.tickCount < this.until) return
        this.events.push({ type: 'refall', wave: this.wave! })
        const far = Math.max(0, ...this.wave!.fragments.map(f => f.drop))
        this.enter('refall', fallTicks(far))
        return
      }
      case 'refall':
        if (this.tickCount >= this.until) this.enter('impact', RULES.impactWait)
        return
      case 'supply':
        if (this.tickCount >= this.until) this.supply()
        return
      case 'over': return
    }
  }

  /** 次の tick から数えて何 tick 後に、何層が消えるか。決まっていなければ null */
  get upcoming(): { ticks: number; layers: number } | null {
    if (this.phase !== 'impact') return null
    const layers = this.board.fullLayers().length
    return layers ? { ticks: Math.max(1, this.until - this.tickCount), layers } : null
  }

  private enter(phase: Phase, ticks: number): void { this.phase = phase; this.until = this.tickCount + ticks }

  private pickColor(): number {
    let c = this.paint.int(COLORS)
    if (c === this.lastColor) c = (c + 1 + this.paint.int(COLORS - 1)) % COLORS
    return (this.lastColor = c)
  }

  private supply(): void {
    const shape = this.bag.next()
    if (!canFit(this.board.heights(), SHAPES[shape])) {
      this.phase = 'over'
      this.events.push({ type: 'over', cleared: this.cleared, bestChain: this.bestChain, score: this.score })
      return
    }
    this.hold(shape, this.pickColor())
  }

  /** 指定の形を構える。位置を省くと、合法で中央に近いところから始める。 */
  hold(shape: ShapeName, color: number, pose?: { mat?: Mat; x: number; z: number }): Piece {
    const base = { id: this.board.allocId(), shape, color, y: 0, at: heldAt(0, 0, 0, IDENTITY) }
    const p: Piece = pose
      ? this.clampInside({ ...base, mat: pose.mat ?? IDENTITY, x: pose.x, z: pose.z })
      : this.startPose(base)
    p.y = this.hoverY(p, false)
    p.at = heldAt(p.x + 0.5, p.y + 0.5 + RULES.appearGap, p.z + 0.5, p.mat)
    this.waiting = null
    this.piece = p
    this.phase = 'hold'
    this.heldSince = this.tickCount
    this.events.push({ type: 'spawn', piece: { ...p } })
    return p
  }

  private startPose(base: Omit<Piece, 'mat' | 'x' | 'z'>): Piece {
    const h = this.board.heights()
    const fits = placements(h, SHAPES[base.shape])
    let best: Piece | null = null, bestD = Infinity
    ROTATIONS.forEach(mat => {
      const rel = SHAPES[base.shape].map(c => applyMat(mat, c))
      const min = [0, 1, 2].map(i => Math.min(...rel.map(c => c[i]!)))
      const n = JSON.stringify(normalizeCells(rel))
      const turned = mat.every((v, i) => v === IDENTITY[i]) ? 0 : 100
      for (const f of fits) {
        if (JSON.stringify(f.cells) !== n) continue
        const x = f.at.u - min[0]!, z = f.at.v - min[2]!
        const cx = rel.reduce((s, c) => s + c[0], 0) / rel.length + x + 0.5 - SIZE[0] / 2
        const cz = rel.reduce((s, c) => s + c[2], 0) / rel.length + z + 0.5 - SIZE[2] / 2
        const d = turned + cx * cx + cz * cz
        if (d < bestD - 1e-9) { bestD = d; best = { ...base, mat, x, z } }
      }
    })
    return best!
  }

  /** 壁を越えた分だけ内側へ押し戻す */
  private clampInside(p: Piece): Piece {
    const rel = this.relCells(p)
    const lim = (i: 0 | 2, v: number): number => {
      const lo = Math.min(...rel.map(c => c[i])), hi = Math.max(...rel.map(c => c[i]))
      return Math.min(SIZE[i] - 1 - hi, Math.max(-lo, v))
    }
    return { ...p, x: lim(0, p.x), z: lim(2, p.z) }
  }

  /** 比較用。塊IDを含まない占有と記録 */
  snapshot(): string {
    const blobs = [...this.board.blobs.values()].map(b => ({ c: b.color, k: [...b.cells].sort(compareCells) }))
    blobs.sort((a, b) => compareCells(a.k[0]!, b.k[0]!))
    return JSON.stringify({ blobs, score: this.score, cleared: this.cleared, best: this.bestChain, tick: this.tickCount, phase: this.phase })
  }
}
