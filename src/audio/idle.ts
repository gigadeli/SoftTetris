import type { BlobId } from '../game/types'
import { IDLE } from '../tuning'

/** 小さな音の元になる場所。面なら触れ合う二つ、塊なら一つの番号を持つ。weight は選ばれやすさ */
export type Spot = { key: string; pair: readonly BlobId[]; point: readonly [number, number, number]; weight: number; face: boolean }
/** 鳴らす一粒。second は、続けて鳴る弱い方 */
export type Grain = { name: string; trim: number; level: number; rate: number; spot: Spot; second: boolean }

/**
 * 置いていない間の、ごく小さな音の時計。箱全体で予定は一つだけ持つ。
 * 遊びの時刻だけで動き、乱数もここだけのもの。落ち着いた間を数えるだけで、物理にも、ほかの音の並びにも触れない。
 */
export class Idle {
  /** 次に鳴らす、遊びの時刻(秒) */
  next: number | null = null
  private since = 0
  private pair: { at: number; key: string } | null = null
  private last: string[] = []
  private seed = 24071

  private rnd(): number { this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0; return this.seed / 4294967296 }
  private span([a, b]: readonly [number, number]): number { return a + (b - a) * this.rnd() }

  /** 予定を捨てる。次に落ち着いたところから、静かな間を取り直す */
  clear(): void { this.next = this.pair = null }

  /** 物理の1刻み。calm は、ほかの音も落下もなく落ち着いているか。spots は鳴らすと決めたときだけ調べる */
  step(sec: number, calm: boolean, has: (name: string) => boolean, spots: () => readonly Spot[]): Grain | null {
    if (!calm) { this.clear(); return null }
    if (this.next === null) { this.since = sec; this.next = sec + this.span(IDLE.first); return null }
    if (this.pair && sec >= this.pair.at) {
      // 二粒目は、鳴る直前に相手が残っているかを見直す
      const { key } = this.pair, spot = spots().find(s => s.key === key)
      this.pair = null
      return spot ? this.make(spot, has, true) : null
    }
    if (sec < this.next) return null
    // 長く静かなときほど間を空ける
    this.next = sec + this.span(IDLE.gap) * (1 + IDLE.widen * Math.min(1, (sec - this.since) / IDLE.widenBy))
    const spot = this.choose(spots()), two = this.rnd() < IDLE.twice, apart = this.span(IDLE.apart)
    if (!spot) return null
    const g = this.make(spot, has, false)
    if (g && two) this.pair = { at: sec + apart, key: spot.key }
    return g
  }

  private choose(list: readonly Spot[]): Spot | undefined {
    let u = this.rnd() * list.reduce((s, q) => s + q.weight, 0)
    return list.find(q => (u -= q.weight) < 0) ?? list.at(-1)
  }
  private make(spot: Spot, has: (name: string) => boolean, second: boolean): Grain | null {
    // 剥がれる音は、触れ合う面だけで鳴らす。直前の素材は続けない
    const pool = [...IDLE.pop, ...IDLE.ooze, ...(spot.face ? IDLE.lift : [])].filter(([n]) => has(n) && !this.last.includes(n))
    const u = this.rnd(), louder = this.span([-IDLE.vary, IDLE.vary]), bend = this.span([-IDLE.bend, IDLE.bend]), take = pool[Math.floor(u * pool.length)]
    if (!take) return null
    this.last.push(take[0]); if (this.last.length > 2) this.last.shift()
    return { name: take[0], trim: take[1], level: IDLE.gain * 10 ** (louder / 20) * (second ? IDLE.second : 1), rate: 1 + bend, spot, second }
  }
}
