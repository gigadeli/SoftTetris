import { afterEach, describe, expect, it } from 'vitest'
import { Bot } from '../src/battle/bot'
import { Match, type Side } from '../src/battle/match'
import { platesFit } from '../src/game/board'
import { Game, type Duel, type GameEvent } from '../src/game/game'

import { SIZE, setWide, WIDE, type Wide } from '../src/game/types'
import { BATTLE, RULES } from '../src/tuning'
import { board } from './scene'

const DUEL: Duel = { plate: [2, 2], holdSec: 10, junk: true }
type Rec = { g: Game; log: GameEvent[]; run(until: () => boolean, max?: number): void; drop(): void; of<T extends GameEvent['type']>(t: T): Extract<GameEvent, { type: T }>[] }
function rec(g: Game): Rec {
  const log: GameEvent[] = []
  const t: Rec = {
    g, log,
    run(f, max = 2000) { while (!f()) { if (!max--) throw new Error(`終わらない ${g.phase}`); g.tick(); log.push(...g.drain()) } },
    /** 構えて離し、次に構えるか終わるまで */
    drop() { t.run(() => g.phase === 'hold' && g.tickCount > 5); const n = g.drops; g.release(); t.run(() => g.drops > n && (g.phase === 'hold' || g.phase === 'over')) },
    of: k => log.filter(e => e.type === k) as never,
  }
  return t
}
/** 層を文字で置く。消える手前まで進めた盤面を作るため */
function lay(g: Game, layers: string[]): void { layers.forEach((s, y) => [...s].forEach((c, i) => { if (c === '#') g.board.add([[i % WIDE, y, Math.floor(i / WIDE)]]) })) }
/** 盤面を作り、着地の判定から始める */
function from(layers: string[], duel: Duel | null = DUEL, owed = 0): Rec {
  const g = new Game(3, duel); lay(g, layers); g.receive(owed)
  ;(g as unknown as { enter(p: string, n: number): void }).enter('impact', RULES.impactWait)
  return rec(g)
}
const FULL = '#'.repeat(16), HOLE = `.${'#'.repeat(15)}`

afterEach(() => setWide(4))

