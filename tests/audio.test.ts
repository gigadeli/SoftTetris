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
type Src = { url: string; rate: Param; from: number; stop: number; end: number; onended: (() => void) | null; outs: Set<unknown> }
class FakeCtx {
  currentTime = 0; sampleRate = 48000; state = 'running'; destination = {}
  sources: Src[] = []
  /** 低い余韻の発振器 */
  tones: { stop: number; outs: Set<unknown> }[] = []
  private node = () => {
    const outs = new Set<unknown>()
    return new Proxy({ outs, connect: (n: unknown) => (outs.add(n), n), disconnect: () => outs.clear() } as Record<string, unknown>, { get: (o, k: string) => (o[k] ??= new Param()) })
  }
  createGain = this.node; createBiquadFilter = this.node; createStereoPanner = this.node; createDynamicsCompressor = this.node; createWaveShaper = this.node; createConvolver = this.node
  createOscillator = () => {
    const me = this, s = { stop: Infinity, outs: new Set<unknown>() }
    this.tones.push(s)
    return { frequency: new Param(), connect: (n: unknown) => (s.outs.add(n), n), start() {}, stop(at = 0) { s.stop = Math.max(at, me.currentTime) } }
  }
  createBuffer = (_c: number, n: number) => { const x = new Float32Array(n); return { duration: n / 48000, getChannelData: () => x } }
  createBufferSource = () => {
    const me = this, s = { url: '', rate: new Param(), from: NaN, stop: Infinity, end: Infinity, onended: null, outs: new Set() } as Src
    return {
      set buffer(b: { url?: string; duration: number }) { s.url = b.url ?? '粒'; s.end = b.duration }, get buffer() { return { duration: s.end } as never },
      set onended(f: (() => void) | null) { s.onended = f }, get onended() { return s.onended },
      playbackRate: s.rate, connect: (n: unknown) => (s.outs.add(n), n),
      start(at = 0) { s.from = Math.max(at, me.currentTime); me.sources.push(s) }, stop(at = 0) { s.stop = Math.max(at, me.currentTime) },
    }
  }
  decodeAudioData = async (url: unknown) => ({ url: String(url), duration: 0.6, getChannelData: () => new Float32Array(4000).fill(0.1) })
  suspend = async () => { this.state = 'suspended' }
  /** 端末の割り込みで、アプリが頼んでも起きない間 */
  held = false
  /** 眠った時計が起きるまでのミリ秒 */
  wake = 0
  resume = async () => { if (this.held) return; if (this.wake && this.state !== 'running') setTimeout(() => { this.state = 'running' }, this.wake); else this.state = 'running' }
  /** state の表示は running のまま、時計だけが固まる端末 */
  stuck = false
  /** 時計を進め、終わった音源に知らせる */
  pass(sec: number): void {
    if (this.state !== 'running' || this.stuck) return
    this.currentTime += sec
    for (const s of this.sources) if (s.onended && Math.min(s.stop, s.from + s.end) <= this.currentTime) { const f = s.onended; s.onended = null; f() }
  }
  /** いま時計が動けば出口まで届く音源。止まっておらず、途中で外されてもいないもの */
  alive(): (Src | { stop: number })[] {
    const reach = (n: unknown, seen = new Set<unknown>()): boolean => {
      if (n === this.destination) return true
      if (seen.has(n)) return false
      seen.add(n)
      return [...((n as { outs?: Set<unknown> }).outs ?? [])].some(o => reach(o, seen))
    }
    return [...this.sources, ...this.tones].filter(s => s.stop > this.currentTime && reach(s))
  }
  melts(): Src[] { return this.sources.filter(s => /\/melt-\d/.test(s.url)) }
}
/** 鳴り始める前に止めた予約は数えない */
const real = (s: Src): boolean => s.stop > s.from

beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('window', globalThis); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks() })

