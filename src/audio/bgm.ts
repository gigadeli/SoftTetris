import { BGM } from '../tuning'
import jelly from '../assets/bgm/jelly-cafe.mp3?url'
import prism from '../assets/bgm/prism-rally.mp3?url'

/** solo はひとり用、duel は対戦 */
export type Tune = 'solo' | 'duel'
const URLS: Record<Tune, string> = { solo: jelly, duel: prism }

/**
 * いま曲をどうしてほしいか。round は局の番号で、替わったら先頭から始める。
 * ready は読み込むだけ、play は鳴らす、hold は位置を覚えて止める、end は引いて、その局ではもう鳴らさない
 */
export type Want = { round: number; tune: Tune; state: 'ready' | 'play' | 'hold' | 'end' }

/** at に、曲の from 秒から鳴り始めた一回分。ramp は大きさの移り変わり */
type Voice = { src: AudioBufferSourceNode; gain: GainNode; at: number; from: number; ramp: { t0: number; v0: number; t1: number; v1: number } }
type Out = { ctx: BaseAudioContext; node: AudioNode }

/**
 * 遊んでいる間の曲。効果音とは別の道を通り、効果音の素材・予約・乱数には触れない。
 * 続きはすべて音声の時計で数え、つなぎ目は音源の繰り返しに任せる。
 */
export class Bgm {
  private volume = BGM.volume
  private want: Want | null = null
  private voice: Voice | null = null
  /** 引いている途中の音 */
  private leaving = new Set<Voice>()
  private bed: GainNode | null = null
  /** 次に鳴らすときの、曲の中での位置 秒 */
  private pos = 0
  /** この局で、もう一度は鳴らしたか */
  private begun = false
  /** この局では、もう鳴らさないか */
  private done = false
  /** 読めなかった。次の局か、止めて続けるなど望みが替わるまで、取り直さない */
  private missed = false
  private readonly songs = new Map<Tune, AudioBuffer>()
  private readonly loading = new Set<Tune>()

  constructor(private readonly out: () => Out | null) {}

  /** いまの望みに合わせる。毎フレーム同じ望みが来ても、一回分にしかならない */
  follow(w: Want | null): void {
    const was = this.want
    this.want = w
    if (w?.round !== was?.round || w?.tune !== was?.tune) {
      if (this.voice) this.part(this.voice, BGM.drop)
      this.voice = null
      this.pos = 0; this.begun = this.done = this.missed = false
    }
    if (w?.state !== was?.state) this.missed = false
    if (!w) return
    if (w.state === 'end') {
      this.done = true
      if (this.voice) this.part(this.voice, BGM.end)
      this.voice = null
    } else if (w.state === 'hold') this.rest()
    else if (!this.done && this.volume > 0) {
      if (!this.songs.has(w.tune)) this.load(w.tune)
      else if (w.state === 'play' && !this.voice) this.begin(w.tune)
    }
  }

  /** 設定の「BGM」0..1。0なら音源も作らず、読み込みもしない */
  setVolume(v: number): void {
    this.volume = v
    const ctx = this.out()?.ctx
    if (this.bed && ctx) { this.bed.gain.cancelScheduledValues(ctx.currentTime); this.bed.gain.setTargetAtTime(v, ctx.currentTime, 0.03) }
    if (v === 0) this.rest()
  }

  /** 位置を覚えて、短く引く。引いている途中の音も、時計が止まる前に片づける */
  rest(): void {
    const now = this.out()?.ctx.currentTime ?? 0
    for (const v of [...this.leaving]) if (v.ramp.t1 > now + BGM.hold) this.part(v, BGM.hold)
    if (!this.voice) return
    this.pos = this.place(this.voice, now)
    this.part(this.voice, BGM.hold)
    this.voice = null
  }

  /** 開発用: 曲の中での位置と、いま繋がっている音源の数 */
  get state(): { tune: Tune | null; pos: number; playing: boolean; voices: number } {
    const now = this.out()?.ctx.currentTime ?? 0
    return { tune: this.want?.tune ?? null, pos: this.voice ? this.place(this.voice, now) : this.pos, playing: !!this.voice, voices: this.leaving.size + (this.voice ? 1 : 0) }
  }

  /** 取得と復号。終わったときの局や場面は見ず、しまうだけにする。鳴らすかどうかは、次の follow が決める */
  private load(tune: Tune): void {
    const ctx = this.out()?.ctx
    if (!ctx || this.missed || this.loading.has(tune)) return
    this.loading.add(tune)
    void (async () => {
      const r = await fetch(URLS[tune])
      if (!r.ok) throw new Error(`${URLS[tune]} ${r.status}`)
      this.songs.set(tune, await ctx.decodeAudioData(await r.arrayBuffer()))
    })().catch(e => { if (this.want?.tune === tune) this.missed = true; console.warn('曲を準備できないので、曲なしで続けます', e) }).finally(() => this.loading.delete(tune))
  }

  private begin(tune: Tune): void {
    const out = this.out()
    if (!out) return
    const { ctx } = out
    if (!this.bed) { this.bed = ctx.createGain(); this.bed.gain.value = this.volume; this.bed.connect(out.node) }
    // 前の局の曲を引き終えてから始め、同じ曲を重ねない
    const at = ctx.currentTime + (this.leaving.size ? BGM.drop : 0), t1 = at + (this.begun ? BGM.resume : BGM.fadeIn[tune])
    const src = ctx.createBufferSource(), gain = ctx.createGain()
    src.buffer = this.songs.get(tune)!
    src.loop = true; src.loopStart = BGM.loopFrom; src.loopEnd = BGM.loopFrom + BGM.loopSec
    gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(BGM.gain[tune], t1)
    src.connect(gain).connect(this.bed)
    src.start(at, this.pos)
    this.voice = { src, gain, at, from: this.pos, ramp: { t0: at, v0: 0, t1, v1: BGM.gain[tune] } }
    this.begun = true
  }

  /** sec 秒で引いて、切り離す */
  private part(v: Voice, sec: number): void {
    const ctx = this.out()!.ctx, now = ctx.currentTime
    const off = (): void => { v.src.onended = null; v.gain.disconnect(); this.leaving.delete(v) }
    // 時計が止まっている間に引くと、動き出したときにその分だけ鳴る
    if (ctx.state !== 'running') { v.src.stop(); off(); return }
    const { t0, v0, t1, v1 } = v.ramp, level = v0 + (v1 - v0) * Math.max(0, Math.min(1, (now - t0) / (t1 - t0)))
    v.gain.gain.cancelScheduledValues(now)
    v.gain.gain.setValueAtTime(level, now); v.gain.gain.linearRampToValueAtTime(0, now + sec)
    v.ramp = { t0: now, v0: level, t1: now + sec, v1: 0 }
    this.leaving.add(v)
    v.src.onended = off
    v.src.stop(now + sec + 0.01)
  }

  private place(v: Voice, now: number): number {
    const p = v.from + Math.max(0, now - v.at)
    return p < BGM.loopFrom + BGM.loopSec ? p : BGM.loopFrom + ((p - BGM.loopFrom) % BGM.loopSec)
  }
}
