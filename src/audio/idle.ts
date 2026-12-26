import type { BlobId } from '../game/types'
import { IDLE } from '../tuning'

/** 小さな音の元になる場所。面なら触れ合う二つ、塊なら一つの番号を持つ。weight は選ばれやすさ */
export type Spot = { key: string; pair: readonly BlobId[]; point: readonly [number, number, number]; weight: number; face: boolean }
/** 一粒の素材・大きさ・速さを決める乱数 */
type Draw = { u: number; louder: number; bend: number }
/** 鳴らす一粒。second は、続けて鳴る弱い方 */
export type Grain = { name: string; trim: number; level: number; rate: number; spot: Spot; second: boolean }

/**
 * 置いていない間の、ごく小さな音の時計。箱全体で予定は一つだけ持つ。
 * 間は遊びの時刻で数え、乱数もここだけのもの。落ち着いた間を数えるだけで、物理にも、ほかの音の並びにも触れない。
 */
export class Idle {
  /** 次に鳴らす、遊びの時刻(秒) */
  next: number | null = null
  private since = 0
  /**
   * 二粒目。at は遊びの時刻、from は一粒目が実際に鳴り始めた音の時刻。
   * 描画が詰まると遊びの時刻だけがまとめて進むので、両方の時計で間が空いてから鳴らす。draw は先に引いておく乱数
   */
  private pair: { at: number; key: string; from: number; apart: number; draw: Draw } | null = null
  private last: string[] = []
  private seed = 24071

  private rnd(): number { this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0; return this.seed / 4294967296 }
  private span([a, b]: readonly [number, number]): number { return a + (b - a) * this.rnd() }

  /** 予定を捨てる。次に落ち着いたところから、静かな間を取り直す */
  clear(): void { this.next = this.pair = null }

  /** 物理の1刻み。now は音の時計。calm は、ほかの音も落下もなく落ち着いているか。spots は鳴らすと決めたときだけ調べる */
  step(sec: number, now: number, calm: boolean, has: (name: string) => boolean, spots: () => readonly Spot[]): Grain | null {
    if (!calm) { this.clear(); return null }
    if (this.next === null) { this.since = sec; this.next = sec + this.span(IDLE.first); return null }
    if (this.pair) {
      const { at, key, from, apart, draw } = this.pair, gone = now - from
      // 遅れすぎた二粒目は、離れた別の音に聞こえるので捨てる
      if (gone > apart + IDLE.late) this.pair = null
      else if (sec >= at && gone >= apart - 1e-6) {
        // 鳴る直前に、相手が残っているかを見直す
        const spot = spots().find(s => s.key === key)
        this.pair = null
        return spot ? this.make(spot, has, true, draw) : null
      }
    }
    if (sec < this.next) return null
    // 長く静かなときほど間を空ける
    this.next = sec + this.span(IDLE.gap) * (1 + IDLE.widen * Math.min(1, (sec - this.since) / IDLE.widenBy))
    const spot = this.choose(spots()), two = this.rnd() < IDLE.twice, apart = this.span(IDLE.apart)
    if (!spot) return null
    const g = this.make(spot, has, false, this.draw())
    if (g && two) this.pair = { at: sec + apart, key: spot.key, from: now, apart, draw: this.draw() }
    return g
  }

  private choose(list: readonly Spot[]): Spot | undefined {
    let u = this.rnd() * list.reduce((s, q) => s + q.weight, 0)
    return list.find(q => (u -= q.weight) < 0) ?? list.at(-1)
  }
  /** 一粒ぶんの乱数。二粒目が取りやめになっても、その先の並びは変わらない */
  private draw(): Draw { return { u: this.rnd(), louder: this.span([-IDLE.vary, IDLE.vary]), bend: this.span([-IDLE.bend, IDLE.bend]) } }
  private make(spot: Spot, has: (name: string) => boolean, second: boolean, { u, louder, bend }: Draw): Grain | null {
    // 剥がれる音は、触れ合う面だけで鳴らす。直前の二つは避け、読めた素材が少なくて候補が尽きるときだけ、古い方を許す。
    // 同じ素材は続けないので、一種類しか読めなければ、ほかが読めるまで鳴らさない
    const all = [...IDLE.pop, ...IDLE.ooze, ...(spot.face ? IDLE.lift : [])].filter(([n]) => has(n) && n !== this.last.at(-1))
    const fresh = all.filter(([n]) => !this.last.includes(n)), pool = fresh.length ? fresh : all, take = pool[Math.floor(u * pool.length)]
    if (!take) return null
    this.last.push(take[0]); if (this.last.length > 2) this.last.shift()
    return { name: take[0], trim: take[1], level: IDLE.gain * 10 ** (louder / 20) * (second ? IDLE.second : 1), rate: 1 + bend, spot, second }
  }
}
