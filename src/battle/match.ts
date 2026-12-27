import type { Game, GameEvent } from '../game/game'

export type Side = 'mine' | 'theirs'
export type Result = { win: Side | null; scores: Record<Side, number>; out: Side | null }

/**
 * 一試合の勝ち負け。盤面はそれぞれの Game が進め、ここは板の受け渡し・残り時間・決着だけを受け持つ。
 * 時間は実際の時刻で数える。描画が遅い端末でも、試合は長くならない
 */
export class Match {
  left: number
  result: Result | null = null
  /** 送った枚数。打ち消された分は含まない */
  readonly sent: Record<Side, number> = { mine: 0, theirs: 0 }
  constructor(readonly games: Record<Side, Game>, readonly sec: number, readonly junk: boolean) { this.left = sec }

  pass(sec: number): void {
    if (this.result) return
    this.left = Math.max(0, this.left - sec)
    if (this.left > 0) return
    this.games.mine.close(); this.games.theirs.close()
  }

  /** side の盤面で起きたことを伝える。渡したあとに judge を呼ぶ */
  heard(side: Side, e: GameEvent): void {
    if (e.type !== 'attack') return
    this.sent[side] += e.plates
    this.games[side === 'mine' ? 'theirs' : 'mine'].receive(e.plates)
  }

  judge(): Result | null {
    if (this.result) return null
    const { mine, theirs } = this.games, scores = { mine: mine.score, theirs: theirs.score }
    const lost = (g: Game): boolean => g.phase === 'over' && g.isStuck
    const higher: Side | null = scores.mine === scores.theirs ? null : scores.mine > scores.theirs ? 'mine' : 'theirs'
    const set = (win: Side | null, out: Side | null): Result => { this.result = { win, scores, out }; mine.close(); theirs.close(); return this.result }
    if (mine.phase === 'over' && theirs.phase === 'over') return set(this.junk && lost(mine) !== lost(theirs) ? (lost(mine) ? 'theirs' : 'mine') : higher, null)
    const out: Side | null = lost(mine) ? 'mine' : lost(theirs) ? 'theirs' : null
    if (!out) return null
    const rest: Side = out === 'mine' ? 'theirs' : 'mine'
    // スコアだけの勝負では、残った側が上回るまで続ける
    return this.junk || scores[rest] > scores[out] ? set(rest, out) : null
  }
}
