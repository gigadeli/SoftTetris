import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { landingsAhead, meltAhead } from '../src/app/ahead'
import { JellyAudio } from '../src/audio/engine'
import { board, type Play } from './scene'

/** 時計を手で進める音声文脈。鳴らし始めと止めた時刻だけを残す */
class Param {
  value = 0
  set(v: number): this { this.value = v; return this }
  setValueAtTime = (v: number) => this.set(v); linearRampToValueAtTime = (v: number) => this.set(v); exponentialRampToValueAtTime = (v: number) => this.set(v)
  setTargetAtTime = (v: number) => this.set(v); cancelScheduledValues = () => this; cancelAndHoldAtTime = () => this
}
type Src = { url: string; rate: Param; from: number; stop: number; end: number; onended: (() => void) | null }
class FakeCtx {
  currentTime = 0; sampleRate = 48000; state = 'running'; destination = {}
  sources: Src[] = []
  private node = () => new Proxy({} as Record<string, unknown>, { get: (o, k: string) => (o[k] ??= k === 'connect' ? (n: unknown) => n : k === 'disconnect' ? () => {} : new Param()) })
  createGain = this.node; createBiquadFilter = this.node; createStereoPanner = this.node; createDynamicsCompressor = this.node; createWaveShaper = this.node; createConvolver = this.node
  createOscillator = () => ({ frequency: new Param(), connect: (n: unknown) => n, start() {}, stop() {} })
  createBuffer = (_c: number, n: number) => { const x = new Float32Array(n); return { duration: n / 48000, getChannelData: () => x } }
  createBufferSource = () => {
    const me = this, s = { url: '', rate: new Param(), from: NaN, stop: Infinity, end: Infinity, onended: null } as Src
    return {
      set buffer(b: { url?: string; duration: number }) { s.url = b.url ?? '粒'; s.end = b.duration }, get buffer() { return { duration: s.end } as never },
      set onended(f: (() => void) | null) { s.onended = f }, get onended() { return s.onended },
      playbackRate: s.rate, connect: (n: unknown) => n,
      start(at = 0) { s.from = Math.max(at, me.currentTime); me.sources.push(s) }, stop(at = 0) { s.stop = Math.max(at, me.currentTime) },
    }
  }
  decodeAudioData = async (url: unknown) => ({ url: String(url), duration: 0.6, getChannelData: () => new Float32Array(4000).fill(0.1) })
  suspend = async () => { this.state = 'suspended' }
  /** 眠った時計が起きるまでのミリ秒 */
  wake = 0
  resume = async () => { if (this.wake && this.state !== 'running') setTimeout(() => { this.state = 'running' }, this.wake); else this.state = 'running' }
  /** 時計を進め、終わった音源に知らせる */
  pass(sec: number): void {
    if (this.state !== 'running') return
    this.currentTime += sec
    for (const s of this.sources) if (s.onended && Math.min(s.stop, s.from + s.end) <= this.currentTime) { const f = s.onended; s.onended = null; f() }
  }
  melts(): Src[] { return this.sources.filter(s => /\/melt-\d/.test(s.url)) }
}
/** 鳴り始める前に止めた予約は数えない */
const real = (s: Src): boolean => s.stop > s.from

beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('window', globalThis); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks() })