describe('じゃまの板', () => {
  it('ひとり用では、受け取っても落ちず、消しても送らない', () => {
    const t = from([FULL], null, 3); t.run(() => t.g.phase === 'hold'); t.drop()
    expect([t.of('attack').length, t.of('junk').length, t.of('clear').length, t.g.left]).toEqual([0, 0, 1, 1])
  })
  it.each([[1, 1], [2, 4], [3, 9]])('%i面を同時に消すと %i 枚送る', (n, plates) => {
    const t = from(Array.from({ length: n }, () => FULL)); t.run(() => t.g.phase === 'hold')
    expect(t.of('attack').map(e => e.plates)).toEqual([plates])
  })
  it('二連鎖目は二倍になる', () => {
    // 二段目が消えると、上の一つが下の穴へ落ちて、もう一段そろう
    const g = new Game(3, DUEL)
    lay(g, [HOLE]); for (let i = 1; i < 16; i++) g.board.add([[i % 4, 1, Math.floor(i / 4)]]); g.board.add([[0, 1, 0], [0, 2, 0]])
    ;(g as unknown as { enter(p: string, n: number): void }).enter('impact', 1)
    const t = rec(g); t.run(() => g.phase === 'hold')
    expect(t.of('clear').map(e => e.chain)).toEqual([1, 2]); expect(t.of('attack').map(e => e.plates)).toEqual([1, 2])
  })
  it('消すと、まず自分に来ている板を打ち消し、余りだけを送る', () => {
    const a = from([FULL, FULL], DUEL, 3); a.run(() => a.g.phase === 'hold')
    expect([a.g.owed, a.of('attack').map(e => e.plates), a.of('junk').length]).toEqual([0, [1], 0])
    const b = from([FULL], DUEL, 3); b.run(() => b.g.phase === 'hold')
    expect([b.g.owed, b.of('attack').length, b.of('junk').length]).toEqual([2, 0, 0])   // 消した手では、残りも落ちない
  })
  it('消えなかった手のあとに落ち、一度に3枚まで。残りは次の手へ回る', () => {
    const t = rec(new Game(5, DUEL)); t.run(() => t.g.phase === 'hold'); t.g.receive(4)
    expect(t.g.phase).toBe('hold'); t.drop()
    expect(t.of('junk').map(e => e.plates.length)).toEqual([3]); expect(t.g.owed).toBe(1); expect(t.of('junked')).toHaveLength(1)
    t.drop(); expect(t.of('junk').map(e => e.plates.length)).toEqual([3, 1]); expect(t.g.owed).toBe(0)
  })
  it.each([[4, [2, 2]], [5, [3, 3]], [6, [3, 4]], [7, [4, 4]]] as const)('%i×の箱では、板は水平のまま、重ならずに着く', (w, plate) => {
    setWide(w as Wide); expect(BATTLE.plate[w]).toEqual(plate)
    for (let seed = 1; seed < 25; seed++) {
      const t = rec(new Game(seed, { ...DUEL, plate })); t.run(() => t.g.phase === 'hold'); t.g.receive(3); t.drop()
      const plates = t.of('junk')[0]!.plates
      expect(plates).toHaveLength(3)
      for (const p of plates) {
        expect(p.cells).toHaveLength(plate[0] * plate[1]); expect(new Set(p.cells.map(c => c[1])).size).toBe(1)
        // 盤面の塊と同じ場所にあり、下のどこかが支えている
        const b = t.g.board.blobs.get(p.id)!, grid = t.g.board.grid(); expect(b.color).toBe(BATTLE.color)
        expect(b.cells.some(([x, y, z]) => y === 0 || grid.has(`${x},${y - 1},${z}`))).toBe(true)
      }
    }
  })
  it('続く板は、落ちている途中で前の板に触れない', () => {
    for (let seed = 1; seed < 25; seed++) {
      const t = rec(new Game(seed, DUEL)); t.run(() => t.g.phase === 'hold'); t.g.receive(3); t.drop()
      const ps = t.of('junk')[0]!.plates, over = (a: typeof ps[0], b: typeof ps[0]): boolean => a.cells.some(c => b.cells.some(d => c[0] + a.at[0] === d[0] + b.at[0] && c[2] + a.at[2] === d[2] + b.at[2]))
      for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) if (over(ps[i]!, ps[j]!)) for (let s = 0; s < 1.2; s += 0.02) {
        const y = (p: typeof ps[0]): number => Math.max(p.at[1], p.from - (RULES.gravity * s * s) / 2)
        expect(y(ps[j]!) - y(ps[i]!)).toBeGreaterThanOrEqual(1)
      }
    }
  })
  it('入らないときは小さくなり、板だけでは負けない', () => {
    // どの2×2にも満杯の列がかかり、1×2だけが入る
    const tall = '.#.#####.#.#####', t = from(Array.from({ length: 6 }, () => tall), DUEL, 1)
    t.run(() => t.of('junk').length > 0); expect(t.of('junk')[0]!.plates[0]!.cells).toHaveLength(1)
    const two = '..#######.######', u = from(Array.from({ length: 6 }, () => two), DUEL, 1); u.run(() => u.of('junk').length > 0); expect(u.of('junk')[0]!.plates[0]!.cells).toHaveLength(2)
    // 空きが一マスなら、一枚だけが入って最上段をそろえる。残りは行き場がなく、消えた面で道が開く
    const last = from(Array.from({ length: 5 }, () => '#.' + '#'.repeat(14)).concat('.' + '#'.repeat(15)), DUEL, 3); last.run(() => last.g.phase === 'hold')
    expect(last.of('junk')[0]!.plates).toHaveLength(1); expect(last.of('clear')).toHaveLength(1); expect(last.g.isStuck).toBe(false)
    // 入らなかった2枚は残り、板が消した1面は、相手へ送らずにそのうちの1枚を打ち消す
    expect([last.g.owed, last.of('attack').length]).toEqual([1, 0])
  })
  it.each([4, 5, 6, 7] as const)('受けた枚数は、いつでも、落ちた分・打ち消した分・残りの合計に等しい (%i)', wide => {
    setWide(wide)
    for (let seed = 1; seed <= 12; seed++) {
      const g = new Game(seed, DUEL), bot = new Bot(g, { think: 0.2, miss: 4 }, seed); let got = 0, put = 0, cut = 0
      for (let i = 0; i < 9000 && g.phase !== 'over'; i++) {
        if (i % 150 === 0 && got < 60) { g.receive(2); got += 2 }
        const was = g.owed; bot.tick(); g.tick()
        for (const e of g.drain()) { if (e.type === 'junk') put += e.plates.length; else if (e.type === 'clear') cut += was - g.owed }
        if (put + cut + g.owed !== got) throw new Error(`${seed}: ${got}枚のうち 落ちた${put} 打ち消し${cut} 残り${g.owed}`)
      }
      expect(put).toBeGreaterThan(0)
    }
  })
  it('板が面をそろえると、一緒に消えて点になり、相手へも送る', () => {
    const t = from(['..##..##########'], DUEL, 1); t.run(() => t.g.phase === 'hold' || t.g.phase === 'over')
    const at = t.of('junk')[0]!.plates[0]!.at
    if (at[0] === 0 && at[2] === 0) expect([t.of('clear').length, t.of('attack').length, t.g.score]).toEqual([1, 1, 100])
    // どこへ落ちるかは種で変わる。穴に落ちる種を探して、必ず一度は確かめる
    let hit = 0
    for (let seed = 1; seed < 40; seed++) {
      const g = new Game(seed, DUEL); lay(g, ['..##..##########']); g.receive(1); (g as unknown as { enter(p: string, n: number): void }).enter('impact', 1)
      const u = rec(g); u.run(() => g.phase === 'hold')
      if (u.of('clear').length) { hit++; expect([g.score, u.of('attack')[0]!.plates, g.board.blobs.size]).toEqual([100, 1, 0]) }
    }
    expect(hit).toBeGreaterThan(0)
  })
  it('二人の並びは、板を受けても、ずれない', () => {
    const a = rec(new Game(9, DUEL)), b = rec(new Game(9, DUEL)); b.g.receive(5)
    for (let i = 0; i < 5; i++) { a.drop(); b.drop() }
    const seen = (t: Rec): string[] => t.of('spawn').slice(0, 5).map(e => `${e.piece.shape}${e.piece.color}`)
    expect(seen(b)).toEqual(seen(a)); expect(a.of('junk')).toHaveLength(0); expect(b.of('junk').length).toBeGreaterThan(0)
  })
  it('水平に置ける所は、立てた置き方を含まない', () => {
    const h = Array.from({ length: SIZE[2] }, () => new Array<number>(SIZE[0]).fill(0))
    expect(platesFit(h, [2, 2])).toHaveLength(9); expect(platesFit(h, [2, 3])).toHaveLength(12); expect(platesFit(h, [1, 1])).toHaveLength(16)
  })
})

