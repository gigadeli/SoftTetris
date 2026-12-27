import { readFileSync } from 'node:fs'
import { Stage } from '../src/app/stage'
import { Game } from '../src/game/game'
import { ROTATIONS, type ShapeName } from '../src/game/shapes'
import { WIDE, type V3 } from '../src/game/types'
import type { SoftBody } from '../src/physics/body'
import { buildSurface } from '../src/physics/shape'
import { Skin } from '../src/physics/skin'
import type { Contact } from '../src/physics/world'
import { Melt, type Draft, type Plan, type Pose, type Pour } from '../src/render/melt'
import { Residue } from '../src/render/residue'
import type { JellyRenderer } from '../src/render/renderer'
import { LOOK, QUALITY, RULES, type QualityName } from '../src/tuning'

type Laid = { id: string; layers: string[][]; shape?: undefined }
export type Case = { id: string; layers: string[][]; shape: ShapeName; local: V3[]; originXZ: [number, number]; expected: { landingY: number; clearWaves: number[][]; remaining: V3[] } }
export const cases = (JSON.parse(readFileSync(new URL('../handoff/cases.json', import.meta.url), 'utf8')) as { drops: Case[] }).drops
export const key = (a: readonly V3[]): string => a.map(v => v.join()).sort().join(' ')

/** 溶ける前に描画へ渡る下ごしらえ */
type Foreseen = [plan: Plan, bodies: { body: Pose; cells: V3[]; parent?: V3[] }[]]

const EYE = [0.5, 0.866] as const
/** 画面と同じ部品で、溶ける形を作る */
export const melted = (p: Pour, quality: QualityName = 'high', ready?: Draft): Melt => new Melt(p, LOOK.faceParams[QUALITY[quality].mesh], QUALITY[quality].fineMelt, EYE, { ...QUALITY[quality] }, (body: SoftBody, parent) => {
  const surf = buildSurface(body.cells, LOOK.faceParams[QUALITY[quality].mesh], parent)
  return { surf, skin: new Skin(body, surf, `${quality}/${body.cells.join(';')}/${parent?.join(';')}`) }
}, ready)

/**
 * 固定例を置き、本番と同じ順で進める。描画へ渡る呼び出しだけを記録する。まだ離さない。
 * ピースのない盤面を渡すと、連鎖の途中と同じく、いま着いてそろったところから始める。
 */
export function board(of: string | Case | Laid, wet?: QualityName) {
  const c: Case | Laid = typeof of === 'string' ? cases.find(q => q.id === of)! : of, id = c.id, g = new Game(3), pours: Pour[] = [], plans: Foreseen[] = [], calls: string[] = []
  // wet を渡すと、描画と同じ順で残液も進める
  const residue = new Residue(QUALITY[wet ?? 'high']), melts: Melt[] = []
  const view = new Proxy({}, { get: (_, n: string) => (a: unknown, b: unknown) => {
    calls.push(n)
    if (n === 'pour') { pours.push(a as Pour); if (wet) { melts.push(melted(a as Pour, wet)); residue.pour(melts.at(-1)!) } }
    // 離したときと着いたときの二度頼まれる。塊の形までそろった、後のほうを残す
    if (n === 'foresee') { const same = JSON.stringify((plans.at(-1)?.[0] as Plan | undefined)?.gone) === JSON.stringify((a as Plan).gone); plans.splice(same ? plans.length - 1 : plans.length, 1, [a, b] as Foreseen) }
    if (!wet) return
    if (n === 'loosen') residue.release((a ?? []) as { from: V3[]; drop: number }[])
    if (n === 'ooze') residue.tick(a as Iterable<SoftBody>)
    if (n === 'clear') residue.clear()
  } }) as unknown as JellyRenderer
  const s = new Stage(view), log: { at: number; k: Contact }[] = []
  c.layers.forEach((L, y) => L.forEach((row, z) => { for (let x = 0; x < WIDE; x++) if (row[x] === '#') {
    const cells: V3[] = [[x, y, z]]; if (row[x + 1] === '#') cells.push([++x, y, z])
    const b = g.board.add(cells, y % 6); s.place(b.id, b.cells, b.color)
  } }))
  const goal = !c.shape ? '' : key(c.local.map(v => [v[0] + c.originXZ[0], v[1] + c.expected.landingY, v[2] + c.originXZ[1]]))
  const back = g.drain()
  let last: ReturnType<Game['drain']> = []
  if (c.shape) find: for (const mat of ROTATIONS) for (let x = 0; x < WIDE; x++) for (let z = 0; z < WIDE; z++) {
    g.hold(c.shape, 0, { mat, x, z }); last = g.drain()
    const t = g.target()
    if (t && key(t.cells) === goal) break find
  }
  for (const e of [...back, ...last]) s.handle(e, g)
  if (!c.shape) {
    (g as unknown as { enter(p: string, n: number): void }).enter('impact', RULES.impactWait)
    s.handle({ type: 'land', blob: [...g.board.blobs.values()].at(-1)!, gain: 0, score: 0 }, g)
  }
  const t = {
    c, g, s, residue, melts, pours, plans, calls, log, clears: [] as number[], refalls: [] as number[], far: 0,
    tick(): void {
      g.tick()
      for (const e of g.drain()) { s.handle(e, g); if (e.type === 'clear') t.clears.push(g.tickCount); if (e.type === 'refall') { t.refalls.push(g.tickCount); t.far = Math.max(...e.wave.fragments.map(f => f.drop)) } }
      s.follow(g.piece)
      for (let i = 0; i < 2; i++) for (const k of s.step()) log.push({ at: g.tickCount, k })
    },
    until(f: () => boolean, max = 600): void { while (!f()) { if (!max--) throw new Error(`${id} が終わらない`); t.tick() } },
  }
  return t
}
export type Play = ReturnType<typeof board>
/** 置いて、離すところまで */
export function play(of: string | Case | Laid, wet?: QualityName): Play {
  const t = board(of, wet)
  if (!t.c.shape) return t
  t.until(() => t.g.tickCount > 60); t.g.release(false)
  return t
}
