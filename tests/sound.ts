import { afterEach, beforeEach, vi } from 'vitest'
import { landingsAhead, meltAhead, sounding } from '../src/app/ahead'
import { JellyAudio } from '../src/audio/engine'
import { board, type Play } from './scene'

/** 時計を手で進める音声文脈。鳴らし始めと止めた時刻だけを残す */
class Param {
  value = 0
  set(v: number): this { this.value = v; return this }
  setValueAtTime = (v: number) => this.set(v); linearRampToValueAtTime = (v: number) => this.set(v); exponentialRampToValueAtTime = (v: number) => this.set(v)
  setTargetAtTime = (v: number) => this.set(v); cancelScheduledValues = () => this; cancelAndHoldAtTime = () => this
}
export type Src = { url: string; rate: Param; from: number; stop: number; end: number; onended: (() => void) | null; outs: Set<unknown> }
export class FakeCtx {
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
export const real = (s: Src): boolean => s.stop > s.from

/** 時計を偽物に替える。使う側のファイルの先頭で一度呼ぶ */
export function fakes(): void {
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('window', globalThis); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks() })
}

/**
 * 本番と同じ順で、盤面・柔体・音を1/120秒ずつ進める。描画は60 Hzぶん。
 * look は、着地の予約を見に行く間隔(1/120秒の何個分か)で、30 fps なら4。phase はその位相。
 * every は、音の時計が進んで見える間隔(1/120秒の何個分か)。描画1枚の間に何刻みもまとめて進むと、その間の時計は止まって見える
 */
export async function rig(id: string, o: { land?: number; melt?: number; old?: boolean; every?: number; shift?: number; classic?: boolean; miss?: RegExp; look?: number; phase?: number } = {}) {
  const { land = 0.05, melt = 0.05, old = false, every = 1, shift = 0, classic = false, miss, look = 2, phase = 0 } = o
  let n = shift, looks = phase
  vi.stubGlobal('fetch', async (u: string) => ({ ok: !(old && /melt-\d|peel-detail/.test(u)) && !miss?.test(u), status: 404, arrayBuffer: async () => u }))
  const ctx = new FakeCtx(), a = new JellyAudio(() => ({ pan: 0, depth: 0 })), t: Play = board(id)
  a.classic = classic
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
        sounding(a, t.s, true)
      }
      if (++n % every === 0) ctx.pass(every / 120)
      vi.advanceTimersByTime(1000 / 120)
      if (!m.paused && ++looks % look === 0) { landingsAhead(a, t.s, land, look / 120); meltAhead(a, t.g, m.half, melt, look / 120) }
    },
    until(f: () => boolean, max = 2000): void { while (!f()) { if (!max--) throw new Error(`${id} が終わらない`); m.step() } },
    pause(ms: number): void { m.paused = true; a.pause(); for (let i = 0; i < Math.round(ms * 0.12); i++) m.step() },
    resume(): void { a.resume(); m.paused = false },
  }
  m.until(() => t.g.tickCount > 60); t.g.release(false)
  return m
}
export type Rig = Awaited<ReturnType<typeof rig>>
