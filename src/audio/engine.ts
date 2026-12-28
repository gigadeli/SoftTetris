import type { BlobId } from '../game/types'
import type { Contact, Landing } from '../physics/world'
import type { BondEvent } from '../physics/bonds'
import { AUDIO, IDLE, SLIME, type HitTake } from '../tuning'
import { Bgm } from './bgm'
import { Idle, type Spot } from './idle'
export { AUDIO }
import a from '../assets/audio/a.wav?url'
import b from '../assets/audio/b.wav?url'
import c from '../assets/audio/c.wav?url'
import d from '../assets/audio/d.wav?url'
import e from '../assets/audio/e.wav?url'
import peel1 from '../assets/audio/peel1.wav?url'
import peel2 from '../assets/audio/peel2.wav?url'
import peel3 from '../assets/audio/peel3.wav?url'
import peel4 from '../assets/audio/peel4.wav?url'
import peel5 from '../assets/audio/peel5.wav?url'
import melt1 from '../assets/audio/melt-1.wav?url'
import melt2 from '../assets/audio/melt-2.wav?url'
import melt3 from '../assets/audio/melt-3.wav?url'
import stick1 from '../assets/audio/peel-detail-1.wav?url'
import stick2 from '../assets/audio/peel-detail-2.wav?url'

const HITS = [a, b, c, d, e], PEELS = [peel1, peel2, peel3, peel4, peel5]
/** 層が溶ける音と、着地に足す粘り(ふつう、そっと)。読めなくても着地音は鳴らす */
const MELTS = [melt1, melt2, melt3], STICKS = [stick1, stick2]
/** 着地の主音の並び。先頭の5つは以前からの実音 */
const NAMES = ['a', 'b', 'c', 'd', 'e', 'hit-1', 'hit-2', 'hit-3', 'hit-4', 'hit-5', 'hit-6', 'hit-7']
/** 動きごとの録音。一つでも読めなければ、その素材だけを候補から外す */
const SLIMES = Object.entries(import.meta.glob<string>('../assets/audio/*-?.wav', { query: '?url', import: 'default', eager: true }))
  .map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1, -4), url] as const).filter(([n]) => /^(hit|stick|bubble|rub|snap|crush|pop|lift|ooze)-/.test(n))
/** 動きごとの候補。そっと離れるときは短い粘りだけを使う */
const FINE = {
  stickLight: ['stick-1', 'stick-2', 'stick-3', 'stick-4'], stick: ['stick-5', 'stick-6', 'stick-2', 'stick-4'],
  bubble: ['bubble-1', 'bubble-2', 'bubble-3', 'bubble-4'], crush: ['crush-1', 'crush-2', 'crush-3', 'crush-4'],
  rub: ['rub-1', 'rub-2', 'rub-3', 'rub-4'], snap: ['snap-1', 'snap-2', 'snap-3', 'snap-4'],
} as const
type Fine = keyof typeof FINE
const LOW = 4   // いちばん重い着地。遅く重ねて重みに使う
/** 強さごとに使う実音 [素材, 音量差をならす係数] */
type Take = readonly [index: number, trim: number]
const LIGHT: readonly Take[] = [[0, 1.0], [1, 1.35]], MID: readonly Take[] = [[2, 1.12], [0, 1.1], [3, 0.92]]
const FULL: readonly Take[] = [[4, 0.66], [3, 0.92], [0, 1.42]], HEAVY: readonly Take[] = [[4, 0.66], [3, 0.92]]
const LOW_TRIM = 0.66

export type Listener = (point: readonly [number, number, number]) => { pan: number; depth: number }
type Ctx = BaseAudioContext

/** 強さ 0..1。接近速度を主に、質量と面積を補助にする */
export function strength(approach: number, mass: number, area: number): number {
  const v = Math.max(0, approach - AUDIO.minApproach) / 13
  return Math.min(1, Math.pow(v, 0.85) * (0.62 + 0.13 * Math.min(4, mass)) * (0.86 + 0.14 * Math.min(1.5, area)))
}

/** 強さから音量へ。低い落下と高い落下の差が、目を閉じても残る傾きにする */
const loudness = (power: number): number => 0.045 + 0.955 * Math.pow(power, 1.02)
/** 押し返しの手ごたえ 0..1。そっと置いたときは膨らませない */
const firmness = (power: number): number => {
  const t = Math.max(0, Math.min(1, (power - AUDIO.firmFrom) / (AUDIO.firmTo - AUDIO.firmFrom)))
  return t * t * (3 - 2 * t)
}

/** 着地一回の音。触れるより前に、物理の刻みの上で一度だけ決める。先回りの長さによらず同じものが鳴る */
type Plan = {
  /** 一度落ち着いた塊の、落ち直し */
  again: boolean
  body: BlobId; k: Contact; at: number; power: number; roll: Roll
  voice: Voice | null
  /** すぐ隣の、もっと強い着地に任せて鳴らさない */
  mute: boolean
  /** 鳴らすときに引く、いちばん弱い声 */
  yields: Voice | null
  /** 着く間際に横や角で触れた、いちばん強い接触。支えの面に触れないまま終わったときだけ、着地の代わりにする */
  brush: Contact | null
  /** もう着地として数えた。同じ着地の残りの接触をまとめるため、少しの間だけ残す */
  met: boolean
  /** 鳴り始めた後で時計ごと止められ、声を失った。続きから鳴らし直さない */
  spent: AudioStat | null
}
type Roll = { jitter: number; take: number; trim: number; grain: number }

type Voice = {
  /** struck は触れた瞬間の、物理の時刻。近い接触をまとめる判定に使う */
  id: number; born: number; struck: number; power: number; f0: number; last: number
  body: GainNode; oscs: OscillatorNode[]; srcs: AudioBufferSourceNode[]; squish: GainNode; squishTone: BiquadFilterNode
  pan: StereoPannerNode; far: BiquadFilterNode; out: GainNode
  point: readonly [number, number, number]
  peak: number; prev: number; rebounded: boolean; closing: boolean
  /** 押し返しのあと、もう一度沈んだときの底。次に戻るときの小さな離れ際に使う */
  dip: number; swung: boolean
  /** 先に予約した声が待っている相手。実際の接触が来たら外す */
  awaits?: BlobId
  /** ゼリー同士が新しく触れた声。最初に離れるときだけ粘りを足す */
  fresh: boolean
  /** 一度落ち着いた塊の落ち直しか、触れた足の広さ */
  back: boolean; area: number; pair: Contact['pair']
  stat: AudioStat
}
/** 途中で引ける、鳴らしっぱなしの音。from は鳴り始め。溶ける音は、どの波のものかを覚えておく */
type Loose = { src: AudioBufferSourceNode; gain: GainNode; from: number; end: number; wave?: Wave; fading?: boolean; stat?: IdleStat }
/**
 * 1回の消去で鳴らす溶ける音。予約から画面の消去までをまたいで持ち、途中で止めても1波に1回だけ、同じ素材で鳴らす。
 * set は予約したか鳴らした(時計が止まっている間に過ぎて、もう鳴らさないものも含む)、shown は画面でもう消えた。
 */
type Wave = { key: number; layers: number; take?: number; set: boolean; shown: boolean; seeds: readonly number[]; stat?: MeltStat }

/**
 * contactSec は物理の時計での接触、ctxSec は鳴らし始め。
 * 先に予約した声は foretold に予想の接触時刻が残り、本当に触れたときに id・contactSec・actual(実際の強さ)が入る。
 * 触れなかった予約は、id が負のまま contactSec と actual が空で残る。鳴り始める前に取り消した予約には、その時刻が cut に入る。
 */
export type AudioStat = { id: number; contactSec: number | undefined; ctxSec: number; power: number; takes: number; mass: number; peels?: number; stick?: number; foretold?: number; actual?: number; name?: string; detail?: string; cut?: number }
/** 着地に足した細部と、触れ続けた面の動きの記録。sec は物理の時計 */
export type FineStat = { kind: string; name: string; sec: number; ctxSec: number; level: number; pair: readonly (BlobId | 'floor' | 'wall')[] }
/** 置いていない間の小さな音の記録。途中で引いたものには、その時刻が cut に入る */
export type IdleStat = { name: string; sec: number; ctxSec: number; level: number; spot: string; second: boolean; cut?: number }
/** 層が溶ける音の記録。take は素材の番号で、-1 は以前の消去音で代えたもの。鳴り始める前に取り消した予約には、その時刻が cut に入る */
export type MeltStat = { wave: number; ctxSec: number; layers: number; take: number; cut?: number }

