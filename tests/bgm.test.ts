import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Bgm, type Want } from '../src/audio/bgm'
import { JellyAudio } from '../src/audio/engine'
import { parse } from '../src/app/store'
import { BGM } from '../src/tuning'
import { FakeCtx } from './sound'

/** 時刻つきの予約をそのまま残す、曲だけの音声文脈 */
class Param {
  value = 1
  events: [kind: string, v: number, t: number][] = []
  setValueAtTime(v: number, t: number): void { this.events.push(['set', v, t]) }
  linearRampToValueAtTime(v: number, t: number): void { this.events.push(['ramp', v, t]) }
  setTargetAtTime(v: number, t: number): void { this.events.push(['target', v, t]); this.value = v }
  cancelScheduledValues(t: number): void { this.events = this.events.filter(e => e[2] < t) }
}
type Src = { url: string; loop: boolean; loopStart: number; loopEnd: number; at: number; from: number; stopAt: number; onended: (() => void) | null; gain: Param; linked: boolean }
class Ctx {
  currentTime = 1; state = 'running'; sources: Src[] = []; gains: { gain: Param; linked: boolean }[] = []
  decode: () => Promise<void> = async () => {}
  createGain(): unknown { const n = { gain: new Param(), linked: false, connect(to: unknown) { n.linked = true; return to }, disconnect() { n.linked = false } }; this.gains.push(n); return n }
  createBufferSource(): unknown {
    const s = { url: '', loop: false, loopStart: 0, loopEnd: 0, at: NaN, from: NaN, stopAt: Infinity, onended: null, gain: null, linked: true } as unknown as Src, me = this
    return Object.defineProperties(s, {
      buffer: { set: (b: { url: string }) => { s.url = b.url } },
      connect: { value: (g: { gain: Param; linked: boolean }) => { s.gain = g.gain; Object.defineProperty(s, 'linked', { get: () => g.linked }); return g } },
      start: { value: (at: number, from: number) => { s.at = at; s.from = from; me.sources.push(s) } }, stop: { value: (t = 0) => { s.stopAt = Math.max(t, me.currentTime) } },
    })
  }
  async decodeAudioData(url: unknown): Promise<unknown> { await this.decode(); return { url: String(url) } }
  pass(sec: number): void { if (this.state !== 'running') return; this.currentTime += sec; for (const s of this.sources) if (s.onended && s.stopAt <= this.currentTime) s.onended() }
  /** いま時計が動けば聞こえる曲 */
  get live(): Src[] { return this.sources.filter(s => s.linked && s.stopAt > this.currentTime) }
  /** 引いている途中ではなく、鳴り続ける曲 */
  get on(): Src[] { return this.live.filter(s => s.stopAt === Infinity) }
}

let ctx: Ctx, bgm: Bgm, got: string[], fail: boolean
const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const want = (state: Want['state'], round = 1, tune: Want['tune'] = 'solo'): Want => ({ round, tune, state })
/** 本番と同じく、同じ望みを何度も渡す */
const follow = async (w: Want | null, sec = 0.1): Promise<void> => { for (let i = 0; i < 6; i++) { bgm.follow(w); ctx.pass(sec / 6); await settle() } }

beforeEach(() => {
  ctx = new Ctx(); got = []; fail = false
  bgm = new Bgm(() => ({ ctx: ctx as unknown as BaseAudioContext, node: {} as AudioNode }))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('fetch', async (u: string) => { got.push(u); return { ok: !fail, status: 404, arrayBuffer: async () => u } })
})

describe('曲の選び方と始まり', () => {
  it('ひとり用と対戦で違う曲を、使うときだけ読み、先頭から決めた長さで大きくする', async () => {
    expect(got).toEqual([])
    await follow(want('play'))
    expect(got).toHaveLength(1); expect(got[0]).toContain('jelly-cafe')
    const [a] = ctx.on
    expect(ctx.sources).toHaveLength(1)
    expect([a!.from, a!.loop, a!.loopStart, a!.loopEnd]).toEqual([0, true, BGM.loopFrom, BGM.loopFrom + BGM.loopSec])
    expect(a!.gain.events).toEqual([['set', 0, a!.at], ['ramp', BGM.gain.solo, a!.at + 0.6]])
    await follow(null); await follow(want('play', 2, 'duel'))
    expect(got).toHaveLength(2); expect(got[1]).toContain('prism-rally')
    const [b] = ctx.on
    expect(ctx.on).toHaveLength(1); expect(b!.url).toContain('prism-rally')
    expect(b!.gain.events.at(-1)).toEqual(['ramp', BGM.gain.duel, b!.at + 0.35])
  })
  it('カウントの間は読むだけで、動き始めたら一度だけ鳴らす', async () => {
    await follow(want('ready', 1, 'duel'), 3)
    expect(got).toHaveLength(1); expect(ctx.sources).toHaveLength(0)
    await follow(want('play', 1, 'duel'), 5)
    expect(ctx.sources).toHaveLength(1); expect(ctx.sources[0]!.from).toBe(0)
  })
  it('復号したものは、局をまたいで使い回す', async () => {
    for (const n of [1, 2, 3]) await follow(want('play', n), 1)
    expect(got).toHaveLength(1); expect(ctx.sources.map(s => s.from)).toEqual([0, 0, 0])
  })
})

