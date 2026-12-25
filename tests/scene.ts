import { readFileSync } from 'node:fs'
import { Stage } from '../src/app/stage'
import { Game } from '../src/game/game'
import { ROTATIONS, type ShapeName } from '../src/game/shapes'
import type { V3 } from '../src/game/types'
import type { Contact } from '../src/physics/world'
import type { Plan, Pose, Pour } from '../src/render/melt'
import type { JellyRenderer } from '../src/render/renderer'
import { RULES } from '../src/tuning'

type Laid = { id: string; layers: string[][]; shape?: undefined }
export type Case = { id: string; layers: string[][]; shape: ShapeName; local: V3[]; originXZ: [number, number]; expected: { landingY: number; clearWaves: number[][]; remaining: V3[] } }
export const cases = (JSON.parse(readFileSync(new URL('../handoff/cases.json', import.meta.url), 'utf8')) as { drops: Case[] }).drops
export const key = (a: readonly V3[]): string => a.map(v => v.join()).sort().join(' ')

/** 溶ける前に描画へ渡る下ごしらえ */
type Foreseen = [plan: Plan, bodies: { body: Pose; cells: V3[]; parent?: V3[] }[]]

/**
 * 固定例を置き、本番と同じ順で進める。描画へ渡る呼び出しだけを記録する。まだ離さない。
 * ピースのない盤面を渡すと、連鎖の途中と同じく、いま着いてそろったところから始める。
 */
export function board(of: string | Case | Laid) {
  const c: Case | Laid = typeof of === 'string' ? cases.find(q => q.id === of)! : of, id = c.id, g = new Game(3), pours: Pour[] = [], plans: Foreseen[] = [], calls: string[] = []
  const view = new Proxy({}, { get: (_, n: string) => (a: unknown, b: unknown) => { calls.push(n); if (n === 'pour') pours.push(a as Pour); if (n === 'foresee') plans.push([a, b] as Foreseen) } }) as unknown as JellyRenderer
  const s = new Stage(view), log: { at: number; k: Contact }[] = []
  c.layers.forEach((L, y) => L.forEach((row, z) => { for (let x = 0; x < 4; x++) if (row[x] === '#') {
    const cells: V3[] = [[x, y, z]]; if (row[x + 1] === '#') cells.push([++x, y, z])
    const b = g.board.add(cells, y % 6); s.place(b.id, b.cells, b.color)
  } }))
  const goal = !c.shape ? '' : key(c.local.map(v => [v[0] + c.originXZ[0], v[1] + c.expected.landingY, v[2] + c.originXZ[1]]))
  const back = g.drain()
  let last: ReturnType<Game['drain']> = []
  if (c.shape) find: for (const mat of ROTATIONS) for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) {
    g.hold(c.shape, 0, { mat, x, z }); last = g.drain()
    const t = g.target()
    if (t && key(t.cells) === goal) break find
  }
  for (const e of [...back, ...last]) s.handle(e, g)
  if (!c.shape) {
    (g as unknown as { enter(p: string, n: number): void }).enter('impact', RULES.impactWait)
    s.handle({ type: 'land', blob: [...g.board.blobs.values()].at(-1)! }, g)
  }
  const t = {
    c, g, s, pours, plans, calls, log, clears: [] as number[], refalls: [] as number[], far: 0,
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
export function play(of: string | Case | Laid): Play {
  const t = board(of)
  if (!t.c.shape) return t
  t.until(() => t.g.tickCount > 60); t.g.release(false)
  return t
}