/** 接触の記録だけを入力にして鳴らす。入力操作や描画フレームからは鳴らさない。 */
export class JellyAudio {
  ctx: Ctx | null = null
  ready = false
  failed = false
  volume = 0.8
  muted = false
  /** 直近の発音。検証画面と試験で使う */
  stats: AudioStat[] = []
  melts: MeltStat[] = []
  fines: FineStat[] = []
  idles: IdleStat[] = []
  /** 開発用: 置いていない間の小さな音だけを切る。切ったときは、鳴っている分も予定もすぐ捨てる */
  get hushed(): boolean { return this.hushing }
  set hushed(on: boolean) { this.hushing = on; if (on) this.dropIdle() }
  private hushing = false
  /** 開発用: すべてを以前の音に戻す */
  classic = false
  private bank = new Map<string, AudioBuffer>()
  private plans: Plan[] = []
  /** 物理の時計での「いま」 */
  private sec = 0
  /** 新しい鳴り分けだけの乱数。遊びの抽選にも、溶ける音の並びにも触れない */
  private fineSeed = 60493
  /** 直前の2つを避けるための記憶。強さの段をまたいで共通 */
  private recent: Record<string, (string | number)[]> = {}
  /** 引き離された塊と、その時刻 */
  private torn = new Map<BlobId, number>()
  private last = { melt: -9, rub: -9, snap: -9, part: -9 }
  /** 着地の音を途中で失った接触。離れるまで、もう鳴らさない */
  private silent = new Set<number>()
  private buf: AudioBuffer[] = []
  private peels: AudioBuffer[] = []
  private pours: AudioBuffer[] = []
  private sticks: AudioBuffer[] = []
  private master!: GainNode
  /** 曲の出口。全体の音量とミュートだけを受け、効果音をまとめる回路も、master の一時的な開け閉めも通さない */
  private tunes!: GainNode
  readonly bgm = new Bgm(() => (this.ctx ? { ctx: this.ctx, node: this.tunes } : null))
  private bus!: GainNode
  private room!: GainNode
  private impulse!: AudioBuffer
  private echo: ConvolverNode | null = null
  private grainBuf!: AudioBuffer
  private voices = new Map<number, Voice>()
  /** 直前の実音。弱い跳ね返りが、強い着地の記憶を上書きしないよう分ける */
  private lastTake = { main: -1, faint: -1, peel: -1 }
  private suspended = false
  private seed = 9176
  /** 足した音だけの乱数。着地音の並びには触れない */
  private extraSeed = 4177
  private lastMelt = -1
  private wave: Wave | null = null
  private pouring: Loose[] = []
  private sticking: Loose[] = []
  /** 置いていない間の小さな音。ほかの音とは別に持ち、これだけを引ける */
  private idling: Loose[] = []
  private readonly idle = new Idle()
  private aside!: GainNode
  /** 溶ける音が前に出ている間。粘りは重ねない */
  private meltFrom = -9
  /** 引いている途中で、まだ繋がっている声 */
  private leaving = new Set<Voice>()
  /** 音の時計が最後に進んだときの、音声時刻と実時刻(ms)。cut は、そのあと止まったと見て音を捨てたか */
  private clock = { at: -1, seen: 0, cut: false }
  /** アプリが時計を起こすよう頼み、まだ動き出したのを見ていない */
  private waking = false

  constructor(private listen: Listener) {}

  private rnd(): number { this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0; return this.seed / 4294967296 }
  private extra(): number { this.extraSeed = (Math.imul(this.extraSeed, 1664525) + 1013904223) >>> 0; return this.extraSeed / 4294967296 }
  private fine(): number { this.fineSeed = (Math.imul(this.fineSeed, 1664525) + 1013904223) >>> 0; return this.fineSeed / 4294967296 }
  /** 直前の2つを避けて選ぶ。乱数は、候補の数によらず必ず1回だけ進める */
  private pick<T>(group: string, from: readonly T[], name: (t: T) => string | number): T | undefined {
    const u = this.fine(), old = (this.recent[group] ??= [])
    const pool = from.filter(t => !old.includes(name(t))), all = pool.length ? pool : from.filter(t => name(t) !== old.at(-1)), t = (all.length ? all : from)[Math.floor(u * (all.length || from.length))]
    if (t !== undefined) { old.push(name(t)); if (old.length > 2) old.shift() }
    return t
  }

