import type { JellyAudio } from '../audio/engine'
import type { Game } from '../game/game'
import { PHYS, SLIME } from '../tuning'
import type { Contact } from '../physics/world'
import type { Stage } from './stage'

/** 1フレーム分の取りこぼしがないよう、先回りより少し先まで見る */
const reach = (lead: number, frameSec: number): number => lead + Math.max(0.02, frameSec * 1.5)

/** 物理の1刻みを進め、起きたことを音にする。聞かせないときも、面の動きの記録は溜めない */
export function sounding(audio: JellyAudio, stage: Stage, on: boolean): Contact[] {
  const c = stage.step(), bonds = stage.bonds.drain()
  // 接触のない刻みも渡す。予約だけして触れなかった声を、時間で引き取るため
  if (on) { if (!audio.classic) audio.plan(stage.world.soon(SLIME.plan), stage.world.time); audio.feed(c); audio.touch(bonds) }
  return c
}

/** 次を考えている間の小さな音。盤面と接触の記録は読むだけで、眠った塊も起こさない */
export function murmuring(audio: JellyAudio, stage: Stage, game: Game, on: boolean): void {
  audio.murmur(on && (game.phase === 'hold' || game.phase === 'supply') && !game.isReleasing && game.board.blobs.size > 0, stage.world.time, () => stage.spots(game))
}

/** 見えている着地の音を、出力の遅れの分だけ先に鳴らし始める */
export function landingsAhead(audio: JellyAudio, stage: Stage, lead: number, frameSec: number): void {
  if (lead <= 0) return
  if (!audio.classic) audio.lead(lead, reach(lead, frameSec))
  else audio.expect(stage.world.soon(reach(lead, frameSec)), lead)
}

/** 次の消去の音も同じだけ先に予約する。half は、次の120 Hzの刻みがルールを進めない側か。毎フレーム呼んでよい */
export function meltAhead(audio: JellyAudio, game: Game, half: number, lead: number, frameSec: number): void {
  const next = lead > 0 ? game.upcoming : null
  if (!next) return
  const inSec = (next.ticks * 2 - (half ? 0 : 1)) / PHYS.hz
  if (inSec <= reach(lead, frameSec)) audio.foresee(game.tickCount + next.ticks, next.layers, audio.now + Math.max(0, inSec - lead))
}