describe('持ち時間', () => {
  it('10秒で、いまの位置に落ちる', () => {
    const t = rec(new Game(2, DUEL)); t.run(() => t.g.phase === 'hold'); t.g.move(1, 0)
    const at = t.g.tickCount, cells = JSON.stringify(t.g.target()!.cells)
    t.run(() => t.g.drops === 1); expect(t.g.tickCount - at).toBeGreaterThanOrEqual(600); expect(t.g.tickCount - at).toBeLessThan(640)
    expect(JSON.stringify(t.of('release')[0]!.plan.cells)).toBe(cells)
  })
  it('置けない所にいたら、いちばん近い置ける所へ移って落ちる', () => {
    // 左の二列は天井まで埋まり、右だけが空いている
    const g = new Game(2, DUEL); for (let z = 0; z < 4; z++) for (const x of [0, 1]) for (let y = 0; y < 6; y++) if ((x + y + z) % 6) g.board.add([[x, y, z]]); else g.board.add([[x, y, z]])
    g.hold('bar', 0, { x: 0, z: 2 }); const t = rec(g); expect(g.target()).toBeNull(); expect(g.release()).toBe(false)
    t.run(() => g.drops === 1, 800)
    const c = t.of('release')[0]!.plan.cells; expect(c.every(v => v[0] >= 2)).toBe(true); expect(Math.min(...c.map(v => v[0]))).toBe(2); expect(new Set(c.map(v => v[2]))).toEqual(new Set([2]))
  })
  it('持ち時間なしと、ひとり用では、いつまでも待つ', () => {
    for (const d of [{ ...DUEL, holdSec: 0 }, null]) { const t = rec(new Game(2, d)); t.run(() => t.g.phase === 'hold'); for (let i = 0; i < 3000; i++) t.g.tick(); expect([t.g.phase, t.g.drops, t.g.left]).toEqual(['hold', 0, 1]) }
  })
})

