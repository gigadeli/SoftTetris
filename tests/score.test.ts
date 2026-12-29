import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { ahead, KEY, load, marks, parse, save, type Saved } from '../src/app/store'
import { Game, waveScore, type GameEvent } from '../src/game/game'
import { ROTATIONS, SHAPES, applyMat } from '../src/game/shapes'
import { WIDES } from '../src/game/types'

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
    expect(s).toEqual({ volume: 0.3, bgmVolume: 0.25, muted: true, quality: 'low', auto: 7, bestScore: 0, bestCleared: 12, bestChain: 3, bestScore5: 0, bestCleared5: 0, bestChain5: 0, bestScore6: 0, bestCleared6: 0, bestChain6: 0, bestScore7: 0, bestCleared7: 0, bestChain7: 0, wide: 4, wallOpacity: 100, hinted: true, guided: false })
  })
  it.each([['0', 0], ['0.4', 0], ['37', 37], ['100', 100], ['250', 100], ['-5', 0], ['null', 100], ['"50"', 100], ['{}', 100]])('壁の濃さ %s は %i になる', (v, want) => {
    expect(parse(`{"wallOpacity":${v}}`).wallOpacity).toBe(want)
  })
  it.each([['1230', 1230], ['-4', 0], ['null', 0], ['"9"', 0], ['12.7', 12]])('自己ベスト %s は %i になる', (v, want) => { expect(parse(`{"bestScore":${v}}`).bestScore).toBe(want) })
  it('壊れた項目だけを初期値へ戻し、ほかの設定と記録は保つ', () => {
    const good = { volume: 0.3, bgmVolume: 0, muted: true, quality: 'low', auto: 7, bestScore: 1230, bestCleared: 12, bestChain: 3, bestScore5: 640, bestCleared5: 5, bestChain5: 2, bestScore6: 720, bestCleared6: 6, bestChain6: 1, bestScore7: 810, bestCleared7: 7, bestChain7: 4, wide: 7, wallOpacity: 0, hinted: true, guided: true }, base = parse(null)
    for (const [k, bad] of [['quality', ['broken', 'toString', '', null, 3, {}]], ['volume', ['0.5', null, {}]], ['bgmVolume', ['0.5', null, {}]], ['muted', ['no', null, 1]], ['auto', ['7', null, 5, -1]], ['bestScore', ['x', null]], ['bestCleared', ['x', null]], ['bestChain', ['x', []]], ['bestScore5', ['x', null]], ['bestScore7', ['x', null]], ['wide', ['5', 3, 8, null]], ['wallOpacity', ['x', null]], ['hinted', [1]], ['guided', ['yes']]] as [keyof Saved, unknown[]][])
      for (const v of bad) expect(parse(JSON.stringify({ ...good, [k]: v })), `${k} ${JSON.stringify(v)}`).toEqual({ ...good, [k]: base[k] })
    expect(parse('{"volume":9}').volume).toBe(1); expect(parse('{"volume":-1}').volume).toBe(0)
  })
  it('設定の選択肢は、どれも読み戻せる', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8'), of = (id: string) => [...html.match(new RegExp(`id="${id}">(.*?)</select>`))![1]!.matchAll(/value="(\w+)"/g)].map(m => m[1]!)
    expect(of('quality').length).toBe(4); expect(of('auto').length).toBe(3)
    for (const v of of('quality')) expect(parse(JSON.stringify({ quality: v })).quality).toBe(v)
    for (const v of of('auto')) expect(parse(JSON.stringify({ auto: +v })).auto).toBe(+v)
  })
  describe('二つのタブ', () => {
    let text: string | null = null
    beforeEach(() => { text = null; vi.stubGlobal('localStorage', { getItem: () => text, setItem: (k: string, v: string) => { expect(k).toBe(KEY); text = v } }) })
    afterEach(() => { vi.unstubAllGlobals() })
    it('一方が設定を替えても、もう一方の記録と設定を消さない', () => {
      const a = load(), b = load()
      save(a, { bestScore: 1230 }); save(a, { bestCleared: 9, bestChain: 4 }); save(a, { guided: true }); save(a, { wallOpacity: 0 })
      save(b, { muted: true }); save(b, { bestScore: 40 }); save(b, { bestCleared: 1, bestChain: 1 })
      expect(load()).toMatchObject({ bestScore: 1230, bestCleared: 9, bestChain: 4, guided: true, wallOpacity: 0, muted: true })
      expect(b).toMatchObject({ bestScore: 1230, bestCleared: 9, bestChain: 4 })
    })
    it('広さごとの記録は混ざらず、別のタブの高いほうも残る', () => {
      const a = load(), b = load()
      save(a, marks(4, { bestScore: 500, bestCleared: 6 })); save(b, marks(5, { bestScore: 90, bestChain: 3 })); save(a, marks(5, { bestScore: 40 })); save(b, { wide: 5 })
      save(a, marks(7, { bestScore: 70 })); save(b, marks(6, { bestScore: 60 }))
      expect(load()).toMatchObject({ bestScore: 500, bestCleared: 6, bestChain: 0, bestScore5: 90, bestCleared5: 0, bestChain5: 3, bestScore6: 60, bestScore7: 70, wide: 5 })
      expect(a.wide).toBe(4)
      expect([ahead(a, b), ahead(b, parse(null)), ahead(parse(null), b)]).toEqual([false, true, false])
    })
    it('選べる広さは、どれも読み戻せる', () => {
      const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8'), of = [...html.matchAll(/name="wide" value="(\d)"/g)].map(m => +m[1]!)
      expect(of).toEqual([...WIDES]); for (const wide of of) expect(parse(JSON.stringify({ wide })).wide).toBe(wide)
    })
    it('同じ設定は、あとから替えたほうが残る', () => { const a = load(), b = load(); save(a, { volume: 0.2 }); save(b, { volume: 0.6 }); save(a, { muted: true }); expect(load()).toMatchObject({ volume: 0.6, muted: true }) })
    it('保存できない端末でも、その場の設定と記録は保つ', () => {
      vi.stubGlobal('localStorage', { getItem: () => { throw new Error() }, setItem: () => { throw new Error() } })
      const s = load(); save(s, { bestScore: 50, muted: true }); save(s, { bestScore: 20 }); expect(s).toMatchObject({ bestScore: 50, muted: true })
    })
  })
  it('壊れた保存や別の形でも、初期値で始まる', () => { for (const t of [null, '', '{', '[1]', '3', 'null']) expect(parse(t)).toMatchObject({ bestScore: 0, wallOpacity: 100, volume: 0.8 }) })
})
