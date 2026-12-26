import { describe, expect, it } from 'vitest'
import { murmuring } from '../src/app/ahead'
import { Idle } from '../src/audio/idle'
import { IDLE } from '../src/tuning'
import { fakes, rig, type Rig } from './sound'

fakes()

describe('置いていない間の小さな音', () => {
  const inner = (m: Rig) => m.a as unknown as { idling: unknown[]; idle: { next: number | null; pair: { at: number } | null }; voices: Map<number, unknown>; seed: number; fineSeed: number; extraSeed: number }
  const small = (m: Rig) => m.ctx.sources.filter(s => /\/(pop|lift|ooze)-\d/.test(s.url))
  /** 本番と同じく、物理の1刻みごとに小さな音の時計も進める */
  async function calm(id: string, o: Parameters<typeof rig>[1] & { on?: () => boolean } = {}) {
    const m = await rig(id, o), on = o.on ?? (() => true), step = m.step.bind(m)
    m.step = () => { step(); if (!m.paused) murmuring(m.a, m.t.s, m.t.g, on()) }
    return m
  }
  const wait = (m: Rig, sec: number) => { for (let i = 0; i < sec * 120; i++) m.step() }
  const thinking = (m: Rig) => () => m.t.g.phase === 'hold' && m.t.g.tickCount > 100
  /** 音の並びは決まっているので、二粒続く回まで進められる */
  const double = async (o = {}) => { const m = await calm('bridge', o); m.until(thinking(m)); m.until(() => inner(m).idle.pair !== null, 120 * 400); return m }

  it('落ち着いて3〜7秒後に始まり、間を空け、同じ素材を続けず、眠った塊も起こさない', async () => {
    const m = await calm('bridge')
    m.until(thinking(m)); m.until(() => inner(m).idle.next !== null)
    const from = m.t.s.world.time
    let most = 0, woke = 0
    const laid = [...m.t.g.board.blobs.keys()].map(id => m.t.s.world.bodies.get(id)!)
    for (let i = 0; i < 120 * 600; i++) { m.step(); most = Math.max(most, inner(m).idling.length); if (i > 1200 && !laid.every(b => b.asleep)) woke++ }
    const all = small(m), at = all.map(s => s.from), firsts = at.filter((t, i) => i === 0 || t - at[i - 1]! > 1)
    const stats = m.a.idles
    expect(stats[0]!.sec - from).toBeGreaterThanOrEqual(3); expect(stats[0]!.sec - from).toBeLessThanOrEqual(7.01)
    for (let i = 1; i < firsts.length; i++) { expect(firsts[i]! - firsts[i - 1]!).toBeGreaterThan(4.9); expect(firsts[i]! - firsts[i - 1]!).toBeLessThan(14 * (1 + IDLE.widen) + 0.05) }
    // 二粒目はまれで、80〜200 ms 後
    const pairs = at.flatMap((t, i) => (i && t - at[i - 1]! < 1 ? [t - at[i - 1]!] : []))
    expect(pairs.length).toBeGreaterThan(0); expect(pairs.length).toBeLessThan(firsts.length * 0.4)
    for (const d of pairs) { expect(d).toBeGreaterThan(0.079); expect(d).toBeLessThan(0.21) }
    for (let i = 1; i < all.length; i++) expect(all[i]!.url).not.toBe(all[i - 1]!.url)
    expect(new Set(all.map(s => s.url)).size).toBeGreaterThan(8)
    expect(most).toBeLessThanOrEqual(2); expect(woke).toBe(0)
    // 鳴り終えた音源は残らない
    m.until(() => !inner(m).idling.length, 300)
  }, 30000)

  it('塊の数が増えても、鳴る回数は増えない', async () => {
    const full = { id: '満杯に近い', layers: Array.from({ length: 5 }, (_, y) => Array.from({ length: 4 }, (_, z) => (z === y % 4 ? '..##' : '####'))) }
    const count = async (of: string | typeof full) => { const m = await calm(of as string); m.until(() => m.t.g.phase === 'hold', 4000); wait(m, 240); return small(m).length }
    const [few, many] = [await count('bridge'), await count(full)]
    expect(few).toBeGreaterThan(10); expect(Math.abs(many - few)).toBeLessThan(few * 0.4)
  }, 30000)

  it('足しても、着地・消去・細部の音と、乱数と、盤面は変わらない', async () => {
    const run = async (hushed: boolean) => {
      const m = await calm('cascade'); m.a.hushed = hushed
      for (let i = 0; i < 4; i++) { m.until(() => m.t.g.phase === 'hold' && !m.t.g.isReleasing); wait(m, 12); m.t.g.release(false); m.step(); m.until(() => m.t.g.phase !== 'hold') }
      m.until(() => m.t.g.phase === 'hold')
      const q = inner(m)
      return { small: small(m).length, rest: { stats: m.a.stats, melts: m.a.melts, fines: m.a.fines, seeds: [q.seed, q.fineSeed, q.extraSeed], cells: m.t.g.board.cells(), score: m.t.g.score, ticks: m.t.g.tickCount, sources: m.ctx.sources.filter(s => !/\/(pop|lift|ooze)-\d/.test(s.url)).map(s => [s.url, s.from, s.rate.value]) } }
    }
    const [off, on] = [await run(true), await run(false)]
    expect(off.small).toBe(0); expect(on.small).toBeGreaterThan(3)
    expect(on.rest).toEqual(off.rest)
  }, 30000)

  it('30 fps でも 60 fps でも、同じ粒が同じ刻みで鳴る', async () => {
    const run = async (look: number) => { const m = await calm('bridge', { look, every: look }); m.until(thinking(m)); wait(m, 60); return m.a.idles.map(s => [s.name, s.sec.toFixed(4), s.spot]) }
    const a = await run(2)
    expect(a.length).toBeGreaterThan(3); expect(await run(4)).toEqual(a)
  }, 30000)

  it('音量0、消音、以前の音、切った設定では、音源を一つも作らない', async () => {
    const was = IDLE.gain
    for (const set of [() => { IDLE.gain = 0 }, (m: Rig) => m.a.setMuted(true), (m: Rig) => m.a.setVolume(0), (m: Rig) => { m.a.classic = true }, (m: Rig) => { m.a.hushed = true }]) {
      const m = await calm('bridge'); set(m); m.until(thinking(m)); wait(m, 30)
      expect(small(m)).toEqual([]); IDLE.gain = was
    }
  }, 30000)

  it('空の箱、始める前や終わったあと、構えた塊だけのときは鳴らない', async () => {
    const m = await calm('bridge'); m.until(thinking(m))
    const { g } = m.t, blobs = new Map(g.board.blobs)
    g.board.blobs.clear(); wait(m, 30); expect(small(m)).toEqual([])
    for (const [k, v] of blobs) g.board.blobs.set(k, v)
    g.phase = 'over'; wait(m, 30); expect(small(m)).toEqual([])
    const off = await calm('bridge', { on: () => false }); off.until(thinking(off)); wait(off, 30); expect(small(off)).toEqual([])
  }, 30000)

  it('構えた塊を動かし続けても、静かな間は数え直さない', async () => {
    const m = await calm('bridge'); m.until(thinking(m)); m.until(() => inner(m).idle.next !== null)
    const next = inner(m).idle.next
    for (let i = 0; i < 300; i++) { if (i % 30 === 0) m.t.g.move(i % 60 ? 1 : -1, 0); m.step() }
    expect(inner(m).idle.next).toBe(next)
  })

  for (const act of ['落とす', '止める', 'やり直す', '時計が止まる'] as const) it(`二粒目の直前に${act}と、鳴っている分は短く引き、二粒目は鳴らない`, async () => {
    const m = await double(), n = small(m).length, last = small(m).at(-1)!
    if (act === '落とす') { m.t.g.release(false); m.step(); m.step() }
    else if (act === '止める') m.pause(300)
    else if (act === 'やり直す') m.a.reset()
    else { m.ctx.state = 'interrupted'; m.ctx.held = true; for (let i = 0; i < 40; i++) m.step() }
    expect(inner(m).idle.pair).toBeNull()
    expect(Math.min(last.stop, last.from + last.end)).toBeLessThanOrEqual(m.ctx.currentTime + 0.1)
    if (act === '止める') m.resume()
    if (act === '時計が止まる') { expect(m.ctx.alive()).toEqual([]); m.ctx.held = false; m.ctx.state = 'running' }
    const from = m.ctx.currentTime
    for (let i = 0; i < 120 * 2.9; i++) m.step()
    expect(small(m).length, '間を取り直さずに鳴った').toBe(n)
    if (act !== '落とす') { m.until(() => small(m).length > n, 120 * 8); expect(small(m).at(-1)!.from - from).toBeGreaterThan(2.9) }
  }, 30000)

  it('落とすとすぐ譲り、着地と小さな音は重ならない', async () => {
    const m = await calm('bridge'); m.until(thinking(m)); m.until(() => small(m).length > 0, 120 * 10)
    m.t.g.release(false); m.until(() => m.t.g.phase === 'impact')
    const hit = m.a.stats.at(-1)!.ctxSec
    for (const s of small(m)) expect(Math.min(s.stop, s.from + s.end)).toBeLessThan(hit)
  })

  it('刻みが何個まとめて進んでも、二粒は同時に鳴らず、遅れすぎた分は鳴らさず、一粒目の時刻も変わらない', () => {
    const spot = { key: '1', pair: [1], point: [0, 0, 0] as const, weight: 1, face: true }
    /** 遊びの時刻は1刻みずつ、音の時計は every 刻みごとにまとめて進める */
    const run = (every: number, shift: number) => {
      const q = new Idle(), firsts: number[] = [], gap: number[] = []
      let from = 0
      for (let n = 0; n < 120 * 1800; n++) {
        const now = (Math.floor((n + shift) / every) * every) / 120, g = q.step(n / 120, now, true, () => true, () => [spot])
        if (g?.second) gap.push(now - from); else if (g) { from = now; firsts.push(n) }
      }
      return { firsts, gap }
    }
    const plain = run(1, 0)
    expect(plain.gap.length).toBeGreaterThan(10)
    for (const every of [2, 4, 6, 8, 12, 16]) for (const shift of [0, 1, every >> 1, every - 1]) {
      const r = run(every, shift)
      expect(r.firsts).toEqual(plain.firsts)
      for (const d of r.gap) { expect(d, `${every}刻みずつ`).toBeGreaterThan(IDLE.apart[0] - 1e-6); expect(d).toBeLessThan(IDLE.apart[1] + IDLE.late + 1e-6) }
      // 20 fps までなら、一つも見送らない
      if (every <= 6) expect(r.gap.length).toBe(plain.gap.length)
    }
  })

  it('本番の経路でも、16刻みずつの描画で二粒が重ならない', async () => {
    // 毎回、1回の描画に収まる短い間で二粒を続ける
    const { twice, apart } = IDLE; Object.assign(IDLE, { twice: 1, apart: [0.08, 0.09] })
    const m = await calm('bridge', { every: 16, shift: 5 }); m.until(thinking(m)); wait(m, 150); Object.assign(IDLE, { twice, apart })
    const at = small(m).map(s => s.from)
    expect(m.a.idles.filter(s => s.second).length).toBeGreaterThan(2)
    for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThan(0.079)
  }, 30000)

  it('一粒目の直後に16刻みがまとめて来ても、二粒目は音の時計で間を空けてから鳴る', async () => {
    const m = await double(), n = small(m).length, first = small(m).at(-1)!, pass = m.ctx.pass
    m.ctx.pass = () => {}
    for (let i = 0; i < 16; i++) m.step()
    m.ctx.pass = pass
    expect(small(m).length).toBe(n)
    m.until(() => small(m).length > n || inner(m).idle.pair === null, 60)
    expect(small(m).length).toBe(n + 1); expect(small(m).at(-1)!.from - first.from).toBeGreaterThan(0.079)
  })

  for (const act of ['落とす', '止める'] as const) it(`まとめて進んだ刻みの後で${act}と、待たせていた二粒目は鳴らない`, async () => {
    const m = await double(), n = small(m).length, pass = m.ctx.pass
    m.ctx.pass = () => {}
    for (let i = 0; i < 16; i++) m.step()
    m.ctx.pass = pass
    if (act === '落とす') m.t.g.release(false); else { m.pause(300); m.resume() }
    for (let i = 0; i < 120 * 2.9; i++) m.step()
    expect(small(m).length).toBe(n); expect(m.a.idles.at(-1)!.cut).toBeDefined()
  })

  it('音だけが先へ進んで遅れすぎた二粒目は、捨てる', async () => {
    const m = await double(), n = small(m).length
    m.ctx.pass(0.4); for (let i = 0; i < 60; i++) m.step()
    expect(small(m).length).toBe(n); expect(inner(m).idle.pair).toBeNull()
  })

  it('同じ瞬間に始まった二つでも、引いた記録はそれぞれに残る', async () => {
    const m = await calm('bridge'); m.until(thinking(m)); m.until(() => small(m).length > 0, 120 * 10)
    const q = m.a as unknown as { idling: { from: number; end: number; fading?: boolean; stat: { cut?: number } }[] }, l = q.idling[0]!
    const twin = { ...l, stat: { cut: undefined } }; q.idling.push(twin)
    m.a.dropIdle()
    expect(l.stat.cut).toBeDefined(); expect(twin.stat.cut).toBeDefined()
  })

  it('読めた素材が少なくても鳴り続け、読めるようになれば元へ戻る', () => {
    const spot = { key: '1', pair: [1], point: [0, 0, 0] as const, weight: 1, face: false }, names = [...IDLE.pop, ...IDLE.ooze].map(([n]) => n)
    const run = (q: Idle, have: readonly string[], from: number, sec = 180) => { const out: string[] = []; for (let t = from; t < from + sec; t += 1 / 120) { const g = q.step(t, t, true, n => have.includes(n), () => [spot]); if (g) out.push(g.name) } return out }
    expect(run(new Idle(), [], 0)).toEqual([])
    // 同じ素材は続けないので、一種類だけなら一度で止まる
    expect(run(new Idle(), names.slice(0, 1), 0).length).toBe(1)
    const usual = run(new Idle(), names, 0).length
    for (const n of [2, 3]) {
      const heard = run(new Idle(), names.slice(0, n), 0)
      expect(Math.abs(heard.length - usual), `${n}種`).toBeLessThanOrEqual(3); expect(new Set(heard).size).toBe(n)
      for (let i = 1; i < heard.length; i++) expect(heard[i]).not.toBe(heard[i - 1])
    }
    const q = new Idle(); run(q, names.slice(0, 1), 0)
    const back = run(q, names, 180); expect(back.length).toBeGreaterThan(8)
    for (let i = 2; i < back.length; i++) expect([back[i - 1], back[i - 2]]).not.toContain(back[i])
  })

  it('検証用に切ると、その場で引いて予定も捨て、入れ直しても古い二粒目は出ない', async () => {
    const m = await double(), n = small(m).length, last = small(m).at(-1)!
    // 刻みを進めずに切り替える
    m.a.hushed = true
    expect(inner(m).idle.pair).toBeNull(); expect(inner(m).idle.next).toBeNull(); expect(last.stop).toBeLessThan(m.ctx.currentTime + 0.1)
    m.a.hushed = false
    for (let i = 0; i < 120 * 2.9; i++) m.step()
    expect(small(m).length).toBe(n)
  })

  it('二粒目の前に相手がいなくなっていれば、鳴らさない', () => {
    const spot = (key: string) => ({ key, pair: [1], point: [0, 0, 0] as const, weight: 1, face: true }), odds = IDLE.twice
    IDLE.twice = 1
    for (const stays of [true, false]) {
      const q = new Idle(); let t = 0, n = 0
      const run = (key: string, until: () => boolean) => { while (!until()) { t += 1 / 120; if (q.step(t, t, true, () => true, () => [spot(key)])) n++ } }
      run('a', () => n === 1); const at = t
      run(stays ? 'a' : 'b', () => t > at + 0.3)
      expect(n).toBe(stays ? 2 : 1)
    }
    IDLE.twice = odds
  })
})