/** 本番と同じ順で、盤面・柔体・音を1/120秒ずつ進める。描画は60 Hzぶん */
async function rig(id: string, o: { land?: number; melt?: number; old?: boolean } = {}) {
  const { land = 0.05, melt = 0.05, old = false } = o
  vi.stubGlobal('fetch', async (u: string) => ({ ok: !(old && /melt-\d|peel-detail/.test(u)), status: 404, arrayBuffer: async () => u }))
  const ctx = new FakeCtx(), a = new JellyAudio(() => ({ pan: 0, depth: 0 })), t: Play = board(id)
  await a.attach(ctx as unknown as OfflineAudioContext)
  const log: string[] = [], seed = () => (a as unknown as { seed: number }).seed
  const peel = (a as unknown as { peel: (...q: unknown[]) => void }).peel.bind(a)
  ;(a as unknown as { peel: (...q: unknown[]) => void }).peel = (...q) => { const n = ctx.sources.length; peel(...q); const s = ctx.sources[n]!; log.push(`離れ際 ${s.url} ${s.rate.value.toFixed(6)} ${seed()}`) }
  const m = {
    ctx, a, t, log, half: 0, paused: false, clears: [] as number[],
    step(): void {
      if (!m.paused) {
        if (m.half === 0) { t.g.tick(); for (const e of t.g.drain()) { t.s.handle(e, t.g); if (e.type === 'clear') { m.clears.push(ctx.currentTime); a.dissolve(t.g.tickCount, e.wave.layers.length); log.push(`消去 ${seed()}`) } } t.s.follow(t.g.piece) }
        m.half ^= 1
        a.feed(t.s.step())
      }
      ctx.pass(1 / 120); vi.advanceTimersByTime(1000 / 120)
      if (!m.paused && m.half === 0) { landingsAhead(a, t.s, land, 1 / 60); meltAhead(a, t.g, m.half, melt, 1 / 60) }
    },
    until(f: () => boolean, max = 2000): void { while (!f()) { if (!max--) throw new Error(`${id} が終わらない`); m.step() } },
    pause(ms: number): void { m.paused = true; a.pause(); for (let i = 0; i < Math.round(ms * 0.12); i++) m.step() },
    resume(): void { a.resume(); m.paused = false },
  }
  m.until(() => t.g.tickCount > 60); t.g.release(false)
  return m
}
type Rig = Awaited<ReturnType<typeof rig>>
const over = (m: Rig) => () => m.t.g.phase === 'supply'

describe('消去音は1波に1回', () => {
  const at = {
    '鳴り始める前': (m: Rig, n: number) => m.a.melts.length === n && m.ctx.currentTime < m.a.melts[n - 1]!.ctxSec,
    '鳴り始めてから、消える前': (m: Rig, n: number) => m.a.melts.length === n && m.ctx.currentTime > m.a.melts[n - 1]!.ctxSec && m.clears.length === n - 1,
    '消えた直後': (m: Rig, n: number) => m.clears.length === n,
  }
  for (const [name, when] of Object.entries(at)) for (const ms of [60, 250]) for (const [id, n] of [['rear-corner', 1], ['cascade', 1], ['cascade', 2]] as const)
    it(`${id} ${n}波目: ${name}に${ms} ms止めても、同じ波を二度鳴らさない`, async () => {
      const m = await rig(id)
      m.until(() => when(m, n))
      const take = m.a.melts[n - 1]!.take, old = m.ctx.melts().filter(s => s.from < m.ctx.currentTime && s.from + s.end > m.ctx.currentTime)
      m.pause(ms)
      // 鳴り始めていた音は、再開を待たずに引ききる
      for (const s of old) expect(s.stop).toBeLessThanOrEqual(m.ctx.currentTime)
      m.resume(); m.until(over(m))
      const waves = id === 'cascade' ? 2 : 1, heard = m.ctx.melts().filter(real)
      expect(heard.length).toBe(waves)
      expect(m.a.melts.filter(s => s.cut === undefined).length).toBe(waves)
      expect(new Set(m.a.melts.filter(s => s.cut === undefined).map(s => s.wave)).size).toBe(waves)
      // 取り消した予約は別に残り、同じ素材で鳴り直す
      const same = m.a.melts.filter(s => s.wave === m.a.melts[n - 1]!.wave)
      expect(new Set(same.map(s => s.take))).toEqual(new Set([take]))
      if (name === '鳴り始める前') { expect(same.length).toBe(2); expect(same[0]!.cut).toBeDefined() }
      // 予約し直した音も、画面の消去に対して同じだけ先に鳴り始める
      for (const [i, s] of m.a.melts.filter(s => s.cut === undefined).entries()) if (name === '鳴り始める前') expect(m.clears[i]! - s.ctxSec).toBeCloseTo(0.05, 1)
    })

  it('音の時計が起きるのに40 ms掛かっても、起きた瞬間に鳴り、消えるのに間に合う', async () => {
    const m = await rig('rear-corner'); m.ctx.wake = 40
    m.until(() => m.a.melts.length === 1 && m.ctx.currentTime < m.a.melts[0]!.ctxSec)
    m.pause(250); expect(m.ctx.state).toBe('suspended')
    const slept = m.ctx.currentTime
    m.resume(); m.until(over(m))
    const s = m.a.melts.filter(q => q.cut === undefined)
    expect(s.map(q => q.ctxSec)).toEqual([slept]); expect(m.ctx.melts().filter(real).length).toBe(1)
    expect(m.clears[0]!).toBeGreaterThan(slept)
  })

  it('消えるまで間があるうちに止めたなら、時計が遅れて起きても 50 ms 前に鳴る', async () => {
    const m = await rig('rear-corner'); m.ctx.wake = 40
    m.until(() => m.t.g.phase === 'fall')
    m.pause(250); m.resume(); m.until(over(m))
    expect(m.a.melts.length).toBe(1); expect(m.clears[0]! - m.a.melts[0]!.ctxSec).toBeCloseTo(0.05, 1)
  })

  it('続けて止め直しても、前の停止の後始末が次に割り込まない', async () => {
    const m = await rig('rear-corner')
    m.until(() => m.a.melts.length === 1 && m.ctx.currentTime < m.a.melts[0]!.ctxSec)
    m.pause(60); m.resume(); m.step(); m.pause(100)
    expect(m.ctx.state).toBe('running')      // 1回目から140 msを過ぎても、2回目はまだ引いている途中
    m.pause(0); for (let i = 0; i < 8; i++) m.step()
    expect(m.ctx.state).toBe('suspended')
    m.resume(); m.until(over(m))
    expect(m.ctx.melts().filter(real).length).toBe(1)
  })

  for (const old of [false, true]) it(`${old ? '以前の消去音' : '実録'}: 止めている間にやり直すと、前の波は鳴らない`, async () => {
    const m = await rig('rear-corner', { old })
    m.until(() => old ? m.clears.length === 1 : m.a.melts.length === 1)
    m.pause(60)
    const n = m.ctx.sources.length
    m.a.resume(); m.a.reset()
    for (let i = 0; i < 60; i++) { m.ctx.pass(1 / 120); vi.advanceTimersByTime(1000 / 120) }
    for (const s of m.ctx.sources.slice(old ? n : 0)) if (old || /\/melt-\d/.test(s.url)) expect(s.stop - Math.min(s.stop, s.from)).toBeLessThan(0.05)
    expect((m.a as unknown as { pouring: unknown[] }).pouring).toEqual([])
    expect((m.a as unknown as { wave: unknown }).wave).toBeNull()
  })

  it('以前の消去音も、消えた直後に止めて再開すると4つの音源で1波として1回だけ鳴る', async () => {
    const m = await rig('rear-corner', { old: true })
    m.until(() => m.clears.length === 1)
    m.pause(60); m.resume(); m.until(over(m))
    const s = m.a.melts.filter(q => q.cut === undefined)
    expect(s.map(q => q.take)).toEqual([-1])
    expect(m.ctx.sources.filter(q => q.url === '粒' && q.from === s[0]!.ctxSec && real(q) && q.rate.value < 1).length).toBe(4)
  })
})

