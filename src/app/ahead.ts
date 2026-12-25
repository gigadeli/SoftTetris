import type { JellyAudio } from '../audio/engine'
import type { Game } from '../game/game'
import { PHYS } from '../tuning'
import type { Stage } from './stage'

/** 1フレーム分の取りこぼしがないよう、先回りより少し先まで見る */
const reach = (lead: number, frameSec: number): number => lead + Math.max(0.02, frameSec * 1.5)

/** 見えている着地の音を、出力の遅れの分だけ先に予約する */
export function landingsAhead(audio: JellyAudio, stage: Stage, lead: number, frameSec: number): void {
  if (lead > 0) audio.expect(stage.world.soon(reach(lead, frameSec)), lead)
}

/** 次の消去の音も同じだけ先に予約する。half は、次の120 Hzの刻みがルールを進めない側か。毎フレーム呼んでよい */
export function meltAhead(audio: JellyAudio, game: Game, half: number, lead: number, frameSec: number): void {
  const next = lead > 0 ? game.upcoming : null
  if (!next) return
  const inSec = (next.ticks * 2 - (half ? 0 : 1)) / PHYS.hz
  if (inSec <= reach(lead, frameSec)) audio.foresee(game.tickCount + next.ticks, next.layers, audio.now + Math.max(0, inSec - lead))
}