describe('勝ち負け', () => {
  const pair = (junk = true): { m: Match; mine: Rec; theirs: Rec } => { const mine = rec(new Game(4, { ...DUEL, junk })), theirs = rec(new Game(4, { ...DUEL, junk })); return { m: new Match({ mine: mine.g, theirs: theirs.g }, 180, junk), mine, theirs } }
  const stick = (r: Rec): void => { for (let i = 0; i < 16; i++) for (let y = 0; y < 6; y++) if (y !== i % 5) r.g.board.add([[i % 4, y, Math.floor(i / 4)]]); r.run(() => r.g.phase === 'over') }
  it('板は、消した側から相手へだけ届く', () => {
    const { m, mine, theirs } = pair(); m.heard('mine', { type: 'attack', plates: 2 }); m.heard('theirs', { type: 'attack', plates: 1 }); m.heard('mine', { type: 'junked' })
    expect([mine.g.owed, theirs.g.owed, m.sent]).toEqual([1, 2, { mine: 2, theirs: 1 }])
  })
  it('じゃまありでは、置けなくなった側が、点が高くても負ける', () => {
    const { m, mine } = pair(); mine.g.score = 900; stick(mine); expect(m.judge()).toMatchObject({ win: 'theirs', out: 'mine' }); expect(m.judge()).toBeNull()
  })
  it('スコアでは、残った側が点で上回るまで続く', () => {
    const { m, mine, theirs } = pair(false); mine.g.score = 50; stick(mine); expect(m.judge()).toBeNull()
    theirs.g.score = 50; expect(m.judge()).toBeNull(); theirs.g.score = 60; expect(m.judge()).toMatchObject({ win: 'theirs' })
  })
  it('時間切れでは、離した手を最後まで数え、点の高い側が勝つ。同点は引き分け', () => {
    for (const release of [true, false]) {
      const { m, mine, theirs } = pair(); for (const r of [mine, theirs]) r.run(() => r.g.phase === 'hold')
      if (release) mine.g.release()
      m.pass(179); expect(m.left).toBe(1); m.pass(5); expect(m.left).toBe(0)
      expect(theirs.g.phase).toBe('over'); expect(theirs.g.release()).toBe(false)
      if (release) { expect(m.judge()).toBeNull(); mine.run(() => mine.g.phase === 'over'); expect(mine.g.score).toBe(10); expect(mine.of('spawn')).toHaveLength(1) }
      expect(m.judge()).toMatchObject({ win: release ? 'mine' : null, out: null }); expect(mine.g.isStuck).toBe(false)
    }
  })
  it.each([4, 5, 6, 7] as Wide[])('自動どうしの試合は終わり、板の数が合う (%i)', w => {
    for (const seed of [1, 2, 3]) {
      setWide(w)
      const duel = { ...DUEL, plate: BATTLE.plate[w]! }, g: Record<Side, Game> = { mine: new Game(seed, duel), theirs: new Game(seed, duel) }, m = new Match(g, 120, true), fell = { mine: 0, theirs: 0 }
      const bots = { mine: new Bot(g.mine, { think: 1, miss: 14 }, seed), theirs: new Bot(g.theirs, { think: 1, miss: 14 }, seed + 9) }
      for (let t = 0; !m.result; t++) {
        if (t > 60 * 140) throw new Error('終わらない')
        for (const k of ['mine', 'theirs'] as const) { bots[k].tick(); g[k].tick(); for (const e of g[k].drain()) { m.heard(k, e); if (e.type === 'junk') fell[k] += e.plates.length } }
        m.pass(1 / 60); m.judge()
      }
      expect(fell.mine).toBeLessThanOrEqual(m.sent.theirs); expect(fell.theirs).toBeLessThanOrEqual(m.sent.mine)
      for (const k of ['mine', 'theirs'] as const) for (const [x, y, z] of g[k].board.cells()) expect(x < w && y < 6 && z < w && Math.min(x, y, z) >= 0).toBe(true)
    }
  }, 30000)
})

describe('板の動き', () => {
  it('盤面で着くときに柔体も着き、決まった場所に収まる', () => {
    const t = board({ id: '板', layers: [['##..', '##..', '....', '....']] }), g = t.g, seen: GameEvent[] = [], { handle } = t.s
    ;(g as unknown as { duel: Duel }).duel = DUEL; g.receive(2)
    t.s.handle = function (e, x) { seen.push(e); handle.call(this, e, x) }
    t.until(() => seen.some(e => e.type === 'junk')); const j = seen.find(e => e.type === 'junk')!; if (j.type !== 'junk') throw new Error()
    expect(j.plates.map(p => t.s.world.bodies.get(p.id)!.mode)).toEqual(['fall', 'fall'])
    t.until(() => seen.some(e => e.type === 'junked')); for (let i = 0; i < 90; i++) t.tick()
    for (const p of j.plates) {
      const b = t.s.world.bodies.get(p.id)!
      expect(b.mode).toBe('rest'); expect(b.restCells().map(c => c.join()).sort()).toEqual(p.cells.map(c => c.map((v, i) => v + p.at[i]!).join()).sort())
      for (let i = 0; i < 3; i++) expect(Math.abs(b.pos[i]! - b.aimPos[i]!)).toBeLessThan(0.2)
    }
    expect(t.log.some(({ k }) => j.plates.some(p => k.pair.includes(p.id)) && k.phase === 'begin')).toBe(true)
  })
})
