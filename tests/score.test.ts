import { describe, expect, it } from 'vitest'
import { parse } from '../src/app/store'
import { Game, waveScore, type GameEvent } from '../src/game/game'
import { ROTATIONS, SHAPES, applyMat } from '../src/game/shapes'

const OPEN = ['####', '####', '####', '###.'], HOLE = ['.###', '####', '####', '####'], DOT = ['#...', '....', '....', '....']
/** 下から順に積んだ層へ、縦に立てた2マスの棒を (3,3) へ落とす。表の5例 */
const EX: Record<string, { layers: string[][]; want: number[]; total: number }> = {
  消去なし: { layers: [], want: [10], total: 10 },
  '1面': { layers: [OPEN], want: [10, 100], total: 110 },
  同時2面: { layers: [OPEN, OPEN], want: [10, 400], total: 410 },
  // (0,0) の上に浮いた一つが、下の層が消えたあとに落ちて、床の穴を埋める
  '1面→1面': { layers: [HOLE, OPEN, DOT], want: [10, 100, 200], total: 310 },
  '同時2面→1面': { layers: [HOLE, OPEN, OPEN, DOT], want: [10, 400, 200], total: 610 },
}
function drop(layers: string[][], how: (g: Game) => void, fps = 60) {
  const g = new Game(3), log: GameEvent[] = []
  layers.forEach((L, y) => L.forEach((row, z) => { for (let x = 0; x < 4; x++) if (row[x] === '#') g.board.add([[x, y, z]], (x + z) % 6) }))
  const mat = ROTATIONS.find(m => { const c = SHAPES.bar.map(v => applyMat(m, v)); return c[1]![1] === 1 })!
  g.hold('bar', 0, { mat, x: 3, z: 3 }); g.drain()
  let acc = 0, asked = false
  for (let f = 0; f < fps * 20 && !(g.phase === 'supply' && log.length > 1); f++) {
    acc += 60 / fps
    while (acc >= 1 - 1e-9) { acc -= 1; if (!asked && g.tickCount >= 40) { asked = true; how(g) } g.tick(); log.push(...g.drain()) }
  }
  return { g, log, gains: log.flatMap(e => (e.type === 'land' || e.type === 'clear' ? [e.gain] : [])) }
}
const WAYS: [string, (g: Game) => void][] = [
  ['落とす', g => { g.release(false) }], ['そっと', g => { g.release(true) }],
  ['連打', g => { for (let i = 0; i < 5; i++) g.release(false) }],
  ['自動', g => { g.autoDropSec = 0.7 }],
]

describe('得点', () => {
  for (const [name, how] of WAYS) for (const fps of [30, 60]) for (const [id, { layers, want, total }] of Object.entries(EX)) it(`${name} ${fps} fps ${id}: ${total}点`, () => {
    const r = drop(layers, how, fps)
    expect(r.gains).toEqual(want); expect(r.g.score).toBe(total); expect(r.g.drops).toBe(1)
    let sum = 0
    for (const e of r.log) if (e.type === 'land' || e.type === 'clear') { sum += e.gain; expect(e.score).toBe(sum) }
    // 消した面数は、点とは別に今まで通り数える
    const clears = r.log.filter(e => e.type === 'clear')
    expect(clears.at(-1)?.total ?? 0).toBe(r.g.cleared); expect(r.g.cleared).toBe(clears.reduce((n, e) => n + e.wave.layers.length, 0)); expect(r.g.bestChain).toBe(clears.length)
  })
  it('次の手の波は1から数え、眺めて待っても点は変わらない', () => {
    const r = drop(EX['1面→1面']!.layers, g => { g.release() }), { g } = r
    OPEN.forEach((row, z) => { for (let x = 0; x < 4; x++) if (row[x] === '#') g.board.add([[x, 0, z]], 1) })
    const mat = ROTATIONS.find(m => applyMat(m, SHAPES.bar[1]!)[1] === 1)!
    g.hold('bar', 0, { mat, x: 3, z: 3 })
    for (let i = 0; i < 60 * 40; i++) g.tick()
    expect(g.score).toBe(310)
    g.release(); while ((g.phase as string) !== 'supply') g.tick()
    expect(g.score).toBe(310 + 110); expect(g.bestChain).toBe(2)
  })
  it('同じ波で3面なら900点、その次の波の3面なら1800点', () => { expect([waveScore(3, 1), waveScore(3, 2)]).toEqual([900, 1800]) })
})

describe('保存', () => {
  it('以前の保存は、記録と設定を保ったまま0点と壁100から始まる', () => {
    const s = parse('{"volume":0.3,"muted":true,"quality":"low","auto":7,"bestCleared":12,"bestChain":3,"hinted":true}')
    expect(s).toEqual({ volume: 0.3, muted: true, quality: 'low', auto: 7, bestScore: 0, bestCleared: 12, bestChain: 3, wallOpacity: 100, hinted: true, guided: false })
  })
  it.each([['0', 0], ['0.4', 0], ['37', 37], ['100', 100], ['250', 100], ['-5', 0], ['null', 100], ['"50"', 100], ['{}', 100]])('壁の濃さ %s は %i になる', (v, want) => {
    expect(parse(`{"wallOpacity":${v}}`).wallOpacity).toBe(want)
  })
  it.each([['1230', 1230], ['-4', 0], ['null', 0], ['"9"', 0], ['12.7', 12]])('自己ベスト %s は %i になる', (v, want) => { expect(parse(`{"bestScore":${v}}`).bestScore).toBe(want) })
  it('壊れた保存や別の形でも、初期値で始まる', () => { for (const t of [null, '', '{', '[1]', '3', 'null']) expect(parse(t)).toMatchObject({ bestScore: 0, wallOpacity: 100, volume: 0.8 }) })
})