describe('止める・続ける・終える', () => {
  it('止めた位置から続き、つなぎ目を何度越えても位置が合う', async () => {
    await follow(want('play')); const [a] = ctx.on
    for (const sec of [5, 24.8, 30, 24 * 5 + 24.79, 24 * 5 + 24.81]) {
      const [v] = ctx.on, p = v!.from + sec, end = BGM.loopFrom + BGM.loopSec
      ctx.currentTime = v!.at + sec
      const real = p < end ? p : BGM.loopFrom + ((p - BGM.loopFrom) % BGM.loopSec)
      bgm.follow(want('hold')); expect(ctx.on).toHaveLength(0)
      await follow(want('hold'), 7)   // 止めている長さは、位置に足さない
      await follow(want('play')); expect(ctx.on).toHaveLength(1)
      expect(ctx.on[0]!.from).toBeCloseTo(real, 6); expect(ctx.on[0]!.from).toBeLessThan(end)
    }
    expect(a!.linked).toBe(false)
  })
  it('途中の大きさから、音の時計が止まる前に引き切る', async () => {
    await follow(want('play'), 0); const [a] = ctx.on
    ctx.currentTime = a!.at + 0.3; bgm.rest()
    const at = ctx.currentTime, last = a!.gain.events.slice(-2)
    expect(last[0]![1]).toBeCloseTo(BGM.gain.solo / 2, 6); expect(last[1]).toEqual(['ramp', 0, at + BGM.hold])
    expect(a!.stopAt).toBeLessThan(at + 0.14)
  })
  it('終えた局では、何を頼まれても鳴らない。次の局では先頭から鳴る', async () => {
    await follow(want('play', 1, 'duel'), 9); const [a] = ctx.on, at = ctx.currentTime
    bgm.follow(want('end', 1, 'duel'))
    expect(a!.gain.events.at(-1)).toEqual(['ramp', 0, at + 0.8])
    await follow(want('end', 1, 'duel'), 2); expect(ctx.live).toHaveLength(0)
    for (const s of ['play', 'hold', 'play', 'end', 'play'] as const) await follow(want(s, 1, 'duel'), 1)
    expect(ctx.sources).toHaveLength(1)
    await follow(want('ready', 2, 'duel')); expect(ctx.on).toHaveLength(0)
    await follow(want('play', 2, 'duel')); expect(ctx.on).toHaveLength(1); expect(ctx.on[0]!.from).toBe(0)
  })
  it('止めている間に決着したら、戻っても鳴らない', async () => {
    await follow(want('play', 1, 'duel'), 3); await follow(want('hold', 1, 'duel'), 3); await follow(want('end', 1, 'duel'), 3)
    expect(ctx.sources).toHaveLength(1); expect(ctx.live).toHaveLength(0)
  })
  it('引いている途中で時計を止めるときも、続きを残さない', async () => {
    await follow(want('play'), 2); bgm.follow(want('end')); ctx.pass(0.2); bgm.rest()
    expect(ctx.live[0]!.stopAt).toBeLessThan(ctx.currentTime + 0.14)
    ctx.pass(0.1); expect(ctx.live).toHaveLength(0)
  })
  it('時計がもう止まっているなら、その場で切り離す', async () => {
    await follow(want('play'), 2); ctx.state = 'suspended'; bgm.follow(want('hold'))
    expect(ctx.live).toHaveLength(0); expect(ctx.sources[0]!.linked).toBe(false)
  })
  it('やり直しを連打しても重ならず、最後の一つが先頭から始まる', async () => {
    await follow(want('play'), 4)
    for (let n = 2; n < 12; n++) { bgm.follow(want('play', n)); ctx.pass(0.02) }
    expect(ctx.on).toHaveLength(1); expect(ctx.on[0]!.from).toBe(0)
    for (const s of ctx.sources) if (s !== ctx.on[0]) expect(s.stopAt <= ctx.on[0]!.at + 0.02).toBe(true)
    ctx.pass(0.5); expect(ctx.live).toHaveLength(1)
  })
})

