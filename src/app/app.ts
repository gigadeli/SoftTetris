import type { Want } from '../audio/bgm'
import { JellyAudio } from '../audio/engine'
import { Game, type Duel, type GameEvent } from '../game/game'
import { SHAPES } from '../game/shapes'
import { cellKey, WIDE, type Axis, type Wide } from '../game/types'
import type { Contact } from '../physics/world'
import { JellyRenderer } from '../render/renderer'
import { BATTLE, CAMERA, JELLIES, PHYS, QUALITY, type QualityName } from '../tuning'
import { landingsAhead, meltAhead, murmuring, sounding } from './ahead'
import { Grip, reach, type Point } from './grip'
import { ICONS } from './icons'
import { Stage, guideCells, guideMarks, occluders } from './stage'
import { ahead, bestKey, KEY, load, marks, parse, raise, save, type Saved } from './store'
import { Toy } from './toy'

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
type Screen = 'start' | 'game' | 'toy'
/** ボタンの地色。どれも濃い文字が読める明るさにそろえる */
export const BUTTON = ['#36c9c0', '#ff8197', '#ffa05a', '#ffd94f', '#c6a0f6', '#84db80']

export const LEFT = '前の記録を引き継げませんでした'
const HIGH = '高すぎて置けません', FAR = 'この向きでは届きません'
// 初めての案内。いま使っている手に合わせる
const HINTS = { mouse: 'クリックか矢印キーで動かし、ダブルクリックで落とす', touch: 'タップで動かし、ダブルタップで落とす' }
const digits = (n: number): string => n.toLocaleString('ja-JP')

/**
 * 遊んでいる最中に押すボタン。払った直後や、もう一方の指が画面に残っているときは click が届かないので、
 * 指を離した瞬間を直接拾う。キーボードや読み上げからの click はそのまま受ける。
 * mark は押した時点の相手で、離すまでに入れ替わっていたら fresh が退ける
 */
function press(el: HTMLElement, act: () => void, mark: () => number = () => 0, fresh: (at: number, now: number) => boolean = () => true): void {
  let id = -1, at = 0, done = -1e9
  el.addEventListener('pointerdown', e => { if (e.button === 0) { id = e.pointerId; at = mark() } })
  el.addEventListener('pointercancel', () => { id = -1 })
  el.addEventListener('pointerup', e => {
    if (e.pointerId !== id) return
    id = -1
    const r = el.getBoundingClientRect()
    done = performance.now()   // このあと届く互換の click は、どの場合も二重に数えない
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom || !fresh(at, mark())) return
    act()
  })
  el.addEventListener('click', () => { if (performance.now() - done > 500) act() })
}

/** 加点に添える理由。1面だけ消したときは、点だけで伝わる */
const gainText = (layers: number, chain: number): string => [...(chain > 1 ? [`${chain}れんさ`] : []), ...(layers > 1 ? [`${layers}面同時`] : [])].join(' ')

/** 対戦のとき、もう一人の側を受け持つもの */
export interface Arena {
  /** 本物の相手がいて、こちらの都合では止められないか */
  readonly live?: boolean
  /** 始まりを待っていて、まだ進めないか */
  readonly waiting?: boolean
  /** 勝ち負けが決まったか */
  readonly ended?: boolean
  /** 新しい試合を始める。中で startGame を呼ぶ */
  start(): void
  shown(s: Screen): void
  heard(e: GameEvent): void
  /** 時間切れなら、手を受け付ける前と盤面を進める前に締める */
  close?(): void
  /** ルールの1刻みごと */
  tick(): void
  /** 描画1枚ごと。sec は進んだ実際の時間で、止めている間は 0 */
  frame(sec: number): void
}

export class App {
  readonly canvas = $<HTMLCanvasElement>('view')
  readonly view = new JellyRenderer(this.canvas)
  readonly stage = new Stage(this.view)
  readonly toy = new Toy(this.stage)
  arena: Arena | null = null
  /** 基準シーンの代わりに動かす、検証場の固定の盤面 */
  bench: { follow(): void } | null = null
  readonly audio: JellyAudio
  game = new Game(1)
  screen: Screen = 'start'
  paused = false
  over = false
  /** 再生速度。1以外は原因調査用で、音を止める。0では刻みが進まないので、小さな音は変えたその場で引く */
  get speed(): number { return this.pace }
  set speed(v: number) { this.pace = v; if (v !== 1) this.audio.dropIdle() }
  private pace = 1
  saved = load()
  readonly frameTimes: number[] = []
  /** ならした描画間隔。音の先回りの見積もりに使う */
  private frameSec = 1 / 60
  readonly cpuTimes: number[] = []
  onContacts: ((c: readonly Contact[]) => void) | null = null
  private acc = 0
  private half = 0
  private last = 0
  private guideKey = ''
  private shownNext: Game['next'] | null = null
  /** 次のゼリーの1マスの大きさ px */
  private nextCell = 0
  private slowFrames = 0
  private seenFrames = 0
  private sayTimer = 0
  private gainTimer = 0
  /** 局と一時停止の区切り。またいで押し続けた指を見分ける */
  private session = 0
  /** 何局目か。曲は局ごとに先頭から始める */
  private round = 0
  /** 記録に残す局か。検証場と、シードを決めて始めた局は残さない */
  private ranked = false
  /** この局を始めたときの自己ベスト */
  private bestBefore = 0
  private hand: 'mouse' | 'touch' = matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse'
  /** マウスで狙っている列に動かしたときの、基準セルの位置 */
  private hover: { x: number; z: number } | null = null
  private skipOver = false
  /** 基準シーンの状態が変わった知らせ。検証場(?lab)だけが使う */
  onToy: (() => void) | null = null
  private mouse: [number, number] | null = null
  readonly grip = this.makeGrip()