describe('消去音の予約は、着地音の並びを変えない', () => {
  for (const id of ['rear-corner', 'cascade'] as const) for (const old of [false, true]) it(`${id}${old ? ' 以前の消去音' : ''}: 予約を 0／50／160 ms 早めても、離れ際・次の着地・乱数が同じ`, async () => {
    const run = async (melt: number) => {
      const m = await rig(id, { melt, old })
      m.until(over(m))
      return { m, log: m.log, hits: m.a.stats.map(s => [s.takes, s.power, s.ctxSec]), seed: (m.a as unknown as { seed: number }).seed, lead: m.a.melts.map((s, i) => m.clears[i]! - s.ctxSec) }
    }
    const [a, b, c] = [await run(0), await run(0.05), await run(0.16)]
    // 消去の前に離れ際が入る列でなければ、この検査は意味を持たない
    const first = a.log.findIndex(l => l.startsWith('消去'))
    expect(first).toBeGreaterThan(0); expect(a.log.length).toBeGreaterThan(first + 1)
    for (const q of [b, c]) { expect(q.log).toEqual(a.log); expect(q.hits).toEqual(a.hits); expect(q.seed).toBe(a.seed) }
    if (!old) { for (const v of b.lead) expect(v).toBeCloseTo(0.05, 1); for (const v of c.lead) expect(v).toBeGreaterThan(0.1) }
    else for (const q of [a, b, c]) for (const v of q.lead) expect(v).toBe(0)      // 以前の音は、以前と同じく画面で消えた瞬間に鳴る
  })
})