/**
 * 本番と同じ順で、盤面・柔体・音を1/120秒ずつ進める。描画は60 Hzぶん。
 * every は、音の時計が進んで見える間隔(1/120秒の何個分か)。描画1枚の間に何刻みもまとめて進むと、その間の時計は止まって見える
 */
async function rig(id: string, o: { land?: number; melt?: number; old?: boolean; every?: number; shift?: number } = {}) {
  const { land = 0.05, melt = 0.05, old = false, every = 1, shift = 0 } = o
  let n = shift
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
      if (++n % every === 0) ctx.pass(every / 120)
      vi.advanceTimersByTime(1000 / 120)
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
/** 音は 1/120 秒ずつ進む時計で予約し、消去も同じ刻みの上で起こる。ずれてよいのは1刻みまで */
const ahead = (m: Rig, i: number, at: number, lead = 0.05) => expect(Math.abs(m.clears[i]! - at - lead), `${i + 1}波目の先回り ${(m.clears[i]! - at) * 1000} ms`).toBeLessThan(1 / 120 + 1e-6)
const over = (m: Rig) => () => m.t.g.phase === 'supply'

describe('遊びは進んだまま、音の時計だけが止まる', () => {
  const inner = (m: Rig) => m.a as unknown as { voices: Map<number, unknown>; leaving: Set<unknown>; pouring: unknown[]; sticking: unknown[]; seed: number; wave: { set: boolean } | null }
  const stop = { 'state も止まる': (c: FakeCtx) => { c.state = 'interrupted'; c.held = true }, 'state は running のまま': (c: FakeCtx) => { c.stuck = true } }
  const back = (c: FakeCtx) => { c.held = c.stuck = false; c.state = 'running' }
  for (const [how, halt] of Object.entries(stop)) for (const melt of [0, 0.05]) for (const old of [false, true]) for (const act of ['', '止め直す', 'やり直す'] as const)
    it(`${how}、先読み${melt * 1000} ms、${old ? '以前の消去音' : '実録'}${act && `、途中で${act}`}: 過ぎた2波は鳴らず、次の波は1回鳴る`, async () => {
      const m = await rig('cascade', { melt, old })
      m.until(() => melt && !old ? m.a.melts.length === 1 : m.t.g.phase === 'impact')
      halt(m.ctx)
      const froze = m.ctx.currentTime
      // 止まる前は、着地の音が確かに出口へ届いている
      expect(m.ctx.alive().length).toBeGreaterThan(0)
      if (act) {
        m.until(() => m.clears.length === 1)
        if (act === '止め直す') { m.pause(250); m.resume() } else m.a.reset()
      }
      m.until(over(m))
      expect(m.clears.length).toBe(2); expect(m.ctx.currentTime).toBe(froze)
      // 止まっている間に作った音も、鳴りかけだった音も、戻る前に全部外れている
      const { voices, leaving, pouring, sticking } = inner(m)
      expect([voices.size, leaving.size, pouring.length, sticking.length]).toEqual([0, 0, 0, 0])
      expect(m.ctx.sources.length).toBeGreaterThan(0); expect(m.ctx.alive()).toEqual([])
      expect(m.a.melts.every(s => s.cut !== undefined)).toBe(true)
      const n = m.ctx.sources.length, w = m.a.melts.length
      back(m.ctx)
      for (let i = 0; i < 60; i++) m.step()
      expect(m.a.melts.length, '過ぎた波を鳴らし直した').toBe(w)
      // 次の波
      m.a.foresee(9999, 1, m.ctx.currentTime + 0.02); m.a.dissolve(9999, 1)
      expect(m.a.melts.slice(w).map(s => [s.wave, s.cut])).toEqual([[9999, undefined]])
      expect(m.ctx.sources.slice(n).filter(s => old ? s.url === '粒' && s.rate.value < 1 : /\/melt-\d/.test(s.url)).length).toBe(old ? 4 : 1)
    })

  it('消える前に時計が戻れば、同じ素材で入れ直して1回だけ鳴る', async () => {
    const m = await rig('rear-corner')
    m.until(() => m.a.melts.length === 1 && m.ctx.currentTime < m.a.melts[0]!.ctxSec)
    stop['state も止まる'](m.ctx); for (let i = 0; i < 2; i++) m.step()
    expect(m.a.melts[0]!.cut).toBeDefined()
    back(m.ctx); m.until(over(m))
    expect(m.a.melts.map(s => [s.take, s.cut === undefined])).toEqual([[m.a.melts[0]!.take, false], [m.a.melts[0]!.take, true]])
    expect(m.a.melts[1]!.ctxSec).toBeLessThan(m.clears[0]!)
    expect(m.ctx.melts().filter(real).length).toBe(1)
  })

  it('頼んで起こしても 0.2 秒を超えて動かなければ、待っていた音を捨てる', async () => {
    const m = await rig('rear-corner'); m.ctx.wake = 600
    m.until(() => m.a.melts.length === 1 && m.ctx.currentTime < m.a.melts[0]!.ctxSec)
    m.pause(250); m.resume(); m.until(() => m.clears.length === 1)
    for (let i = 0; i < 26; i++) m.step()
    expect(m.ctx.state).toBe('suspended'); expect(m.ctx.alive()).toEqual([])
    m.until(over(m))
    expect(m.ctx.state).toBe('running'); expect(m.ctx.melts().filter(real).length).toBe(0)
  })

  it('止まっている間に押し続けても、待つ時間は延びず、音は溜まらない', async () => {
    const m = await rig('cascade'), born = new Map<unknown, number>()
    m.until(() => m.t.g.phase === 'impact'); stop['state も止まる'](m.ctx)
    let made = 0
    for (let i = 0; m.t.g.phase !== 'supply'; i++) {
      if (i % 6 === 0) void m.a.start()
      m.step()
      for (const s of m.ctx.alive()) { if (!born.has(s)) { born.set(s, i); made++ } expect(i - born.get(s)!, '0.2秒より前の音が残った').toBeLessThanOrEqual(26) }
    }
    expect(m.clears.length).toBe(2); expect(made).toBeGreaterThan(0)
  })

  it('止まっている間の消去でも、着地音の乱数は同じ4回だけ進む', async () => {
    const m = await rig('cascade'), draw = (s: number) => (Math.imul(s, 1664525) + 1013904223) >>> 0, jumps: boolean[] = []
    const d = m.a.dissolve.bind(m.a)
    m.a.dissolve = (...q) => { const s = inner(m).seed; d(...q); jumps.push(inner(m).seed === draw(draw(draw(draw(s))))) }
    m.until(() => m.t.g.phase === 'impact'); stop['state も止まる'](m.ctx); m.until(over(m))
    expect(jumps).toEqual([true, true])
  })
})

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
      for (const [i, s] of m.a.melts.filter(s => s.cut === undefined).entries()) if (name === '鳴り始める前') ahead(m, i, s.ctxSec)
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
    expect(m.a.melts.length).toBe(1); ahead(m, 0, m.a.melts[0]!.ctxSec)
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

describe('着地音の数と強さは、描画の細かさで変わらない', () => {
  for (const id of ['rear-corner', 'bridge', 'two-at-once', 'cascade'] as const) it(`${id}: 120・60・30 fps と、その区切りのずれを通して同じ接触が鳴る`, async () => {
    const run = async (every: number, shift: number) => {
      const m = await rig(id, { land: 0, every, shift })
      m.until(over(m))
      return m.a.stats.map(s => [s.contactSec!.toFixed(4), s.power.toFixed(4), s.takes])
    }
    const base = await run(1, 0)
    expect(base.length).toBeGreaterThan(0)
    for (const every of [2, 4]) for (let shift = 0; shift < every; shift++) expect(await run(every, shift), `${120 / every} fps ずれ${shift}`).toEqual(base)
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