  constructor(readonly lab = false) {
    this.audio = new JellyAudio(p => this.hear(p))
    this.audio.volume = this.saved.volume
    this.audio.muted = this.saved.muted
    this.audio.bgm.setVolume(this.saved.bgmVolume)
    const coarse = matchMedia('(pointer: coarse)').matches
    this.applyQuality(this.saved.quality === 'auto' ? (coarse ? 'medium' : 'high') : this.saved.quality)
    this.view.wall = this.saved.wallOpacity / 100
    this.view.rig.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!lab) this.stage.widen(this.saved.wide)
    this.bind()
    this.show('start')
    addEventListener('resize', () => this.layout())
    this.layout()
    this.view.rig.snap()
    // シェーダーがそろうまでは画を出さず、ボタンだけ先に使えるようにしておく
    void this.view.warm().catch(e => console.warn('描画の下準備を省きます', e)).then(() => requestAnimationFrame(t => {
      this.last = t; this.frame(t)
      document.documentElement.dataset.ready = String(Math.round(performance.now()))
      void this.prime().then(() => this.audio.prepare())
    }))
  }

  /** 接点をカメラ座標に直し、左右と奥行きを返す */
  private hear(p: readonly [number, number, number]): { pan: number; depth: number } {
    const a = this.view.rig.azimuth, x = p[0] - WIDE / 2, z = p[2] - WIDE / 2
    return { pan: Math.max(-1, Math.min(1, (x * Math.cos(a) - z * Math.sin(a)) / (WIDE / 2 + 0.4))), depth: Math.max(0, Math.min(1, 0.5 - (x * Math.sin(a) + z * Math.cos(a)) / (WIDE + 1))) }
  }

  private applyQuality(q: QualityName): void { this.view.resScale = 1; this.view.setQuality(q); PHYS.substeps = QUALITY[q].substeps; this.seenFrames = 0 }

  // ---- 画面 ----

  show(s: Screen): void {
    this.screen = s
    this.paused = this.over = this.skipOver = false
    $('start').classList.toggle('open', s === 'start')
    $('paused').classList.remove('open'); $('over').classList.remove('open')
    this.bars()
    $('hud').querySelector<HTMLElement>('.score')!.hidden = s !== 'game'
    this.view.guide = 0
    this.guideKey = ''
    this.bench = null
    this.audio.reset()
    this.grip.cancel()
    $('say').classList.remove('on')
    const rig = this.view.rig
    rig.turn = 0; rig.top = false
    this.pressTop()
    if (s === 'game') { rig.base = CAMERA.azimuth; rig.frameTop = 7.3; rig.frameHalf = WIDE / 2 + 0.3; rig.frameLow = -0.45; rig.frameX = rig.frameZ = WIDE / 2 }
    else {
      // 検証場の固定例は、どれも4×4の箱で作ってある。最初の画面で選んだ広さは、保存にだけ残る
      if (s === 'toy') this.stage.widen(4)
      this.toy.setup(s === 'start' ? 'normal' : this.toy.kind); this.frameToy(); this.tint(0)
    }
    for (const r of this.widths) r.checked = +r.value === WIDE
    $('dock').classList.remove('done')
    this.onToy?.()
    this.arena?.shown(s)
    this.layout()
  }

  private get widths(): NodeListOf<HTMLInputElement> { return document.querySelectorAll('#wide input') }
  /** 最初の画面で箱の広さを選ぶ。選んだ広さは、次に開いたときも残る */
  private choose(wide: Wide): void {
    save(this.saved, { wide })
    this.stage.widen(wide)
    this.show('start')
  }

  /** 基準シーンでは、落ちて受け止める範囲だけを大きく映す。遊びの途中では寄らない */
  private frameToy(): void {
    const { lo, hi } = this.toy.bounds(), rig = this.view.rig
    rig.base = CAMERA.toyAzimuth
    rig.frameX = (lo[0] + hi[0]) / 2; rig.frameZ = (lo[2] + hi[2]) / 2
    rig.frameHalf = Math.max(hi[0] - lo[0], hi[2] - lo[2]) / 2 + 0.12
    rig.frameLow = -0.2; rig.frameTop = hi[1] + 0.1
    rig.snap()
  }

  /** 検証場(?lab)が足す操作列。通常の画面にはない */
  private get toybar(): HTMLElement | null { return document.getElementById('toybar') }

  private bars(): void {
    $('hud').hidden = this.screen === 'start'
    $('dock').hidden = $('next').hidden = this.screen !== 'game'
    if (this.toybar) this.toybar.hidden = this.screen !== 'toy'
  }

  /** 操作パネルを初めて描くときの待ちを、開始画面のうちに見えない濃さで済ませる */
  private async prime(): Promise<void> {
    const all = [$('hud'), $('dock'), ...(this.toybar ? [this.toybar] : [])], dock = $('dock').classList
    const frames = async (n: number) => { while (n--) await new Promise(r => requestAnimationFrame(r)) }
    for (const b of all) { b.hidden = false; b.inert = true; b.style.opacity = '0.004' }
    dock.add('wait'); await frames(3)
    dock.remove('wait'); await frames(3)
    for (const b of all) { b.inert = false; b.style.opacity = '' }
    this.bars()
  }

  /** シードを渡すと、同じ並びを繰り返せる練習として始め、記録には残さない */
  startGame(seed?: number, duel: Duel | null = null): void {
    this.stage.reset()
    this.ranked = seed === undefined && !this.lab
    this.bestBefore = this.saved[bestKey('bestScore', WIDE)]
    this.session++; this.round++
    this.game = new Game(seed ?? (Math.random() * 2 ** 32) >>> 0, duel)
    this.game.autoDropSec = this.saved.auto
    this.show('game')
    if (!this.saved.guided) this.say(HINTS[this.hand], Infinity)
    $('score').textContent = '0'; $('score').classList.remove('bump')
    clearTimeout(this.gainTimer); $('gain').classList.remove('on')
  }

  /** 友だちとの対戦へ。部屋番号があれば、その部屋に入る。使う人だけが読み込む */
  async versus(room = ''): Promise<void> {
    try { (await import('../battle/online')).openRooms(this, room) } catch (e) { console.warn(e); this.say('つながりませんでした', 3000) }
  }

  /** 画面のボタンから始める。対戦の画面では、相手ごと始め直す */
  private begin(): void { if (this.arena) this.arena.start(); else this.startGame() }

  layout(): void {
    this.grip.cancel()
    const w = innerWidth, h = innerHeight
    this.view.resize(w, h, devicePixelRatio || 1)
    const pad = this.view.rig.pad
    const bar = this.screen === 'game' ? $('dock') : this.toybar
    // 横に持った電話は幅が狭くても、文字を左、箱を右に並べる。境目は style.css と同じ
    const wide = !matchMedia('(max-width: 900px) and (max-aspect-ratio: 6/5)').matches, sheet = document.querySelector<HTMLElement>('.sheet.open')
    pad.left = pad.right = pad.top = 0; pad.bottom = 0
    const spot = $('next').getBoundingClientRect()
    if (spot.width) { const word = parseFloat(getComputedStyle($('next')).lineHeight); this.view.nextAt = [spot.left + spot.width / 2, (spot.top + word + spot.bottom) / 2]; this.nextCell = Math.min(spot.width / 3.3, (spot.height - word) / 3.4) }
    if (sheet) {
      // どの画面でも、言葉は箱の隣に置く。箱の上には重ねない
      if (wide) pad.left = w * 0.36
      else { pad.bottom = Math.max(0, h - sheet.firstElementChild!.getBoundingClientRect().top); pad.top = this.screen === 'start' ? 0 : 68 }
    } else {
      pad.bottom = bar ? h - bar.getBoundingClientRect().top + 4 : 0
      pad.top = wide ? 6 : 68
    }
  }

  /** 次のゼリーを、#next の枠のまんなかに出す。止めている間と結果の画面では引っ込める */
  private preview(): void {
    const on = this.screen === 'game' && !this.paused && !this.over && this.game.phase !== 'over', { view, game: { next } } = this
    view.nextSize = on ? this.nextCell : 0
    if (!on || next === this.shownNext) return
    this.shownNext = next
    view.setNext(SHAPES[next.shape], next.color)
  }

  private tint(color: number): void { document.documentElement.style.setProperty('--jelly', BUTTON[color % BUTTON.length]!) }

  say(text: string, ms = 1400): void {
    const e = $('say')
    e.textContent = text; e.classList.add('on')
    clearTimeout(this.sayTimer)
    if (ms < Infinity) this.sayTimer = window.setTimeout(() => e.classList.remove('on'), ms)
  }
  /** 出しっぱなしの案内を、まだその文なら引っ込める */
  unsay(text: string): void { const e = $('say'); if (e.textContent === text) e.classList.remove('on') }
  /** 出ている案内だけを、別の文に差し替える */
  private unsayTo(from: string, to: string): void { const e = $('say'); if (e.textContent === from && e.classList.contains('on')) e.textContent = to }

  setPaused(on: boolean): void {
    if (this.screen !== 'game' && this.screen !== 'toy') return
    if (this.over || this.paused === on) return
    this.paused = on
    this.session++
    $('paused').classList.toggle('open', on)
    this.layout()
    // 相手がいる試合は、設定を開いても進み続ける
    const stop = !this.arena?.live
    if (on) {
      if (stop) this.audio.pause()
      $('resume').focus({ preventScroll: true })
    } else if (stop) this.audio.resume()
  }

  // ---- 入力 ----

  private bind(): void {
    for (const b of document.querySelectorAll<HTMLElement>('#dock [data-do] i')) b.innerHTML = ICONS[(b.parentElement!.dataset.do as keyof typeof ICONS)] ?? ''
    $('pause').querySelector('i')!.innerHTML = ICONS.pause
    this.muteIcon()
    const wake = () => { void this.audio.start().then(ok => { if (!ok) this.say('音を読み込めませんでした。もう一度押すと再試行します', 3000) }) }
    addEventListener('pointerdown', wake, { capture: true })
    // タッチでは、指を離すまで音声の開始を許さないブラウザがある
    addEventListener('pointerup', wake, { capture: true })
    addEventListener('keydown', wake, { capture: true })
    // 盤面の外を押したり、キーやほかのボタンを挟んだりしたら、二度押しの一度目は忘れる
    addEventListener('pointerdown', e => { this.useHand(e.pointerType === 'mouse' ? 'mouse' : 'touch'); if (e.target !== this.canvas || e.button !== 0) this.grip.abandon() }, { capture: true })
    addEventListener('keydown', () => this.grip.abandon(), { capture: true })

    $('play').onclick = () => this.begin()
    $('versus').onclick = () => void this.versus()
    for (const r of this.widths) r.onchange = () => this.choose(+r.value as Wide)
    $('pause').onclick = () => this.setPaused(true)
    $('resume').onclick = () => this.setPaused(false)
    $('restart').onclick = () => { this.audio.resume(); if (this.screen === 'toy') this.show('toy'); else this.begin() }
    $('home').onclick = () => { this.audio.resume(); this.stage.reset(); this.show('start') }
    $('again').onclick = () => this.begin()
    $('look').onclick = () => { this.skipOver = true; $('over').classList.remove('open'); $('dock').classList.add('done'); this.over = false; this.layout() }
    $('replay').onclick = () => this.begin()
    $('mute').onclick = () => { save(this.saved, { muted: !this.saved.muted }); this.audio.setMuted(this.saved.muted); this.muteIcon() }
    const vol = $<HTMLInputElement>('volume'), auto = $<HTMLSelectElement>('auto'), qual = $<HTMLSelectElement>('quality')
    vol.value = String(Math.round(this.saved.volume * 100)); auto.value = String(this.saved.auto); qual.value = this.saved.quality
    vol.oninput = () => { save(this.saved, { volume: +vol.value / 100 }); this.audio.setVolume(this.saved.volume) }
    const bgm = $<HTMLInputElement>('bgm')
    bgm.value = String(Math.round(this.saved.bgmVolume * 100))
    bgm.oninput = () => { save(this.saved, { bgmVolume: +bgm.value / 100 }); this.audio.bgm.setVolume(this.saved.bgmVolume) }
    this.wallSlider()
    auto.onchange = () => { save(this.saved, { auto: +auto.value }); this.game.autoDropSec = this.saved.auto }
    qual.onchange = () => {
      save(this.saved, { quality: qual.value as Saved['quality'] })
      this.requality()
    }
    addEventListener('storage', e => { if (e.key === KEY && e.newValue !== null) this.adopt(parse(e.newValue)) })

    for (const b of document.querySelectorAll<HTMLElement>('#dock [data-do]')) {
      const what = b.dataset.do!, view = ['left', 'right', 'top'].includes(what), sure = what === 'drop' || what === 'gentle'
      // 前のピースを離した指が残っていても、次のピースには効かせない。落とすのは、押したときに見えていた一つだけ
      // 番号は局ごとに1から振り直すので、局と一時停止の区切りも合わせて見分ける
      press(b, () => this.act(what), () => (this.game.piece ? this.session * 1e6 + this.game.piece.id : 0), (at, now) => view || (at ? at === now : !sure))
    }
    addEventListener('keydown', e => this.key(e, true))
    addEventListener('keyup', e => this.key(e, false))
    this.pointer()
    addEventListener('blur', () => this.away())
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.away(); else this.back() })
    addEventListener('focus', () => this.back())
  }

  private requality(): void { this.applyQuality(this.saved.quality === 'auto' ? 'high' : this.saved.quality); this.layout() }

  /** 引っ越す前の記録を引き継ぐかを、最初の画面で選んでもらう。take は引き継げたら true */
  offer(take: () => boolean): void {
    const b = document.createElement('button')
    b.className = 'text'; b.textContent = '前の記録を引き継ぐ'
    b.onclick = () => { b.remove(); if (take()) { this.adopt(load()); this.choose(this.saved.wide) } else { this.say(LEFT, 5000); this.layout() } }
    $('start').append(b); this.layout()
  }

  /** 別のタブで替わった設定と記録に合わせる。こちらのほうが高い記録は、書き戻して残す */
  private adopt(next: Saved): void {
    const s = this.saved, was = { ...s }
    Object.assign(s, next); raise(s, was)
    if (ahead(s, next)) save(s, {})
    $<HTMLInputElement>('volume').value = String(Math.round(s.volume * 100)); $<HTMLSelectElement>('auto').value = String(s.auto); $<HTMLSelectElement>('quality').value = s.quality
    $<HTMLInputElement>('bgm').value = String(Math.round(s.bgmVolume * 100))
    if (s.volume !== was.volume) this.audio.setVolume(s.volume)
    if (s.bgmVolume !== was.bgmVolume) this.audio.bgm.setVolume(s.bgmVolume)
    if (s.muted !== was.muted) { this.audio.setMuted(s.muted); this.muteIcon() }
    if (s.quality !== was.quality) this.requality()
    this.game.autoDropSec = s.auto
    this.showWall()
  }

  private useHand(h: 'mouse' | 'touch'): void {
    if (this.hand === h) return
    this.unsayTo(HINTS[this.hand], HINTS[h])
    this.hand = h
  }

  /** 箱の壁の濃さ。隣の箱を見ながら動かせる */
  private wallSlider(): void {
    const wall = $<HTMLInputElement>('wall')
    this.showWall()
    wall.oninput = () => { save(this.saved, { wallOpacity: +wall.value }); this.showWall() }
  }
  private showWall(): void {
    const wall = $<HTMLInputElement>('wall'), v = this.saved.wallOpacity, text = v === 0 ? '0 非表示' : v === 100 ? '100 標準' : String(v)
    wall.value = String(v); wall.setAttribute('aria-valuetext', text)
    this.view.wall = v / 100
  }

  private away(): void {
    this.session++
    this.grip.cancel()
    this.game.setLow(false)
    if (this.lab) return
    if (this.arena?.live) { if (document.hidden) this.audio.pause(); return }
    if (this.screen === 'game' && !this.over && this.game.phase !== 'over') this.setPaused(true)
    else this.audio.pause()
  }
  /** 離れていた間を進めないよう、時刻の基準だけを取り直す。補間の端数は残し、止めた画を動かさない */
  private back(): void { this.last = performance.now(); if (!document.hidden && (!this.paused || this.arena?.live)) this.audio.resume() }

  private muteIcon(): void {
    const b = $('mute')
    b.innerHTML = this.saved.muted ? ICONS.muted : ICONS.sound
    b.setAttribute('aria-pressed', String(this.saved.muted))
    b.setAttribute('aria-label', this.saved.muted ? '音を出す' : '音を消す')
  }
  private pressTop(): void { document.querySelector('[data-do=top]')!.setAttribute('aria-pressed', String(this.view.rig.top)) }

  toyPress(): void {
    if (this.toy.state === 'ready') this.toy.drop()
    // 落ちている途中の連打で、着地を見る前に消してしまわない
    else if (this.stage.world.time - this.toy.droppedAt > 0.35) { this.audio.reset(); this.toy.again() }
    this.onToy?.()
  }

  private steer(dir: 'right' | 'left' | 'back' | 'front'): void {
    const a = this.view.rig.screenAxes()
    const v = dir === 'right' || dir === 'left' ? a.right : a.back, s = dir === 'left' || dir === 'front' ? -1 : 1
    this.game.move(v[0] * s, v[1] * s)
  }

  /** 画面の右・奥を軸にした90°回転。箱を回しても「手前へ倒す」の向きが変わらない */
  private spin(kind: 'spin' | 'tilt' | 'roll', back = false): void {
    const a = this.view.rig.screenAxes()
    let axis: Axis = 1, dir = 1
    if (kind === 'tilt') { axis = a.right[0] ? 0 : 2; dir = a.right[0] || a.right[1] }
    else if (kind === 'roll') { axis = a.back[0] ? 0 : 2; dir = a.back[0] || a.back[1] }
    this.game.rotate(axis, ((back ? -dir : dir) + 0) as 1 | -1)
  }

  act(what: string, back = false): void {
    if (this.paused || this.over) return
    const rig = this.view.rig
    // 視点が変わると、押し始めに決めた向きが画面と合わなくなる。つかみ直してもらう
    if (what === 'left' || what === 'right' || what === 'top') this.grip.cancel()
    switch (what) {
      case 'spin': case 'tilt': case 'roll': this.spin(what, back); return
      case 'left': rig.turn--; return
      case 'right': rig.turn++; return
      case 'top': rig.top = !rig.top; this.pressTop(); return
      case 'gentle': this.letGo(true); return
      case 'drop': this.letGo(this.game.isLow); return
    }
  }

  private letGo(low: boolean): void {
    this.arena?.close?.()
    if (this.game.phase === 'hold' && !this.game.target()) { this.say(HIGH, Infinity); return }
    this.game.release(low)
  }

  private key(e: KeyboardEvent, down: boolean): void {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.code === 'KeyS' && !down) { this.game.setLow(false); return }
    if (!down) return
    if (e.code === 'Escape') { this.setPaused(!this.paused); return }
    if (this.paused || this.over || this.screen === 'start') return
    const on = document.activeElement
    if (e.code === 'Space') {
      e.preventDefault()
      if (on instanceof HTMLButtonElement) on.blur()
      if (e.repeat) return
      if (this.screen === 'toy') this.toyPress(); else this.act('drop')
      return
    }
    const turn = (d: string) => { if (!e.repeat) this.act(d, e.shiftKey) }
    switch (e.code) {
      case 'KeyA': turn('left'); return
      case 'KeyD': turn('right'); return
      case 'KeyV': turn('top'); return
    }
    if (this.screen !== 'game') return
    switch (e.code) {
      case 'ArrowLeft': this.steer('left'); break
      case 'ArrowRight': this.steer('right'); break
      case 'ArrowUp': this.steer('back'); break
      case 'ArrowDown': this.steer('front'); break
      case 'KeyQ': turn('spin'); return
      case 'KeyW': turn('tilt'); return
      case 'KeyE': turn('roll'); return
      case 'KeyS': this.game.setLow(true); return
      default: return
    }
    e.preventDefault()
  }

  /** 箱の中をなぞるとピース、箱の外(台座)を払うと視点が動く */
  private makeGrip(): Grip {
    const app = this
    return new Grip({
      get game() { return app.game },
      get playing() { return app.screen === 'game' && app.game.phase !== 'over' },
      eye: () => app.view.sight(),
      slide: a => { app.view.rig.drag = a },
      turn: s => { app.view.rig.turn += s },
      far: () => app.say(FAR, 1800),
      drop: () => app.act('drop'),
      tap: () => { if (app.screen === 'toy') app.toyPress() },
    })
  }

  private pointer(): void {
    const c = this.canvas, { grip } = this
    const at = (e: PointerEvent): Point => ({ id: e.pointerId, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse', time: e.timeStamp })
    c.addEventListener('pointerdown', e => {
      if (e.button !== 0 || this.paused || this.over || this.screen === 'start') return
      if (grip.down(at(e))) { c.setPointerCapture(e.pointerId); this.cursor() }
      // ほかの指が先に触れている
      if (!e.isPrimary) grip.abandon()
    })
    c.addEventListener('pointermove', e => {
      this.mouse = e.pointerType === 'mouse' ? [e.clientX, e.clientY] : null
      if (e.pointerType === 'mouse' && e.buttons & ~1) grip.abandon()
      if (grip.mode) grip.move(at(e)); else this.cursor()
    })
    c.addEventListener('pointerup', e => { grip.up(at(e)); this.cursor() })
    for (const t of ['pointercancel', 'lostpointercapture'] as const) c.addEventListener(t, e => { grip.cancel(e.pointerId); this.cursor() })
    c.addEventListener('pointerleave', () => { this.mouse = null; this.hover = null })
    c.addEventListener('contextmenu', e => e.preventDefault())
  }

  /** マウスを置いた列へ動かすと、どこへ着くか。押したときと同じ決め方で求める */
  private aim(): { x: number; z: number } | null {
    const p = this.game.piece
    if (!this.mouse || !p || this.grip.mode || this.paused || this.over || this.screen !== 'game' || this.game.phase !== 'hold' || this.game.isReleasing) return null
    const s = this.grip.look(this.view.sight(), ...this.mouse)
    return s?.kind === 'column' ? reach(this.game.relCells(p), s.x, s.z, p) : null
  }

  /** つかめる所、押して狙える所、つかんでいる間、箱を回せる所をカーソルで示す */
  private cursor(): void {
    const { grip } = this
    this.hover = this.aim()
    let s = ''
    if (grip.mode) s = grip.mode === 'piece' ? 'grabbing' : grip.mode === 'turn' ? 'ew-resize' : ''
    else if (this.mouse && !this.paused && !this.over && this.screen === 'game') {
      const over = this.game.phase !== 'over' && grip.look(this.view.sight(), ...this.mouse), aim = this.hover
      s = !over ? 'ew-resize' : this.game.phase !== 'hold' ? '' : over.kind === 'column' && aim ? 'pointer' : 'grab'
    }
    if (this.canvas.style.cursor !== s) this.canvas.style.cursor = s
  }

  // ---- 進行 ----

  private events(list: readonly GameEvent[]): void {
    for (const e of list) {
      this.stage.handle(e, this.game)
      if (e.type === 'spawn') this.tint(e.piece.color)
      else if (e.type === 'land') this.scored(e.score)
      else if (e.type === 'clear') {
        if (this.speed === 1) this.audio.dissolve(this.game.tickCount, e.wave.layers.length)
        this.scored(e.score, gainText(e.wave.layers.length, e.chain), e.gain)
      } else if (e.type === 'over' && !this.arena) this.finish()
      this.arena?.heard(e)
    }
  }
  /** 合計をすぐに書き換え、消したときは内訳をそばに短く出す。自己ベストは越えた時点で残す */
  private scored(score: number, why = '', gain = 0): void {
    this.bump('score', score)
    if (this.ranked && score > this.saved[bestKey('bestScore', WIDE)]) save(this.saved, marks(WIDE, { bestScore: score }))
    if (!gain) return
    const e = $('gain'), [b, a] = e.children as unknown as [HTMLElement, HTMLElement]
    a.textContent = why; b.textContent = `+${digits(gain)}`
    e.classList.add('on')
    clearTimeout(this.gainTimer)
    this.gainTimer = window.setTimeout(() => e.classList.remove('on'), 2200)
  }
  private bump(id: string, v: number): void {
    const e = $(id), text = digits(v)
    if (e.textContent === text) return
    e.textContent = text
    e.classList.remove('bump'); void e.offsetWidth; e.classList.add('bump')
  }

  private finish(): void {
    const g = this.game, s = this.saved
    raise(s)   // 遊んでいる間に別のタブが残した記録とも比べる
    const top = s[bestKey('bestScore', WIDE)], best = Math.max(top, this.ranked ? g.score : 0), fresh = this.ranked && g.score > this.bestBefore && g.score >= top
    $('rscore').textContent = digits(g.score); $('rbest').textContent = fresh ? '自己ベスト更新' : best ? `自己ベスト ${digits(best)}` : ''
    $('rtotal').textContent = g.cleared ? `${digits(g.cleared)}面　${digits(g.bestChain)}れんさ` : ''
    if (this.ranked) save(s, marks(WIDE, { bestCleared: g.cleared, bestChain: g.bestChain }))
    this.reveal()
  }
  /** 最後の一手が静まってから、結果を出す */
  reveal(): void {
    const g = this.game
    window.setTimeout(() => {
      if (this.game !== g || this.screen !== 'game' || this.skipOver) return
      if (this.arena?.live) this.setPaused(false)
      this.over = true; $('over').classList.add('open'); this.layout(); $('again').focus({ preventScroll: true })
    }, 900)
  }

  /** 曲をどうするか。要否はここだけで決める。残り0秒でも、最後の手が片づくまでは鳴らす */
  private music(): Want | null {
    const { game: g, arena: a, round } = this
    if (this.lab || this.screen !== 'game') return null
    const held = document.hidden || (this.paused && !a?.live) || this.speed !== 1
    return { round, tune: g.duel ? 'duel' : 'solo', state: g.phase === 'over' || a?.ended ? 'end' : a?.waiting ? 'ready' : held ? 'hold' : 'play' }
  }

  /** 120 Hzの1刻み。2回に1回、60 Hzのルールを進める */
  private advance(): void {
    if (this.screen === 'game') {
      if (this.half === 0 && !this.arena?.waiting) { this.arena?.close?.(); this.game.tick(); this.events(this.game.drain()); this.stage.follow(this.game.piece); this.arena?.tick() }
      this.half ^= 1
    } else (this.bench ?? this.toy).follow()
    const c = sounding(this.audio, this.stage, this.speed === 1 && this.screen !== 'start')
    murmuring(this.audio, this.stage, this.game, this.speed === 1 && this.screen === 'game' && !this.over)
    if (c.length) this.onContacts?.(c)
  }

  private frame(now: number): void {
    requestAnimationFrame(t => this.frame(t))
    // 戻った直後は、描画の時刻が取り直した基準より少し前のことがある
    const raw = Math.max(0, (now - this.last) / 1000)
    this.last = now
    if (raw < 0.1) this.frameSec += (raw - this.frameSec) * 0.05
    const t0 = performance.now()
    const running = (!this.paused || !!this.arena?.live) && !document.hidden
    const h = 1 / PHYS.hz
    if (running) {
      // 長く止まったあとは追いかけず、そこから再開する
      this.acc = raw > 0.25 ? h : this.acc + raw * this.speed
      let n = 0
      while (this.acc >= h) {
        this.acc -= h
        this.advance()
        if (++n >= 16) { this.acc = 0; break }
      }
      const lead = this.speed === 1 && this.screen !== 'start' ? this.audio.leadSec(this.frameSec) : 0
      landingsAhead(this.audio, this.stage, lead, this.frameSec)
      if (this.screen === 'game') meltAhead(this.audio, this.game, this.half, lead, this.frameSec)
    }
    if (this.screen === 'game') this.arena?.frame(running ? Math.min(raw, 0.25) : 0)
    this.audio.bgm.follow(this.music())
    this.stage.prewarm(this.frameSec)
    this.guides()
    this.preview()
    // 視点はいつでも動く。くぼみや濃さの変化は遊びの時計に合わせ、一時停止で一緒に止める。
    // 速度0は確認用の手送りなので止めず、その刻みの形に落ち着かせる
    const dt = Math.min(raw, 0.1)
    this.view.render(dt, Math.min(1, this.acc / h), running ? dt * (this.speed || 1) : 0)
    this.cpuTimes.push(performance.now() - t0)
    this.frameTimes.push(raw * 1000)
    if (this.frameTimes.length > 20000) { this.frameTimes.splice(0, 10000); this.cpuTimes.splice(0, 10000) }
    if (running) this.adapt(raw)
  }

  /** 自動画質: 遅い状態が続いたら、解像度 → 層の数の順に軽くする */
  private adapt(raw: number): void {
    if (this.saved.quality !== 'auto' || raw > 0.2) return
    if (++this.seenFrames < 60) return
    this.slowFrames += raw > 0.0205 ? 1 : -0.6
    this.slowFrames = Math.max(0, this.slowFrames)
    if (this.slowFrames < 34) return
    this.slowFrames = 0; this.seenFrames = 0
    const v = this.view
    if (v.resScale > 0.72) v.resScale *= 0.84
    else {
      const next = v.qualityName === 'high' ? 'medium' : v.qualityName === 'medium' ? 'low' : null
      if (!next) { v.resScale = Math.max(0.5, v.resScale * 0.9) } else this.applyQuality(next)
    }
    this.layout()
  }

  /** 狙いを最後に変えた時刻。下ごしらえを頼んだら0 */
  private aimedAt = 0
  private guides(): void {
    const g = this.game, v = this.view, rig = v.rig
    const p = this.screen === 'game' && g.phase === 'hold' ? g.piece : null
    const aim = p && !this.over ? 1 : 0
    v.guide += (aim - v.guide) * (aim ? 0.14 : 0.35)
    if (v.guide < 0.004) v.guide = 0
    $('dock').classList.toggle('wait', this.screen === 'game' && !p)
    if (!p) { if (this.guideKey) { this.guideKey = ''; this.used(); this.unsay(HIGH); this.cursor(); for (const id of g.board.blobs.keys()) v.setFade(id, 1) } return }
    // 構えたピースが高くなる終盤だけ、枠を少し広げる
    rig.frameTop = Math.max(7.3, g.hoverY(p, false) + Math.max(2, ...g.relCells(p).map(c => c[1] + 1)))
    // 視点が回っている間も、マウスの下にある列を追う
    if (this.mouse) this.cursor()
    const seen = this.grip.touch && this.grip.mode === 'piece', hover = this.hover && (this.hover.x !== p.x || this.hover.z !== p.z) ? this.hover : null
    const key = `${p.id},${p.x},${p.z},${p.mat.join('')},${rig.turn},${rig.top}`, all = `${key},${seen},${hover ? `${hover.x}/${hover.z}` : ''}`
    if (all === this.guideKey) {
      // 狙いが定まったら、そこで消える層の下ごしらえを、構えている間に始める
      if (!this.aimedAt || performance.now() - this.aimedAt < 250) return
      this.aimedAt = 0
      const t = g.target(p)
      if (t) this.stage.aim(g, { id: p.id, color: p.color, cells: [...t.cells] })
      return
    }
    this.guideKey = all; this.aimedAt = performance.now()
    this.cursor()
    const t = g.target(p)
    const h = g.board.heights()
    // 入らない場所でも、どの列の上にいるかは示す
    const cells = t?.cells ?? g.relCells(p).map(c => [c[0] + p.x, h[c[2] + p.z]![c[0] + p.x]!, c[2] + p.z] as const)
    v.guideValid = !!t
    const c = t ? JELLIES[p.color]!.scatter : ([0.45, 0.38, 0.5] as const)
    v.guideTint.setRGB(c[0] * 0.9 + 0.05, c[1] * 0.9 + 0.05, c[2] * 0.9 + 0.05)
    const under = new Set(cells.map(q => `${q[0]},${q[2]}`))
    const black = new Set([...g.board.blobs.values()].flatMap(b => (b.color === BATTLE.color ? b.cells.map(cellKey) : [])))
    const nums = h.flatMap((row, z) => row.map((y, x) => ({ x, z, y, h: y, dark: black.has(cellKey([x, y - 1, z])), a: under.has(`${x},${z}`) || y === 0 ? 0 : rig.top ? 0.7 : 0.34 }))).filter(n => n.a > 0)
    v.setGuide(guideCells(cells), nums, rig.top ? rig.aimAzimuth - (CAMERA.azimuth * Math.PI) / 180 : rig.aimAzimuth,
      seen ? guideMarks(cells, rig.aimAzimuth, rig.top) : [], hover ? guideCells(g.target({ ...p, ...hover })?.cells ?? []) : [])
    if (t) this.unsay(HIGH); else this.say(HIGH, Infinity)
    const block = t ? occluders(g, t.cells, rig.aimAzimuth, rig.top ? 1.5 : (CAMERA.elevation * Math.PI) / 180) : new Set<number>()
    for (const id of g.board.blobs.keys()) v.setFade(id, block.has(id) ? 0.26 : 1)
    v.setFade(p.id, rig.top ? 0.5 : 1)
    $('dock').classList.toggle('bad', !t)
  }

  /** 初めての案内は、ひとつ落としたら役目を終える。動かしただけでは、まだ落とし方が伝わっていない */
  private used(): void {
    this.unsay(HINTS.mouse); this.unsay(HINTS.touch)
    if (!this.saved.guided) save(this.saved, { hinted: true, guided: true })
  }

  get qualityLabel(): string { return `${this.view.qualityName} ${this.view.size} ×${this.view.resScale.toFixed(2)} 層${QUALITY[this.view.qualityName].layers}` }
}