describe('遅い読み込みと失敗', () => {
  /** 復号を、手で終わらせるまで待たせる */
  const slow = (): (() => Promise<void>) => { let go = (): void => {}; const wait = new Promise<void>(r => { go = r }); ctx.decode = () => wait; return async () => { go(); await settle() } }
  it('読み込み中に離れたら、あとで読み終えても鳴らない', async () => {
    const go = slow(); await follow(want('play')); await follow(null); await go(); await follow(null, 3)
    expect(ctx.sources).toHaveLength(0)
  })
  it('読み込み中に別の曲の局へ移ったら、いまの曲だけが鳴る', async () => {
    const go = slow(); await follow(want('play', 1)); await follow(want('play', 2, 'duel')); await go(); await follow(want('play', 2, 'duel'))
    expect(ctx.sources).toHaveLength(1); expect(ctx.sources[0]!.url).toContain('prism-rally')
  })
  it('読み込み中に止めたら、続けるまで鳴らず、先頭から始まる', async () => {
    const go = slow(); await follow(want('play')); await follow(want('hold')); await go(); await follow(want('hold'), 2)
    expect(ctx.sources).toHaveLength(0)
    await follow(want('play')); expect(ctx.on).toHaveLength(1); expect(ctx.on[0]!.from).toBe(0)
  })
  it('読めなくても落ちず、毎フレーム取り直さない。続けるか次の局で一度だけ取り直す', async () => {
    fail = true
    await follow(want('play'), 5); expect(got).toHaveLength(1); expect(ctx.sources).toHaveLength(0)
    await follow(want('hold')); await follow(want('play')); expect(got).toHaveLength(2)
    fail = false; await follow(want('play', 2)); expect(got).toHaveLength(3); expect(ctx.on).toHaveLength(1)
  })
  it('前の局の曲が読めなくても、次の局の曲は読む', async () => {
    let bad = (_: Error): void => {}
    vi.stubGlobal('fetch', async (u: string) => { got.push(u); if (/jelly/.test(u)) await new Promise((_, r) => { bad = r }); return { ok: true, status: 200, arrayBuffer: async () => u } })
    const duel = want('play', 2, 'duel')
    await follow(want('play')); bgm.follow(duel); bad(new Error('切れた')); await follow(duel)
    expect(ctx.on).toHaveLength(1); expect(ctx.on[0]!.url).toContain('prism-rally')
  })
})

describe('音量', () => {
  it('BGMが0なら読み込みもせず、上げるとその場で始まる', async () => {
    bgm.setVolume(0); await follow(want('play'), 3)
    expect(got).toEqual([]); expect(ctx.sources).toHaveLength(0)
    bgm.setVolume(0.4); await follow(want('play')); expect(ctx.on).toHaveLength(1); expect(ctx.gains.find(g => g.gain.value === 0.4)).toBeTruthy()
  })
  it('遊んでいる間に0へ下げて戻すと、続きから鳴る', async () => {
    await follow(want('play'), 0); ctx.currentTime = ctx.sources[0]!.at + 6
    bgm.setVolume(0); ctx.pass(1); expect(ctx.live).toHaveLength(0)
    bgm.setVolume(0.25); await follow(want('play')); expect(ctx.on[0]!.from).toBeCloseTo(6, 6)
  })
  it('保存: ない項目と壊れた値は初期値、0はそのまま、ほかの設定と記録は保つ', () => {
    const v = (x: unknown): number => parse(JSON.stringify({ bgmVolume: x, bestScore: 90, volume: 0.5 })).bgmVolume
    expect(parse('{"bestScore":90,"volume":0.5}')).toMatchObject({ bgmVolume: 0.25, bestScore: 90, volume: 0.5 })
    expect([0, 0.6, 1, 7, -2, null, '0.4', {}].map(v)).toEqual([0, 0.6, 1, 1, 0, 0.25, 0.25, 0.25])
    expect(parse(null).bgmVolume).toBe(0.25)
  })
})

describe('効果音との境目', () => {
  type Inner = { master: { gain: { value: number } }; tunes: { gain: { value: number }; outs: Set<unknown> }; cut(late: boolean): void }
  const engine = async (): Promise<[JellyAudio, FakeCtx, Inner]> => {
    vi.stubGlobal('window', globalThis)
    const c = new FakeCtx(), a = new JellyAudio(() => ({ pan: 0, depth: 0 }))
    await a.attach(c as unknown as OfflineAudioContext)
    return [a, c, a as unknown as Inner]
  }
  it('場面替えや、効果音の出口を閉じる処理で、曲は途切れない', async () => {
    const [a, c, q] = await engine(), n = c.sources.length
    for (let i = 0; i < 3; i++) { a.bgm.follow(want('play')); await settle() }
    expect(c.sources).toHaveLength(n + 1)
    const s = c.sources[n]!
    a.reset(); q.cut(false)
    expect(a.bgm.state.playing).toBe(true); expect(s.stop).toBe(Infinity); expect(c.alive()).toContain(s); expect(q.tunes.gain.value).toBeGreaterThan(0)
  })
  it('曲は効果音をまとめる回路を通らず、全体の音量とミュートだけを受ける', async () => {
    const [a, c, q] = await engine()
    expect([...q.tunes.outs]).toEqual([c.destination])
    a.setVolume(0.5); expect(q.tunes.gain.value).toBeCloseTo(q.master.gain.value, 9)
    a.setMuted(true); expect(q.tunes.gain.value).toBe(0)
    a.setMuted(false); expect(q.tunes.gain.value).toBeCloseTo(0.5 ** 1.6 * 1.25, 9)
  })
})