  /** 最初の操作の中で呼ぶ。失敗しても遊びは続けられ、次の操作でやり直せる。 */
  /** 出力を開く。音は、触れられて start が呼ばれるまで止めておく */
  private open(): AudioContext {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const live = new AC({ latencyHint: 'interactive' })
      this.ctx = live
      this.wire(live)
    }
    return this.ctx as AudioContext
  }

  async start(): Promise<boolean> {
    try {
      // 先に用意した出力の停止と入れ違いにならないよう、状態を見ずに再開を頼む
      this.open()
      await this.rouse()
      if (!this.ready) await this.load()
      else if (!this.pours.length) void this.more(this.ctx!)
      if (this.ready) void this.slimes(this.ctx!)
      this.failed = false
      return true
    } catch (err) {
      console.warn('音声を準備できませんでした', err)
      this.failed = true
      return false
    }
  }

  /** 検証用: 書き出し用の文脈で同じ発音経路を使う */
  async attach(ctx: OfflineAudioContext): Promise<void> { this.ctx = ctx; this.wire(ctx); await this.load(); await Promise.all([this.adding, this.gathering]) }

  private loading: Promise<void> | null = null
  /** 素材の取得と復号を、最初に触れられる前に済ませる。失敗したら次の load でやり直す */
  async prepare(): Promise<void> {
    try {
      await this.fetch(new OfflineAudioContext(1, 1, 48000))
      if (!this.ctx) { const live = this.open(); if (live.state === 'running') void live.suspend() }
    } catch { /* 触れたときに再試行し、そこで知らせる */ }
  }
  private async load(): Promise<void> {
    await this.fetch(this.ctx!)
    this.ready = true
  }
  private fetch(ctx: Ctx): Promise<void> {
    return (this.loading ??= this.decode(ctx).catch(e => { this.loading = null; throw e }))
  }
  private async decode(ctx: Ctx): Promise<void> {
    void this.more(ctx); void this.slimes(ctx)
    ;[this.buf, this.peels] = await Promise.all([this.get(ctx, HITS), this.get(ctx, PEELS)])
    this.grainBuf = this.stickyGrain(ctx)
  }
  private get(ctx: Ctx, urls: readonly string[]): Promise<AudioBuffer[]> {
    return Promise.all(urls.map(async u => {
      const r = await fetch(u)
      if (!r.ok) throw new Error(`${u} ${r.status}`)
      return ctx.decodeAudioData(await r.arrayBuffer())
    }))
  }
  private adding: Promise<void> | null = null
  private tries = 0
  /** 溶ける音と粘り。着地音の準備を待たせず、失敗しても以前の消去音で続ける。数回だけ取り直す */
  private more(ctx: Ctx): Promise<void> {
    if (this.adding || this.tries >= 3) return this.adding ?? Promise.resolve()
    this.tries++
    return (this.adding = Promise.all([this.get(ctx, MELTS), this.get(ctx, STICKS)]).then(([m, s]) => { this.pours = m; this.sticks = s })
      .catch(e => { this.adding = null; console.warn('溶ける音を準備できないので、以前の消去音で続けます', e) }))
  }

  private gathering: Promise<void> | null = null
  private asks = 0
  /** 動きごとの録音。着地の準備を待たせず、読めたものから使う。足りなければ以前の実音で鳴らす */
  private slimes(ctx: Ctx): Promise<void> {
    const miss = SLIMES.filter(([n]) => !this.bank.has(n))
    if (this.gathering || !miss.length || this.asks >= 3) return this.gathering ?? Promise.resolve()
    this.asks++
    return (this.gathering = Promise.all(miss.map(([n, u]) => this.get(ctx, [u]).then(([b]) => { this.bank.set(n, b!) }).catch(() => false)))
      .then(r => { this.gathering = null; if (r.includes(false)) console.warn('読めない音があるので、残りの音で続けます') }))
  }

  private wire(ctx: Ctx): void {
    this.master = ctx.createGain()
    this.master.gain.value = this.level()
    this.tunes = ctx.createGain()
    this.tunes.gain.value = this.level()
    this.tunes.connect(ctx.destination)
    // 刺さる帯域を少し丸め、最後にピークだけを抑える
    const tame = ctx.createBiquadFilter()
    tame.type = 'highshelf'; tame.frequency.value = 6500; tame.gain.value = -2.5
    const dc = ctx.createBiquadFilter()
    dc.type = 'highpass'; dc.frequency.value = 34; dc.Q.value = 0.5
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -11; comp.knee.value = 9; comp.ratio.value = 7; comp.attack.value = 0.002; comp.release.value = 0.16
    const clip = ctx.createWaveShaper()
    const curve = new Float32Array(2049)
    for (let i = 0; i < curve.length; i++) { const x = (i / 1024 - 1) * 1.0; curve[i] = Math.abs(x) < 0.7 ? x : Math.sign(x) * (0.7 + 0.22 * Math.tanh((Math.abs(x) - 0.7) / 0.22)) }
    clip.curve = curve
    this.bus = ctx.createGain()
    this.bus.connect(tame).connect(dc).connect(comp).connect(clip).connect(this.master).connect(ctx.destination)
    // 小さく柔らかい部屋。耳元の近さを残すため、ごく短く、暗く
    this.impulse = this.roomImpulse(ctx)
    this.room = ctx.createGain()
    this.room.gain.value = 0.20
    this.aside = ctx.createGain()
    this.aside.connect(this.bus)
    this.air()
  }
  /** 部屋の響きを空にする。響きの途中で時計が止まると、動き出したときに続きが鳴るため、作り直す */
  private air(): void {
    this.room.disconnect(); this.echo?.disconnect()
    this.echo = this.ctx!.createConvolver()
    this.echo.buffer = this.impulse
    this.room.connect(this.echo).connect(this.bus)
  }

  private roomImpulse(ctx: Ctx): AudioBuffer {
    const n = Math.floor(ctx.sampleRate * 0.34), im = ctx.createBuffer(2, n, ctx.sampleRate)
    for (let ch = 0; ch < 2; ch++) {
      const x = im.getChannelData(ch)
      let lp = 0
      for (let i = 0; i < n; i++) {
        const t = i / ctx.sampleRate
        const k = 0.05 + 0.25 * Math.exp(-t * 22)
        lp += ((this.rnd() * 2 - 1) - lp) * k
        x[i] = t < 0.006 ? 0 : lp * Math.exp(-t * 17) * 0.7
      }
    }
    return im
  }

  /** 濡れた面が押し合うときの微かな粒。録れている離れ際を短くちぎり、不規則に並べ直す */
  private stickyGrain(ctx: Ctx): AudioBuffer {
    const sr = ctx.sampleRate, n = Math.floor(sr * 2.4), b = ctx.createBuffer(1, n, sr), x = b.getChannelData(0)
    const src = this.peels.map(p => p.getChannelData(0))
    let at = 0
    while (at < n) {
      at += Math.floor(sr * (0.004 + 0.03 * this.rnd() ** 2))
      const s = src[Math.floor(this.rnd() * src.length)]!, rate = 0.55 + 0.6 * this.rnd()
      const len = Math.floor(sr * (0.008 + 0.022 * this.rnd())), amp = 0.25 + 0.75 * this.rnd() ** 2
      const from = this.rnd() * Math.max(1, s.length - len * rate - 2)
      for (let i = 0; i < len; i++) {
        const u = from + i * rate, k = Math.floor(u), w = Math.sin((Math.PI * i) / len) ** 2
        // 継ぎ目なく回るよう、末尾からはみ出した粒は先頭へ回す
        x[(at + i) % n]! += (s[k]! + (s[k + 1]! - s[k]!) * (u - k)) * w * amp
      }
    }
    return b
  }

  private level(): number { return this.muted || this.suspended ? 0 : this.volume ** 1.6 * AUDIO.master }
  private applyLevel(sec = 0.03): void {
    if (!this.ctx) return
    for (const { gain } of [this.master, this.tunes]) { gain.cancelScheduledValues(this.ctx.currentTime); gain.setTargetAtTime(this.level(), this.ctx.currentTime, sec) }
  }
  setVolume(v: number): void { this.volume = v; this.applyLevel() }
  setMuted(m: boolean): void { this.muted = m; this.applyLevel() }

  /** 止まっている音の時計を起こす。動き出すまでは少し掛かる */
  private rouse(): Promise<void> {
    // 待つ間に何度押されても、待つ時間は延ばさない。延ばすと、その間の音が溜まり続ける
    if (!this.waking) this.clock = { at: this.now, seen: performance.now(), cut: false }
    this.waking = true
    return (this.ctx as AudioContext | null)?.resume() ?? Promise.resolve()
  }
  /** 端末の割り込みなど、アプリの外の都合も含めて、時計が止まっているか。書き出し用の文脈は、時刻を呼ぶ側が渡すので当てはまらない */
  private get stopped(): boolean { return !!this.ctx && !('startRendering' in this.ctx) && this.ctx.state !== 'running' }
  /**
   * いま音を作ってよいか。遊びが進んでいるのに時計だけが止まっている間に作ると、動き出した瞬間に全部重なって鳴る。
   * そのときは溜まった音を捨てて断る。アプリが起こした直後だけは、起きた瞬間に鳴るよう短く待つ。
   */
  private live(): boolean {
    const ctx = this.ctx
    if (!ctx || !this.ready || this.suspended) return false
    if ('startRendering' in ctx) return true
    const t = performance.now()
    if (ctx.currentTime !== this.clock.at) {
      this.clock = { at: ctx.currentTime, seen: t, cut: false }
      // state の表示は、実際に動き出すより遅れることがある
      if (!this.stopped) this.waking = false
      return true
    }
    if (t - this.clock.seen < AUDIO.wakeWait * 1000 && (this.waking || !this.stopped)) return true
    this.waking = false
    if (!this.clock.cut) { this.clock.cut = true; this.cut(true) }
    return false
  }

  private halting = 0
  /** 短くフェードして止める。鳴っていた音は捨て、復帰時にまとめて鳴らさない */
  pause(): void {
    if (this.suspended) return
    this.suspended = true
    this.bgm.rest()
    this.idle.clear(); this.still(0.02)
    if (this.stopped) this.cut(false)
    else {
      this.hush()
      // まだ鳴り始めていない着地は取り消し、再開後に残り時間から入れ直す。鳴り始めた声は、出口を絞ったまま時計と一緒に止める
      for (const p of this.plans) if (p.voice && p.voice.stat.ctxSec > this.now) this.retract(p)
    }
    this.applyLevel(0.025)
    const live = this.ctx as AudioContext | null
    this.halting = window.setTimeout(() => { this.quiet(true); void live?.suspend() }, 140)
  }
  resume(): void {
    if (!this.suspended) return
    this.suspended = false
    window.clearTimeout(this.halting)
    this.waking = false
    void this.rouse()
    this.applyLevel(0.04)
    // 画面ではもう消えたのに鳴り始める前だった音は、ここで続ける。消える前のものは、残り時間から予約し直される
    if (this.wave?.shown && !this.wave.set) this.play(this.wave, this.now)
  }
  /** 場面を替える。止めた波を次の遊びへ持ち越さない */
  reset(): void {
    this.quiet(); this.wave = null
    this.idle.clear()
    this.plans = []; this.torn.clear(); this.silent.clear(); this.last = { melt: -9, rub: -9, snap: -9, part: -9 }
  }
  /** wait なら、着地の途中で鳴り始めている声だけは、再開後の接触に引き継ぐために残す */
  private quiet(wait = false): void {
    if (this.stopped) { this.cut(false); return }
    const keep = new Set(wait ? this.plans.map(p => p.voice) : [])
    for (const [id, v] of this.voices) if (!keep.has(v)) { this.close(v, 0.02); this.voices.delete(id) }
    if (!wait) this.unplan()
    if (!this.ctx) return
    this.hush(); this.fade(this.sticking, 0.02, this.now); this.still(0.02)
  }
  /** 溶ける音を止める。鳴り始める前なら予約ごと取り消し、鳴り始めていれば短く引いて、鳴らし終えたことにする */
  private hush(): void {
    const now = this.now, w = this.wave
    for (const l of [...this.pouring]) if (l.from >= now) this.recall(l, false)
    this.fade(this.pouring, 0.02, now)
    if (w?.set && w.take! >= 0) this.lastMelt = w.take!
    this.meltFrom = -9
  }
  /**
   * 時計が止まっているときの止め方。引く時間を取ると、動き出したときにその分だけ鳴るので、繋ぎごと外す。
   * late なら、画面でもう消えたのに鳴れなかった波は間に合わなかったものとし、動き出しても鳴らさない。
   */
  private cut(late: boolean): void {
    for (const v of [...this.voices.values(), ...this.leaving]) this.unplug(v)
    this.voices.clear(); this.unplan()
    for (const l of [...this.pouring]) this.recall(l, late)
    for (const l of [...this.sticking]) this.pull(this.sticking, l)
    for (const l of [...this.idling]) this.pull(this.idling, l)
    this.idle.clear()
    this.air()
    // 断ち切った音の揺り戻しが収まるまで出口を閉じ、動き出してから短く開く
    const g = this.master.gain, now = this.now
    g.cancelScheduledValues(now); g.setValueAtTime(0, now); g.setTargetAtTime(this.level(), now + 0.06, 0.02)
    const w = this.wave
    if (late && w?.shown) w.set = true
    if (w?.set && w.take! >= 0) this.lastMelt = w.take!
    this.meltFrom = -9
  }
  /** 溶ける音をすぐ外す。鳴り始める前だったなら、取り消した時刻を残し、その波をまだ鳴らしていないことにする */
  private recall(l: Loose, late: boolean): void {
    this.pull(this.pouring, l)
    const w = l.wave
    if (!w?.stat || l.from < this.now) return
    w.stat.cut = this.now
    w.set = late && w.shown
  }
  private pull(list: Loose[], l: Loose): void {
    l.src.onended = null
    l.src.stop(); l.gain.disconnect()
    list.splice(list.indexOf(l), 1)
  }

  /** 接触の記録を音にする。at は音声クロックでの「いま」 */
  feed(events: readonly Contact[], at?: number): void {
    if (!this.live()) return
    const now = at ?? this.now
    if (!this.classic) { this.hear(events, now); return }
    for (const k of events) {
      if (k.phase === 'begin') { if (!this.adopt(k, now)) this.begin(k, now) }
      else {
        const v = this.voices.get(k.id)
        if (!v) { if (k.phase === 'persist' && k.approach > 2.2 && k.compression > 0.02) this.begin(k, now); continue }
        if (k.phase === 'end') { this.release(v, now); continue }
        this.follow(v, k, now)
      }
    }
    // 予約したのに触れなかった声は静かに引く
    for (const v of this.voices.values()) if (v.awaits !== undefined && now - v.born > 0.1) { this.close(v, 0.05, now); this.voices.delete(v.id) }
    for (const v of this.voices.values()) if (now - v.last > 0.5 || now - v.born > 1.6) { this.close(v, 0.12, now); this.voices.delete(v.id) }
  }

  /**
   * 出力までの遅れが絵より大きい分だけ、見えている着地を早く予約する。
   * 音が絵を追い越さないよう、少し残して差し引く。
   */
  leadSec(frameSec: number): number {
    return Math.max(0, Math.min(AUDIO.maxLead, this.latencyMs / 1000 - AUDIO.stepLag - 1.5 * frameSec - AUDIO.leadMargin))
  }

  expect(landings: readonly Landing[], lead: number): void {
    if (!this.live()) return
    for (const l of landings) {
      const hit = this.now + l.inSec
      this.begin(l.contact, Math.max(this.now, hit - lead), hit, l.body)
    }
  }

  // --- 新しい鳴り分け。選ぶのは物理の刻みの上だけで、描画の間隔にも先回りの長さにもよらない ---

  /** 声が外れた予定を、まだ鳴っていないものと、もう鳴り始めていたものに分ける */
  private unplan(): void {
    for (const p of this.plans) {
      if (p.voice) { if (p.voice.stat.ctxSec > this.now) p.voice.stat.cut = this.now; else p.spent = p.voice.stat }
      p.voice = p.yields = null
    }
  }
  /** 鳴り始める前の予約を、なかったことにする */
  private retract(p: Plan): void {
    const v = p.voice!
    v.stat.cut = this.now
    this.unplug(v); this.voices.delete(v.id)
    p.voice = p.yields = null
  }

  /** 物理の1刻みごとに、接触より先に呼ぶ。もうすぐ着く落下の音を決めておく */
  plan(landings: readonly Landing[], sec: number): void {
    this.sec = sec
    if (!this.live()) { this.plans = []; return }
    for (const { body, contact: k, again } of landings) {
      const power = strength(k.approach, k.mass, k.area) * SLIME.foresight, roll = this.roll(power), at = k.timeSec
      const p: Plan = { body, k, at, power, again, roll, voice: null, mute: false, yields: null, brush: null, met: false, spent: null }
      if (p.power <= 0.012) continue
      const near = (q: Contact['point']): number => Math.hypot(q[0] - k.point[0], q[1] - k.point[1], q[2] - k.point[2])
      // ほぼ同時に隣り合って着くものは、一つの動作にまとめる
      for (const q of this.plans) if (!q.mute && !q.met && Math.abs(q.at - at) < 0.03 && near(q.k.point) < 2.2) {
        if (q.power >= p.power) { p.mute = true; continue }
        q.mute = true
        if (q.voice) { this.close(q.voice, 0.02, this.now); this.voices.delete(q.voice.id); q.voice = null }
      }
      const now = [...this.voices.values()].filter(v => !v.closing && v.awaits === undefined && v.power > 0.1 && at - v.struck < 0.3), soon = this.plans.filter(q => !q.mute && !q.met && q.power > 0.1 && Math.abs(at - q.at) < 0.3)
      if (now.length + soon.length >= AUDIO.maxStrong) {
        const weak = now.sort((a, b) => a.power - b.power)[0]
        if (weak && weak.power <= p.power && soon.every(q => q.power >= weak.power)) p.yields = weak
        else if (soon.every(q => q.power >= p.power)) p.mute = true
      }
      this.plans.push(p)
    }
  }

  /** 出力の遅れの分だけ早く、決めてある着地を鳴らし始める。描画ごとに呼んでよい */
  lead(lead: number, reach: number): void {
    if (!this.plans.length || !this.live()) return
    for (const p of this.plans) if (!p.mute && !p.voice && !p.spent && p.at - this.sec <= reach) {
      this.launch(p, Math.max(this.now, this.now + p.at - this.sec - lead))
    }
  }
  private launch(p: Plan, now: number): Voice {
    if (p.yields) { this.close(p.yields, 0.05, now); this.voices.delete(p.yields.id) }
    return (p.voice = this.strike(p.k, p.power, p.roll, now, p.at, false, p.body))
  }

  private roll(power: number, group = 'hit'): Roll {
    const pool = (power > 0.82 ? SLIME.heavy : power > 0.52 ? SLIME.full : power > 0.36 ? SLIME.mid : SLIME.light).filter(([n]) => NAMES.indexOf(n) < HITS.length || this.bank.has(n))
    const jitter = 1 + (this.fine() * 2 - 1) * AUDIO.rateJitter, [name, trim] = this.pick<HitTake>(group, pool, t => t[0])!
    return { jitter, take: NAMES.indexOf(name), trim, grain: this.fine() * 2 }
  }

  private hear(events: readonly Contact[], now: number): void {
    for (const k of events) this.sec = Math.max(this.sec, k.timeSec)
    for (const k of events) {
      const v = this.voices.get(k.id)
      if (k.phase === 'end') { if (v) this.release(v, now); this.silent.delete(k.id); continue }
      if (this.silent.has(k.id)) continue
      if (this.join(k, now)) continue
      if (k.phase === 'begin' || (!v && k.approach > 2.2 && k.compression > 0.02)) this.meet(k, now)
      else if (v) this.follow(v, k, now)
    }
    // 支えの面に触れないまま着く時刻を過ぎたら、横や角で受け止められたとみなす
    for (const p of this.plans) if (p.brush && !p.met && !p.mute && this.sec > p.at + SLIME.both) this.settle(p, p.brush, now)
    // 着くはずの時刻を過ぎても触れなかった予定は、静かに引く
    for (const p of [...this.plans]) if (this.sec > p.at + SLIME.adopt) { this.plans.splice(this.plans.indexOf(p), 1); if (p.voice && !p.met) { this.close(p.voice, 0.05, now); this.voices.delete(p.voice.id) } }
    for (const v of this.voices.values()) if (v.awaits === undefined && (this.sec - v.last > 0.5 || this.sec - v.born > 1.6)) { this.close(v, 0.12, now); this.voices.delete(v.id) }
    for (const [id, t] of this.torn) if (this.sec - t > SLIME.apart) this.torn.delete(id)
  }

  /** 実際の接触が、決めてあった着地なら引き継ぐ。時刻と相手に加え、下から支える面であるものだけを同じ出来事とみなす */
  private join(k: Contact, now: number): boolean {
    for (const p of this.plans) {
      if ((k.pair[0] !== p.body && k.pair[1] !== p.body) || Math.abs(k.timeSec - p.at) > SLIME.adopt) continue
      const other = k.pair[0] === p.body ? k.pair[1] : k.pair[0], mate = p.k.pair[1]
      // 法線は二つめから一つめへ向く。落ちてきた塊から見て上向きなら、支えの面
      if (k.pair[1] === 'wall' || (k.pair[0] === p.body ? k.normal[1] : -k.normal[1]) < 0.6) continue
      // 二つの支えへほぼ同時に着くときは、先に触れた方で引き継ぐ
      if (other !== mate && Math.abs(k.timeSec - p.at) > SLIME.both) continue
      const s = strength(k.approach, k.mass, k.area)
      if (s < p.power * 0.3) { if (k.phase === 'begin' && k.timeSec < p.at - 0.012) return true; if (k.phase === 'persist') continue }
      this.plans.splice(this.plans.indexOf(p), 1)
      const old = this.voices.get(k.id)
      if (old && old !== p.voice) { this.close(old, 0.02, now); this.voices.delete(k.id) }
      if (!p.mute) this.settle(p, k, now)
      return true
    }
    return false
  }
  /** 予定した着地が、この接触として起きた。まだ鳴らしていなければここで鳴らし、以後はこの接触を追う */
  private settle(p: Plan, k: Contact, now: number): void {
    const hit = { id: k.id, contactSec: k.timeSec, actual: strength(k.approach, k.mass, k.area) }
    p.met = true
    if (p.spent) { Object.assign(p.spent, hit); this.silent.add(k.id); return }
    const v = p.voice ?? this.launch(p, now)
    this.voices.delete(v.id)
    v.id = k.id; v.awaits = undefined; v.point = k.point; v.struck = v.born = v.last = k.timeSec; v.pair = k.pair
    v.fresh = typeof k.pair[1] === 'number'; v.back = p.again
    this.voices.set(k.id, v)
    Object.assign(v.stat, hit)
  }

  /** 決めてあった着地ではない接触。押されて隣に触れた、揺れて触れ直した、など */
  private meet(k: Contact, now: number): void {
    const full = strength(k.approach, k.mass, k.area) * (k.pair[1] === 'wall' ? 0.5 : 1), t = k.timeSec
    if (full <= 0.012) return
    const near = (q: Contact['point']): number => Math.hypot(q[0] - k.point[0], q[1] - k.point[1], q[2] - k.point[2])
    // 着く間際に同じ塊が角や隣へ触れたのも、支えの塊が一緒に小さく揺れたのも、その着地の一部。関わりのない塊どうしの音は残す
    for (const p of this.plans) if (!p.mute && p.at - t < SLIME.graze) {
      if (k.pair.includes(p.body)) { if (Math.abs(t - p.at) <= SLIME.adopt && k.pair[1] !== 'wall' && (!p.brush || k.approach > p.brush.approach)) p.brush = k; return }
      if (typeof p.k.pair[1] === 'number' && k.pair.includes(p.k.pair[1]) && full < p.power * 0.5 && near(p.k.point) < 2.2) return
    }
    let again = false
    const live = [...this.voices.values()].filter(v => !v.closing && v.awaits === undefined)
    for (const v of live) {
      const gap = t - v.struck, d = near(v.point)
      if (gap < (k.phase === 'begin' ? 0.03 : 0.09) && d < 2.2 && v.power >= full * 0.5) return
      if (gap < 0.45 && d < 1.6 && v.power >= full * 0.6) again = true
    }
    const power = full * (again ? 0.42 : 1), strong = live.filter(v => v.power > 0.1 && t - v.struck < 0.3)
    if (strong.length >= AUDIO.maxStrong) {
      const weak = strong.sort((a, b) => a.power - b.power)[0]!
      if (weak.power > power) return
      this.close(weak, 0.05, now); this.voices.delete(weak.id)
    }
    this.strike(k, power, this.roll(power, power > 0.12 ? 'hit' : 'faint'), now, t, again)
  }

  /** 溶ける音が前に出ている間か */
  private get melting(): boolean { return this.sec - this.last.melt < SLIME.meltQuiet }

  /**
   * 押された面が戻り始めたとき、動きに合う細部を多くて一つだけ足す。何も足さない回も残す。
   * 鳴らせない場面でも乱数は同じだけ進め、後の並びを変えない
   */
  private detail(v: Voice, firm: number, now: number): void {
    if (!v.fresh) return
    const u = this.fine(), late = this.fine(), wide = v.area >= SLIME.crushArea
    const tear = v.pair.map(id => (typeof id === 'number' ? this.sec - (this.torn.get(id) ?? -99) : 99)), back = (v.back || Math.min(...tear) < 90) && wide && v.power > SLIME.crushPower
    let kind: 'none' | 'stick' | 'peel' | 'bubble' | 'crush' = 'none'
    if (back && u < SLIME.crushOdds) kind = 'crush'
    else {
      // 同じ細部が続かないよう、直前のものは選ばれにくくする
      const names = ['none', 'stick', 'peel', 'bubble'] as const, before = this.recent.detail?.at(-1), odds = (firm < 0.05 ? SLIME.soft : wide ? SLIME.wide : SLIME.firm).map((w, i) => (i && names[i] === before ? w * 0.4 : w))
      let x = (back ? (u - SLIME.crushOdds) / (1 - SLIME.crushOdds) : u) * odds.reduce((s, w) => s + w, 0)
      for (const [i, w] of odds.entries()) { kind = names[i]!; if ((x -= w) < 0) break }
    }
    this.recent.detail = [kind]
    const peel = this.pick('peel', this.peels.map((_, i) => i), i => i)!, name = kind === 'none' || kind === 'peel' ? null : this.choose(kind === 'stick' && firm < 0.35 ? 'stickLight' : kind)
    // 一つの動作では、いちばん強い声だけが細部を持つ
    for (const o of this.voices.values()) if (o !== v && !o.closing && o.awaits === undefined && Math.abs(o.struck - v.struck) < 0.12 && (o.power > v.power || o.stat.detail)) return
    // いま糸を引いている塊なら、その一音に任せる
    if (kind === 'none' || this.melting || (!back && Math.min(...tear) < SLIME.tear)) return
    const amp = Math.pow(loudness(v.power), 0.75)
    if (kind === 'peel') { this.part(v, peel, (late * 2 - 1) * 0.06, 0.42 + 0.58 * firm, now); this.note('peel', `peel${peel + 1}`, now, AUDIO.peel * (0.42 + 0.58 * firm) * amp, v.pair) }
    else {
      if (!name) return
      const level = kind === 'stick' ? SLIME.stickLight + (SLIME.stick - SLIME.stickLight) * firm : SLIME[kind] * amp
      this.sound(kind, name, level, now + (kind === 'bubble' ? late * SLIME.bubbleLate : 0), 1 + (late * 2 - 1) * 0.04, v.out, v.pair)
    }
    v.stat.detail = kind === 'peel' ? `peel${peel + 1}` : name!
  }
  private choose(kind: Fine): string | undefined { return this.pick(kind.replace('Light', ''), FINE[kind].filter(n => this.bank.has(n)), n => n) }

  /** 触れ続けた面の動きを音にする。物理の1刻みごとに、接触の後で呼ぶ */
  touch(events: readonly BondEvent[], at?: number): void {
    if (!events.length || this.classic || !this.live()) return
    const now = at ?? this.now, { last } = this
    for (const e of events) {
      const kind = e.kind === 'slip' ? 'rub' : e.kind
      if (kind !== 'rub') for (const id of e.pair) this.torn.set(id, this.sec)
      if (kind !== 'rub' && e.strength < SLIME.bond) continue
      if (this.sec - last[kind] < (kind === 'rub' ? SLIME.rubGap : SLIME.snapGap)) continue
      // 着地に伴うずれや伸びは、その着地の一部。主音と溶ける音の前にも割り込まない
      const [after, before] = kind === 'snap' ? [0.04, 0.012] : [SLIME.settle, 0.1]
      const landing = [...this.voices.values()].some(v => !v.closing && v.awaits === undefined && v.power > 0.1 && this.sec - v.struck < after) || this.plans.some(p => !p.mute && p.at - this.sec < before)
      const name = this.choose(kind === 'part' ? 'stick' : kind), bend = 1 + (this.fine() * 2 - 1) * 0.05
      if (!name || landing || this.melting) continue
      last[kind] = this.sec
      const place = this.listen(e.point), ctx = this.ctx!, out = ctx.createGain(), pan = ctx.createStereoPanner(), send = ctx.createGain()
      out.gain.value = 1 - 0.2 * place.depth; pan.pan.value = place.pan * AUDIO.panMax; send.gain.value = 0.4 + 0.5 * place.depth
      out.connect(pan).connect(this.bus); pan.connect(send).connect(this.room)
      const level = kind === 'rub' ? SLIME.rub * (0.5 + 0.5 * e.strength) : (kind === 'snap' ? SLIME.snap : SLIME.stretch) * e.strength
      this.sound(kind, name, level, now, bend, out, e.pair, () => { out.disconnect(); pan.disconnect(); send.disconnect() })
    }
  }

  /**
   * 置いていない間の、ごく小さな音。物理の1刻みごとに、ほかの音の後で呼ぶ。play は、次を考えている間か。
   * ほかの音が一つでも動いていれば譲り、見送った分をあとで鳴らすことはしない
   */
  murmur(play: boolean, sec: number, spots: () => readonly Spot[]): void {
    if (IDLE.gain <= 0 || this.hushed || this.classic || !this.live() || !this.level()) { this.dropIdle(); return }
    const calm = play && !this.plans.length && !this.voiceCount && !this.pouring.length && !this.sticking.length
    if (!calm) this.still(IDLE.fade)
    const now = this.now, g = this.idle.step(sec, now, calm, n => this.bank.has(n), spots)
    if (!g) return
    const ctx = this.ctx!, buf = this.bank.get(g.name)!, place = this.listen(g.spot.point), level = g.level * g.trim * (1 - 0.2 * place.depth)
    const src = ctx.createBufferSource(), gain = ctx.createGain(), pan = ctx.createStereoPanner(), send = ctx.createGain()
    src.buffer = buf; src.playbackRate.value = g.rate; gain.gain.value = level
    pan.pan.value = place.pan * AUDIO.panMax; send.gain.value = IDLE.room
    src.connect(gain).connect(pan).connect(this.aside); pan.connect(send).connect(this.room)
    src.start(now)
    const stat: IdleStat = { name: g.name, sec, ctxSec: now, level, spot: g.spot.key, second: g.second }
    this.hold(this.idling, { src, gain, from: now, end: now + buf.duration / g.rate, stat }, () => { pan.disconnect(); send.disconnect() })
    this.idles.push(stat)
    if (this.idles.length > 64) this.idles.shift()
  }
  /** 足した小さな音だけを短く引き、予定も捨てる。次は静かな間を取り直してから鳴る */
  dropIdle(): void { this.idle.clear(); this.still(IDLE.fade) }
  /** 足した小さな音だけを、短く引く */
  private still(sec: number): void {
    const now = this.now, on = this.idling.filter(l => !l.fading && l.end > now)
    if (!on.length) return
    for (const l of on) { l.fading = true; l.stat!.cut = now }
    this.fade(on, sec, now)
  }

  /** 録音を一つ、そのままの速さで鳴らす */
  private sound(kind: string, name: string, level: number, now: number, rate: number, to: AudioNode, pair: Contact['pair'], after?: () => void): void {
    const ctx = this.ctx!, src = ctx.createBufferSource(), g = ctx.createGain(), buf = this.bank.get(name)!
    src.buffer = buf; src.playbackRate.value = rate; g.gain.value = level
    src.connect(g).connect(to)
    src.start(now)
    this.hold(this.sticking, { src, gain: g, from: now, end: now + buf.duration / rate }, after)
    this.note(kind, name, now, level, pair)
  }
  private note(kind: string, name: string, ctxSec: number, level: number, pair: Contact['pair']): void {
    this.fines.push({ kind, name, sec: this.sec, ctxSec, level, pair })
    if (this.fines.length > 64) this.fines.shift()
  }

  /** 予約した声に、実際の接触を引き継ぐ。引き継いだら true */
  private adopt(k: Contact, now: number): boolean {
    for (const v of this.voices.values()) {
      if (v.awaits === undefined || v.closing || (k.pair[0] !== v.awaits && k.pair[1] !== v.awaits)) continue
      const p = strength(k.approach, k.mass, k.area)
      if (p < v.power * 0.5) return true          // 着地の前後に隣をかすめただけ
      this.voices.delete(v.id)
      v.id = k.id; v.awaits = undefined; v.point = k.point; v.last = now; v.struck = k.timeSec
      v.fresh = typeof k.pair[1] === 'number'
      this.voices.set(k.id, v)
      Object.assign(v.stat, { id: k.id, contactSec: k.timeSec, actual: p })
      return true
    }
    return false
  }

  private take(power: number): Take {
    const pool = power > 0.82 ? HEAVY : power > 0.52 ? FULL : power > 0.36 ? MID : LIGHT
    const heard = power > 0.12 ? 'main' : 'faint'
    const from = pool.filter(t => t[0] !== this.lastTake[heard]), t = from[Math.floor(this.rnd() * from.length)] ?? pool[0]!
    this.lastTake[heard] = t[0]
    return t
  }

  /** now は鳴らし始め、touch は触れる瞬間。ふだんは同じ */
  private begin(k: Contact, now: number, touch = now, awaits?: BlobId): void {
    const wall = k.pair[1] === 'wall'
    let power = strength(k.approach, k.mass, k.area) * (wall ? 0.5 : 1)
    if (power <= 0.012) return
    // 同じ瞬間の近い接触は、先に鳴っている声に任せる。音の時計は描画1枚の間止まって見えるので、物理の時刻で比べる
    const full = power, graze: Voice[] = []
    let again = false, strong = 0
    for (const v of this.voices.values()) {
      if (v.closing) continue
      const gap = k.timeSec - v.struck
      if (gap < 0.3 && v.power > 0.1) strong++
      const near = Math.hypot(v.point[0] - k.point[0], v.point[1] - k.point[1], v.point[2] - k.point[2])
      if (gap < (k.phase === 'begin' ? 0.03 : 0.09) && near < 2.2 && v.power >= power * 0.5) return
      if (gap < 0.45 && near < 1.6 && v.power >= full * 0.6) again = true
      // 着地の直前に隣をかすめた弱い声は、本命の着地へ引き継ぐ
      else if (gap < 0.07 && near < 2.2 && v.power < full * 0.5) graze.push(v)
    }
    // 揺れて触れ直しただけなら強く鳴らし直さない
    if (again) power *= 0.42
    for (const v of graze) { this.close(v, 0.02, now); this.voices.delete(v.id) }
    if (strong >= AUDIO.maxStrong) {
      const weak = [...this.voices.values()].filter(v => !v.closing).sort((p, q) => p.power - q.power)[0]!
      if (weak.power > power) return
      this.close(weak, 0.05, now); this.voices.delete(weak.id)
    }

    const jitter = 1 + (this.rnd() * 2 - 1) * AUDIO.rateJitter, [take, trim] = this.take(power)
    this.strike(k, power, { jitter, take, trim, grain: this.rnd() * 2 }, now, touch, again, awaits)
  }

  /** 着地一回の音を組み立てて鳴らす。now は鳴らし始め、born は声の年を数え始める時刻 */
  private strike(k: Contact, power: number, roll: Roll, now: number, born: number, again: boolean, awaits?: BlobId): Voice {
    const ctx = this.ctx!, wall = k.pair[1] === 'wall', floor = k.pair[1] === 'floor', { jitter, take, trim } = roll
    const place = this.listen(k.point)
    const out = ctx.createGain()
    out.gain.value = 1 - 0.2 * place.depth
    const far = ctx.createBiquadFilter()
    far.type = 'lowpass'; far.frequency.value = 11000 * (1 - 0.62 * place.depth); far.Q.value = 0.3
    const pan = ctx.createStereoPanner()
    pan.pan.value = place.pan * AUDIO.panMax
    out.connect(far).connect(pan).connect(this.bus)
    const send = ctx.createGain()
    send.gain.value = 0.5 + 0.7 * place.depth
    pan.connect(send).connect(this.room)

    const mass = Math.min(6, k.mass), wide = Math.min(1, k.area / 1.4)
    const amp = loudness(power)

    // 1. 触れた瞬間の実音。表面の細かな音を残し、広い面のときだけ高域を少し丸める
    const src = ctx.createBufferSource()
    src.buffer = this.bank.get(NAMES[take]!) ?? this.buf[take]!
    src.playbackRate.value = jitter * (1.04 - 0.035 * mass)
    const round = ctx.createBiquadFilter()
    round.type = 'lowpass'; round.Q.value = 0.4
    round.frequency.value = (floor ? 13000 : 11000) * (1 - 0.35 * wide) * (0.8 + 0.3 * power)
    const hit = ctx.createGain()
    hit.gain.value = AUDIO.core * trim * amp
    src.connect(round).connect(hit).connect(out)
    // 実音で低い胴を励起する
    const f0 = 158 * Math.pow(mass, -0.34) * (floor ? 1.05 : 0.96) * jitter
    const ring = ctx.createBiquadFilter()
    ring.type = 'bandpass'; ring.frequency.value = f0 * 2.05; ring.Q.value = 2.0
    const ringG = ctx.createGain()
    ringG.gain.value = AUDIO.ring * trim * amp
    src.connect(ring).connect(ringG).connect(out)
    src.start(now, (AUDIO.sampleLead / src.playbackRate.value) * 0.75)

    // 2. 重み。いちばん重い着地の実音を遅く回し、低いところだけを重ねる
    const heft = Math.min(1, (0.35 + 0.65 * firmness(power)) * (0.55 + 0.16 * mass))
    const low = ctx.createBufferSource()
    low.buffer = this.buf[LOW]!
    low.playbackRate.value = jitter * 0.74 * Math.pow(mass, -0.12)
    const lowTone = ctx.createBiquadFilter()
    lowTone.type = 'lowpass'; lowTone.frequency.value = 300; lowTone.Q.value = 0.6
    const lowG = ctx.createGain()
    lowG.gain.value = AUDIO.weight * LOW_TRIM * amp * heft
    low.connect(lowTone).connect(lowG).connect(out)
    low.start(now, AUDIO.sampleLead)

    // 3. 圧縮に追従する、ごく控えめな合成の余韻。高さは押されて上がり、戻って落ち着く
    const body = ctx.createGain(), tone = ctx.createGain()
    tone.gain.value = AUDIO.body
    body.gain.setValueAtTime(0, now)
    body.gain.linearRampToValueAtTime(amp * 0.34, now + 0.009)
    body.gain.setTargetAtTime(amp * 0.14, now + 0.012, 0.03)
    const oscs = [1, 2.02, 3.07].map((r, i) => {
      const o = ctx.createOscillator()
      o.type = 'sine'
      o.frequency.setValueAtTime(f0 * r * 1.55, now)
      o.frequency.exponentialRampToValueAtTime(f0 * r * 1.12, now + 0.07)
      const g = ctx.createGain()
      g.gain.value = [1, 0.30, 0.10][i]!
      o.connect(g).connect(body)
      o.start(now)
      return o
    })
    body.connect(tone).connect(out)

    // 4. 押し合う面の粒
    const grain = ctx.createBufferSource()
    grain.buffer = this.grainBuf; grain.loop = true
    grain.playbackRate.value = (1.08 - 0.06 * mass) * jitter
    const squishTone = ctx.createBiquadFilter()
    squishTone.type = 'lowpass'; squishTone.frequency.value = 2400; squishTone.Q.value = 0.5
    const squish = ctx.createGain()
    squish.gain.value = 0
    grain.connect(squishTone).connect(squish).connect(out)
    grain.start(now, roll.grain)
    const stop = now + 2.6
    grain.stop(stop); oscs.forEach(o => o.stop(stop))

    // 予約した声の接触時刻は、本当に触れるまで空けておく
    const stat: AudioStat = { id: k.id, contactSec: awaits === undefined ? k.timeSec : undefined, ctxSec: now, power, takes: take, mass, name: NAMES[take]! }
    if (awaits !== undefined) stat.foretold = k.timeSec
    const v: Voice = {
      id: k.id, born, struck: k.timeSec, power, f0, last: born, awaits, stat, body, oscs, srcs: [src, low, grain], squish, squishTone, pan, far, out,
      point: k.point, peak: k.compression, prev: k.compression, rebounded: false, dip: 0, swung: false, closing: false,
      fresh: k.phase === 'begin' && !again && !wall && !floor, back: false, area: k.area, pair: k.pair,
    }
    this.voices.set(k.id, v)
    this.stats.push(stat)
    if (this.stats.length > 64) this.stats.shift()
    return v
  }

  private follow(v: Voice, k: Contact, now: number): void {
    if (v.closing) return
    v.point = k.point
    const tick = this.classic ? now : this.sec, age = tick - v.born
    const rate = (k.compression - v.prev) * 120
    v.prev += (k.compression - v.prev) * 0.6
    v.peak = Math.max(v.peak * 0.995, k.compression)
    const place = this.listen(k.point)
    v.pan.pan.setTargetAtTime(place.pan * AUDIO.panMax, now, 0.04)
    v.far.frequency.setTargetAtTime(11000 * (1 - 0.62 * place.depth), now, 0.05)
    const amp = loudness(v.power)
    // 押し込む速さと、戻る速さで粘りの粒が立つ。静止すれば無音へ向かう
    const press = Math.min(1, Math.abs(rate) / 2.4)
    v.squish.gain.setTargetAtTime(amp * AUDIO.squish * press * Math.exp(-age * 2.6), now, 0.012)
    v.squishTone.frequency.setTargetAtTime(2400 + 4200 * press + (rate < 0 ? 1600 : 0), now, 0.02)
    if (!v.rebounded && v.power > 0.13 && age > 0.055 && k.compression < v.peak * 0.86 && k.rebound > 0.35) this.pluck(v, k.rebound, now)
    else if (this.classic && v.rebounded && !v.swung) {
      // 遅れて戻る先端がもう一度沈み、また戻るとき、面がもう一度だけ小さく離れる
      v.dip = Math.max(v.dip, rate > 0 ? k.compression : 0)
      if (v.dip > v.peak * 0.4 && k.compression < v.dip * 0.9) { v.swung = true; this.peel(v, 0.45, now) }
    }
    const hold = v.rebounded ? 0 : amp * (0.10 + 0.5 * Math.min(0.3, k.compression))
    if (!v.rebounded && age > 0.02) {
      v.body.gain.setTargetAtTime(hold * Math.exp(-Math.max(0, age - 0.12) * 9), now, 0.03)
      v.oscs.forEach((o, i) => o.frequency.setTargetAtTime(v.f0 * [1, 2.02, 3.07][i]! * (1 + 0.55 * Math.min(0.35, k.compression)), now, 0.03))
    }
    if (press > 0.01 || age < 0.3) v.last = tick
  }

  /** 最初の押し返しで一度だけ「ぷるん」。強い着地ほど大きく戻り、そっと置いたときは静かに引く */
  private pluck(v: Voice, rebound: number, now: number): void {
    v.rebounded = true
    v.last = this.classic ? now : this.sec
    const firm = firmness(v.power), amp = loudness(v.power) * Math.min(1, 0.35 + rebound * 0.3)
    if (this.classic) { this.peel(v, 0.42 + 0.58 * firm, now); this.stick(v, firm, now) }
    else this.detail(v, firm, now)
    v.body.gain.cancelScheduledValues(now)
    if (firm < 0.05) { v.body.gain.setTargetAtTime(0, now, 0.08); return }
    // 重い着地の実音を、立ち上がりを消して低く重ね、押し返しの胴にする
    const ctx = this.ctx!, src = ctx.createBufferSource(), tone = ctx.createBiquadFilter(), g = ctx.createGain()
    src.buffer = this.buf[LOW]!
    src.playbackRate.setValueAtTime(0.78 * Math.pow(v.stat.mass, -0.12), now)
    src.playbackRate.linearRampToValueAtTime(0.62 * Math.pow(v.stat.mass, -0.12), now + 0.16)
    tone.type = 'lowpass'; tone.frequency.value = 240; tone.Q.value = 0.8
    g.gain.setValueAtTime(0, now)
    g.gain.linearRampToValueAtTime(AUDIO.swell * LOW_TRIM * amp * firm, now + 0.022)
    src.connect(tone).connect(g).connect(v.out)
    src.start(now, AUDIO.sampleLead)
    v.body.gain.setTargetAtTime(amp * 0.34 * firm, now, 0.013)
    v.body.gain.setTargetAtTime(amp * 0.09 * firm, now + 0.045, 0.035)
    v.body.gain.setTargetAtTime(amp * 0.12 * firm, now + 0.14, 0.016)
    v.body.gain.setTargetAtTime(0, now + 0.175, 0.052)
    v.oscs.forEach((o, i) => {
      const f = v.f0 * [1, 2.02, 3.07][i]!
      o.frequency.cancelScheduledValues(now)
      o.frequency.setTargetAtTime(f * (1 + 0.22 * firm), now, 0.014)
      o.frequency.setTargetAtTime(f * (1 - 0.07 * firm), now + 0.055, 0.035)
      o.frequency.setTargetAtTime(f * (1 + 0.03 * firm), now + 0.16, 0.03)
      o.frequency.setTargetAtTime(f * (1 - 0.16 * firm), now + 0.23, 0.09)
    })
  }

  /** 濡れた面が離れる「ぴちっ」。原音の離れ際を一粒だけ鳴らす */
  private peel(v: Voice, level: number, now: number): void {
    const from = this.peels.map((_, i) => i).filter(i => i !== this.lastTake.peel)
    const i = (this.lastTake.peel = from[Math.floor(this.rnd() * from.length)]!)
    this.part(v, i, (this.rnd() * 2 - 1) * 0.06, level, now)
  }
  private part(v: Voice, i: number, bend: number, level: number, now: number): void {
    const ctx = this.ctx!, src = ctx.createBufferSource()
    src.buffer = this.peels[i]!
    src.playbackRate.value = (0.98 - 0.05 * Math.min(4, v.stat.mass)) * (1 + bend)
    const g = ctx.createGain()
    g.gain.value = AUDIO.peel * level * Math.pow(loudness(v.power), 0.75)
    src.connect(g).connect(v.out)
    src.start(now)
    v.stat.peels = (v.stat.peels ?? 0) + 1
  }

  /**
   * 押された面が離れ始めるときの粘り。その着地でいちばん強い、ゼリー同士の接触にだけ一度足す。
   * 同じ合図で鳴る「ぴちっ」と二重に打たないよう、立ち上がりを消してすぐ後ろへ続ける。
   */
  private stick(v: Voice, firm: number, now: number): void {
    const level = AUDIO.stickLight + (AUDIO.stick - AUDIO.stickLight) * firm, buf = this.sticks[firm < 0.35 ? 1 : 0]
    if (!v.fresh || !buf || level <= 0 || (now >= this.meltFrom - 0.05 && now < this.meltFrom + 0.5)) return
    for (const o of this.voices.values()) if (o !== v && !o.closing && Math.abs(o.struck - v.struck) < 0.12 && (o.power > v.power || o.stat.stick !== undefined)) return
    const ctx = this.ctx!, src = ctx.createBufferSource(), g = ctx.createGain(), rate = 1 + (this.extra() * 2 - 1) * 0.04
    src.buffer = buf; src.playbackRate.value = rate
    g.gain.setValueAtTime(0, now)
    g.gain.linearRampToValueAtTime(level, now + 0.03)
    src.connect(g).connect(v.out)
    src.start(now)
    this.hold(this.sticking, { src, gain: g, from: now, end: now + buf.duration / rate })
    v.stat.stick = now
  }

  private hold(list: Loose[], l: Loose, after?: () => void): void {
    list.push(l)
    l.src.onended = () => { l.gain.disconnect(); after?.(); const i = list.indexOf(l); if (i >= 0) list.splice(i, 1) }
  }
  private fade(list: Loose[], sec: number, at: number): void {
    for (const { src, gain, end } of list) {
      if (end <= at) continue
      // 立ち上がりの途中でも、いまの大きさから引く
      if (gain.gain.cancelAndHoldAtTime) gain.gain.cancelAndHoldAtTime(at); else gain.gain.cancelScheduledValues(at)
      gain.gain.setTargetAtTime(0, at, sec / 3)
      try { src.stop(at + sec * 2) } catch { /* 既に停止 */ }
    }
  }

  private release(v: Voice, now: number): void {
    if (v.closing) return
    // 余韻を切らず、粘りだけ静かに引く
    v.squish.gain.setTargetAtTime(0, now, 0.03)
    if (!v.rebounded) v.body.gain.setTargetAtTime(0, now, 0.05)
    v.last = Math.min(v.last, (this.classic ? now : this.sec) - 0.02)
  }

  private close(v: Voice, sec: number, at?: number): void {
    if (v.closing) return
    v.closing = true
    const t = at ?? this.ctx!.currentTime
    v.out.gain.cancelScheduledValues(t)
    v.out.gain.setTargetAtTime(0, t, sec / 3)
    v.oscs.forEach(o => { try { o.stop(t + sec * 2) } catch { /* 既に停止 */ } })
    this.leaving.add(v)
    window.setTimeout(() => this.unplug(v), sec * 2000 + 700)
  }
  private unplug(v: Voice): void {
    if (!v.closing) for (const o of [...v.oscs, ...v.srcs]) o.stop()
    v.closing = true
    this.leaving.delete(v)
    v.out.disconnect(); v.pan.disconnect()
  }

  /**
   * 次の消去の音を、画面より先に予約する。key は波を見分ける番号(消える刻み)で、毎フレーム呼んでも予約は1回。
   * 着地音の乱数には触れない。実録が読めていなければ予約せず、画面で消えたときに以前の消去音を鳴らす。
   */
  foresee(key: number, layers: number, at: number): void {
    if (!this.live() || !this.pours.length) return
    const w = this.waveOf(key, layers)
    // 長く止めた後は、音の時計が起きるまで数十ms掛かる。起きるのを見てから入れると間に合わないので、起きた瞬間に鳴るよう入れておく
    if (!w.set) this.play(w, this.stopped ? this.now : Math.max(at, this.now))
  }

  /** 画面で層が消えた。予約した音があれば任せ、なければここで鳴らす。1波に一度だけ呼ぶ */
  dissolve(key: number, layers: number, at = 0): void {
    if (!this.ctx || !this.ready || this.suspended) return
    this.last.melt = this.sec
    const live = this.live(), w = this.waveOf(key, layers)
    // 以前の消去音が引いていた乱数の数。着地音の並びを変えないため、鳴らす音や予約の早さによらず、ここで同じだけ進める
    w.seeds = [0, 0, 0, 0].map(() => this.rnd() * 2.2)
    w.shown = true
    // 時計が止まっている間に消えた波は、もう鳴らさない
    if (!w.set) { if (live) this.play(w, Math.max(at, this.now)); else w.set = true }
    if (w.take! >= 0) this.lastMelt = w.take!
  }

  private waveOf(key: number, layers: number): Wave {
    return this.wave?.key === key ? this.wave : (this.wave = { key, layers, set: false, shown: false, seeds: [] })
  }

  /**
   * 粘りから気泡、糸の切れ際までが入った実録を等速で鳴らす。
   * 層が増えても重ねず、わずかに大きくするだけ。面全体の音なので中央に置く
   */
  private play(w: Wave, now: number): void {
    const ctx = this.ctx!, { layers } = w
    w.set = true
    this.fade(this.sticking, 0.05, now)
    this.meltFrom = now
    if (w.take === undefined) {
      const from = this.pours.map((_, i) => i).filter(i => i !== this.lastMelt)
      w.take = !this.pours.length ? -1 : this.lastMelt < 0 ? 0 : from[Math.floor(this.extra() * from.length)]!
    }
    const take = w.take
    this.melts.push((w.stat = { wave: w.key, ctxSec: now, layers, take }))
    if (this.melts.length > 64) this.melts.shift()
    if (take < 0) { this.breath(w, now); return }
    const src = ctx.createBufferSource(), g = ctx.createGain(), send = ctx.createGain(), mid = ctx.createStereoPanner()
    src.buffer = this.pours[take]!
    g.gain.value = AUDIO.melt * AUDIO.meltLayer ** (Math.min(3, layers) - 1)
    // 素材自体に湿った響きがあるので、部屋へは控えめに送る
    send.gain.value = 0.2
    src.connect(g).connect(mid).connect(this.bus)
    mid.connect(send).connect(this.room)
    src.start(now)
    this.hold(this.pouring, { src, gain: g, from: now, end: now + src.buffer.duration, wave: w })
  }

  /** 実録が読めなかったときの、淡く短い息。落下音を覆わない大きさにとどめる */
  private breath(w: Wave, now: number): void {
    const ctx = this.ctx!
    const f = ctx.createBiquadFilter()
    f.type = 'bandpass'; f.Q.value = 0.8
    f.frequency.setValueAtTime(900, now); f.frequency.exponentialRampToValueAtTime(2200, now + 0.2)
    const dark = ctx.createBiquadFilter()
    dark.type = 'lowpass'; dark.frequency.value = 3800; dark.Q.value = 0.5
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, now)
    g.gain.linearRampToValueAtTime(0.42 + 0.10 * Math.min(3, w.layers), now + 0.05)
    g.gain.setTargetAtTime(0, now + 0.11, 0.045)
    f.connect(dark).connect(g).connect(this.bus)
    g.connect(this.room)
    // 実音の粒を遅く回して重ね、一つずつの粒立ちを息のようにならす
    ;[0.3, 0.36, 0.43, 0.5].forEach((rate, i) => {
      const src = ctx.createBufferSource()
      src.buffer = this.grainBuf; src.loop = true
      src.playbackRate.setValueAtTime(rate, now)
      src.playbackRate.linearRampToValueAtTime(rate * 1.8, now + 0.2)
      src.connect(f)
      src.start(now, w.seeds[i]!); src.stop(now + 0.5)
      this.hold(this.pouring, { src, gain: g, from: now, end: now + 0.5, wave: w })
    })
  }

  /** 音声の時計での「いま」 */
  get now(): number { return this.ctx?.currentTime ?? 0 }
  get voiceCount(): number { let n = 0; for (const v of this.voices.values()) if (!v.closing) n++; return n }
  get latencyMs(): number { const c = this.ctx as AudioContext | null; return c ? ((c.baseLatency ?? 0) + (c.outputLatency ?? 0)) * 1000 : 0 }
}
