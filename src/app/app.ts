import { JellyAudio } from '../audio/engine'
import { Game, type GameEvent } from '../game/game'
import type { Axis } from '../game/types'
import type { Contact } from '../physics/world'
import { JellyRenderer } from '../render/renderer'
import { CAMERA, JELLIES, PHYS, QUALITY, type QualityName } from '../tuning'
import { ICONS } from './icons'
import { Stage, guideCells, occluders } from './stage'
import { load, save } from './store'
import { TOY, Toy, type ToyCase } from './toy'

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
type Screen = 'start' | 'game' | 'toy'
/** ボタンの地色。どれも濃い文字が読める明るさにそろえる */
const BUTTON = ['#36c9c0', '#ff8197', '#ffa05a', '#ffd94f', '#c6a0f6', '#84db80']

/**
 * 遊んでいる最中に押すボタン。払った直後や、もう一方の指が画面に残っているときは click が届かないので、
 * 指を離した瞬間を直接拾う。キーボードや読み上げからの click はそのまま受ける。
 */
function press(el: HTMLElement, act: () => void): void {
  let id = -1, done = -1e9
  el.addEventListener('pointerdown', e => { if (e.button === 0) id = e.pointerId })
  el.addEventListener('pointercancel', () => { id = -1 })
  el.addEventListener('pointerup', e => {
    if (e.pointerId !== id) return
    id = -1
    const r = el.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return
    done = performance.now(); act()
  })
  el.addEventListener('click', () => { if (performance.now() - done > 500) act() })
}

export class App {
  readonly canvas = $<HTMLCanvasElement>('view')
  readonly view = new JellyRenderer(this.canvas)
  readonly stage = new Stage(this.view)
  readonly toy = new Toy(this.stage)
  readonly audio: JellyAudio
  game = new Game(1)
  screen: Screen = 'start'
  paused = false
  over = false
  /** 再生速度。1以外は原因調査用で、音を止める */
  speed = 1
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
  private slowFrames = 0
  private seenFrames = 0
  private sayTimer = 0
  private skipOver = false
  /** 次の消去の音を、もう予約したか */
  private poured = false

  constructor(readonly lab = false) {
    this.audio = new JellyAudio(p => this.hear(p))
    this.audio.volume = this.saved.volume
    this.audio.muted = this.saved.muted
    const coarse = matchMedia('(pointer: coarse)').matches
    this.applyQuality(this.saved.quality === 'auto' ? (coarse ? 'medium' : 'high') : (this.saved.quality as QualityName))
    this.view.rig.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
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
    const a = this.view.rig.azimuth, x = p[0] - 2, z = p[2] - 2
    return { pan: Math.max(-1, Math.min(1, (x * Math.cos(a) - z * Math.sin(a)) / 2.4)), depth: Math.max(0, Math.min(1, 0.5 - (x * Math.sin(a) + z * Math.cos(a)) / 5)) }
  }

  private applyQuality(q: QualityName): void { this.view.resScale = 1; this.view.setQuality(q); PHYS.substeps = QUALITY[q].substeps; this.seenFrames = 0 }

  // ---- 画面 ----

  show(s: Screen): void {
    this.screen = s
    this.paused = this.over = this.skipOver = this.poured = false
    $('start').classList.toggle('open', s === 'start')
    $('paused').classList.remove('open'); $('over').classList.remove('open')
    this.bars()
    $('hud').querySelector<HTMLElement>('.score')!.style.visibility = s === 'game' ? 'visible' : 'hidden'
    this.view.guide = 0
    this.guideKey = ''
    this.audio.reset()
    const rig = this.view.rig
    rig.turn = 0; rig.top = false
    this.pressTop()
    if (s === 'game') { rig.base = CAMERA.azimuth; rig.frameTop = 7.3; rig.frameHalf = 2.3; rig.frameLow = -0.45; rig.frameX = rig.frameZ = 2 }
    else { this.toy.setup(s === 'start' ? 'normal' : this.toy.kind); this.frameToy(); this.tint(0) }
    this.toyLabel()
    this.layout()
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

  private bars(): void {
    $('hud').hidden = this.screen === 'start'
    $('dock').hidden = this.screen !== 'game'
    $('toybar').hidden = this.screen !== 'toy'
  }

  /** 操作パネルを初めて描くときの待ちを、開始画面のうちに見えない濃さで済ませる */
  private async prime(): Promise<void> {
    const all = [$('hud'), $('dock'), $('toybar')], dock = $('dock').classList
    const frames = async (n: number) => { while (n--) await new Promise(r => requestAnimationFrame(r)) }
    for (const b of all) { b.hidden = false; b.inert = true; b.style.opacity = '0.004' }
    dock.add('wait'); await frames(3)
    dock.remove('wait'); await frames(3)
    for (const b of all) { b.inert = false; b.style.opacity = '' }
    this.bars()
  }

  startGame(seed = (Math.random() * 2 ** 32) >>> 0): void {
    this.stage.reset()
    this.game = new Game(seed)
    this.game.autoDropSec = this.saved.auto
    this.show('game')
    $('cleared').textContent = '0'; $('chain').textContent = '0'
  }

  layout(): void {
    const w = innerWidth, h = innerHeight
    this.view.resize(w, h, devicePixelRatio || 1)
    const pad = this.view.rig.pad
    const bar = this.screen === 'game' ? $('dock') : $('toybar')
    const wide = w > 760
    pad.left = pad.right = pad.top = 0; pad.bottom = 0
    if (this.screen === 'start') {
      if (wide) pad.left = w * 0.36
      else pad.bottom = $('start').querySelector('h1')!.getBoundingClientRect().top > 0 ? h - $('start').querySelector('h1')!.getBoundingClientRect().top : 0
    } else {
      pad.bottom = h - bar.getBoundingClientRect().top + 4
      pad.top = wide ? 6 : 56
    }
  }

  private tint(color: number): void { document.documentElement.style.setProperty('--jelly', BUTTON[color % BUTTON.length]!) }

  say(text: string, ms = 1400): void {
    const e = $('say')
    e.textContent = text; e.classList.add('on')
    clearTimeout(this.sayTimer)
    this.sayTimer = window.setTimeout(() => e.classList.remove('on'), ms)
  }

  setPaused(on: boolean): void {
    if (this.screen !== 'game' && this.screen !== 'toy') return
    if (this.over || this.paused === on) return
    this.paused = on
    $('paused').classList.toggle('open', on)
    if (on) { this.audio.pause(); this.poured = false; $('resume').focus({ preventScroll: true }) }
    else { this.audio.resume(); this.acc = 0 }
  }

  // ---- 入力 ----

  private bind(): void {
    for (const b of document.querySelectorAll<HTMLElement>('#dock [data-do] i')) b.innerHTML = ICONS[(b.parentElement!.dataset.do as keyof typeof ICONS)] ?? ''
    $('pause').innerHTML = ICONS.pause
    this.muteIcon()
    const cases = document.querySelector('.cases')!
    for (const k of Object.keys(TOY) as ToyCase[]) {
      const b = document.createElement('button')
      b.textContent = TOY[k].label; b.dataset.kind = k; b.setAttribute('role', 'radio')
      b.onclick = () => { this.toy.setup(k); this.frameToy(); this.audio.reset(); this.toyLabel() }
      cases.append(b)
    }
    const wake = () => { void this.audio.start().then(ok => { if (!ok) this.say('音を読み込めませんでした。もう一度押すと再試行します', 3000) }) }
    addEventListener('pointerdown', wake, { capture: true })
    // タッチでは、指を離すまで音声の開始を許さないブラウザがある
    addEventListener('pointerup', wake, { capture: true })
    addEventListener('keydown', wake, { capture: true })

    $('play').onclick = () => this.startGame()
    $('toy').onclick = () => { this.show('toy') }
    press($('toydrop'), () => this.toyPress())
    $('pause').onclick = () => this.setPaused(true)
    $('resume').onclick = () => this.setPaused(false)
    $('restart').onclick = () => { this.audio.resume(); if (this.screen === 'toy') this.show('toy'); else this.startGame() }
    $('home').onclick = () => { this.audio.resume(); this.stage.reset(); this.show('start') }
    $('again').onclick = () => this.startGame()
    $('look').onclick = () => { this.skipOver = true; $('over').classList.remove('open'); this.over = false; this.say('一時停止ボタンから、もういちど始められます', 3200) }
    $('mute').onclick = () => { this.saved.muted = !this.saved.muted; this.audio.setMuted(this.saved.muted); save(this.saved); this.muteIcon() }
    const vol = $<HTMLInputElement>('volume'), auto = $<HTMLSelectElement>('auto'), qual = $<HTMLSelectElement>('quality')
    vol.value = String(Math.round(this.saved.volume * 100)); auto.value = String(this.saved.auto); qual.value = this.saved.quality
    vol.oninput = () => { this.saved.volume = +vol.value / 100; this.audio.setVolume(this.saved.volume); save(this.saved) }
    auto.onchange = () => { this.saved.auto = +auto.value; this.game.autoDropSec = this.saved.auto; save(this.saved) }
    qual.onchange = () => {
      this.saved.quality = qual.value; save(this.saved)
      this.applyQuality(qual.value === 'auto' ? 'high' : (qual.value as QualityName)); this.layout()
    }

    for (const b of document.querySelectorAll<HTMLElement>('#dock [data-do]')) press(b, () => this.act(b.dataset.do!))
    addEventListener('keydown', e => this.key(e, true))
    addEventListener('keyup', e => this.key(e, false))
    this.pointer()
    addEventListener('blur', () => this.away())
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.away(); else this.back() })
    addEventListener('focus', () => this.back())
  }

  private away(): void {
    this.game.setLow(false)
    if (this.lab) return
    if (this.screen === 'game' && !this.over && this.game.phase !== 'over') this.setPaused(true)
    else this.audio.pause()
  }
  private back(): void { this.last = performance.now(); this.acc = 0; if (!this.paused) this.audio.resume() }

  private muteIcon(): void {
    const b = $('mute')
    b.innerHTML = this.saved.muted ? ICONS.muted : ICONS.sound
    b.setAttribute('aria-pressed', String(this.saved.muted))
    b.setAttribute('aria-label', this.saved.muted ? '音を出す' : '音を消す')
  }
  private pressTop(): void { document.querySelector('[data-do=top]')!.setAttribute('aria-pressed', String(this.view.rig.top)) }

  private toyPress(): void {
    if (this.toy.state === 'ready') this.toy.drop()
    // 落ちている途中の連打で、着地を見る前に消してしまわない
    else if (this.stage.world.time - this.toy.droppedAt > 0.35) { this.audio.reset(); this.toy.again() }
    this.toyLabel()
  }
  private toyLabel(): void {
    $('toydrop').querySelector('span')!.textContent = this.toy.state === 'ready' && !this.toy.waiting ? '落とす' : 'もう一度'
    for (const b of document.querySelectorAll<HTMLElement>('.cases button')) b.setAttribute('aria-checked', String(b.dataset.kind === this.toy.kind))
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
    if (this.game.phase === 'hold' && !this.game.target()) { this.say('ここは高すぎて収まりません'); return }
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
  private pointer(): void {
    const c = this.canvas
    let mode: 'piece' | 'turn' | null = null, id = -1, sx = 0, sy = 0, ox = 0, oz = 0, plane = 0, moved = false, t0 = 0
    c.addEventListener('pointerdown', e => {
      if (mode || this.paused || this.over || this.screen === 'start') return
      id = e.pointerId; sx = e.clientX; sy = e.clientY; moved = false; t0 = performance.now()
      const p = this.game.piece
      plane = (p?.y ?? 0) + 0.5
      const hit = this.view.pick(sx, sy, plane), floor = this.view.pick(sx, sy, 0)
      const inside = (q: [number, number] | null, m: number) => !!q && q[0] > -m && q[0] < 4 + m && q[1] > -m && q[1] < 4 + m
      const inBox = inside(hit, 0.7) || inside(floor, 0.1)
      if (this.screen === 'game' && p && this.game.phase === 'hold' && inBox && hit) { mode = 'piece'; ox = hit[0] - p.x; oz = hit[1] - p.z }
      else mode = 'turn'
      c.setPointerCapture(id)
    })
    c.addEventListener('pointermove', e => {
      if (!mode || e.pointerId !== id) return
      if (Math.hypot(e.clientX - sx, e.clientY - sy) > 7) moved = true
      if (mode === 'piece') {
        const q = this.view.pick(e.clientX, e.clientY, plane)
        if (q && moved) this.game.moveTo(q[0] - ox, q[1] - oz)
      } else if (moved) this.view.rig.drag = -Math.max(-1, Math.min(1, (e.clientX - sx) / 260)) * 0.9
    })
    const end = (e: PointerEvent) => {
      if (!mode || e.pointerId !== id) return
      if (mode === 'turn') {
        const dx = e.clientX - sx
        this.view.rig.drag = 0
        if (Math.abs(dx) > 48) this.view.rig.turn -= Math.sign(dx)
        else if (!moved && this.screen === 'toy' && performance.now() - t0 < 400) this.toyPress()
      }
      mode = null
    }
    c.addEventListener('pointerup', end)
    c.addEventListener('pointercancel', e => { if (e.pointerId === id) { mode = null; this.view.rig.drag = 0 } })
    c.addEventListener('contextmenu', e => e.preventDefault())
  }

  // ---- 進行 ----

  private events(list: readonly GameEvent[]): void {
    for (const e of list) {
      this.stage.handle(e, this.game)
      if (e.type === 'spawn') this.tint(e.piece.color)
      else if (e.type === 'clear') {
        if (!this.poured && this.speed === 1) this.audio.dissolve(e.wave.layers.length)
        this.poured = false
        this.bump('cleared', this.game.cleared); this.bump('chain', this.game.bestChain)
      } else if (e.type === 'over') this.finish()
    }
  }
  private bump(id: string, v: number): void {
    const e = $(id)
    if (e.textContent === String(v)) return
    e.textContent = String(v)
    e.classList.remove('bump'); void e.offsetWidth; e.classList.add('bump')
  }

  private finish(): void {
    const g = this.game, s = this.saved
    const first = s.bestCleared === 0 && s.bestChain === 0
    const best = g.cleared > s.bestCleared || g.bestChain > s.bestChain
    $('rcleared').textContent = String(g.cleared); $('rchain').textContent = String(g.bestChain)
    $('best').textContent = best && !first ? 'これまででいちばんです' : s.bestCleared ? `これまでの最高 ${s.bestCleared}面、${s.bestChain}れんさ` : ''
    s.bestCleared = Math.max(s.bestCleared, g.cleared); s.bestChain = Math.max(s.bestChain, g.bestChain)
    save(s)
    window.setTimeout(() => {
      if (this.game !== g || this.screen !== 'game' || this.skipOver) return
      this.over = true; $('over').classList.add('open'); $('again').focus({ preventScroll: true })
    }, 900)
  }

  /** 120 Hzの1刻み。2回に1回、60 Hzのルールを進める */
  private advance(): void {
    if (this.screen === 'game') {
      if (this.half === 0) { this.game.tick(); this.events(this.game.drain()); this.stage.follow(this.game.piece) }
      this.half ^= 1
    } else this.toy.follow()
    const c = this.stage.step()
    // 接触のない刻みも渡す。予約だけして触れなかった声を、時間で引き取るため
    if (this.speed === 1 && this.screen !== 'start') this.audio.feed(c)
    if (c.length) this.onContacts?.(c)
  }

  private frame(now: number): void {
    requestAnimationFrame(t => this.frame(t))
    const raw = (now - this.last) / 1000
    this.last = now
    if (raw < 0.1) this.frameSec += (raw - this.frameSec) * 0.05
    const t0 = performance.now()
    const running = !this.paused && !document.hidden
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
      // 出力の遅れを見込んで、見えている着地の音を先に予約する
      const lead = this.speed === 1 && this.screen !== 'start' ? this.audio.leadSec(this.frameSec) : 0
      if (lead > 0) this.audio.expect(this.stage.world.soon(lead + Math.max(0.02, this.frameSec * 1.5)), lead)
      if (lead > 0 && !this.poured && this.screen === 'game') {
        const next = this.game.upcoming, inSec = next ? (next.ticks * 2 - (this.half ? 0 : 1)) * h : 0
        if (next && inSec <= lead + Math.max(0.02, this.frameSec * 1.5)) this.poured = this.audio.dissolve(next.layers, this.audio.now + Math.max(0, inSec - lead))
      }
    }
    this.stage.prewarm()
    this.guides()
    this.view.render(Math.min(raw, 0.1), Math.min(1, this.acc / h))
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

  private guides(): void {
    const g = this.game, v = this.view, rig = v.rig
    const p = this.screen === 'game' && g.phase === 'hold' ? g.piece : null
    const aim = p && !this.over ? 1 : 0
    v.guide += (aim - v.guide) * (aim ? 0.14 : 0.35)
    if (v.guide < 0.004) v.guide = 0
    $('dock').classList.toggle('wait', this.screen === 'game' && !p)
    if (!p) { if (this.guideKey) { this.guideKey = ''; for (const id of g.board.blobs.keys()) v.setFade(id, 1) } return }
    // 構えたピースが高くなる終盤だけ、枠を少し広げる
    rig.frameTop = Math.max(7.3, g.hoverY(p, false) + 2.0)
    const key = `${p.id},${p.x},${p.z},${p.mat.join('')},${rig.turn},${rig.top}`
    if (key === this.guideKey) return
    this.guideKey = key
    const t = g.target(p)
    const h = g.board.heights()
    // 入らない場所でも、どの列の上にいるかは示す
    const cells = t?.cells ?? g.relCells(p).map(c => [c[0] + p.x, h[c[2] + p.z]![c[0] + p.x]!, c[2] + p.z] as const)
    v.guideValid = !!t
    const c = t ? JELLIES[p.color]!.scatter : ([0.45, 0.38, 0.5] as const)
    v.guideTint.setRGB(c[0] * 0.9 + 0.05, c[1] * 0.9 + 0.05, c[2] * 0.9 + 0.05)
    const under = new Set(cells.map(q => `${q[0]},${q[2]}`))
    const nums = h.flatMap((row, z) => row.map((y, x) => ({ x, z, y, h: y, a: under.has(`${x},${z}`) || y === 0 ? 0 : rig.top ? 0.7 : 0.34 }))).filter(n => n.a > 0)
    v.setGuide(guideCells(cells), nums, rig.top ? rig.aimAzimuth - (CAMERA.azimuth * Math.PI) / 180 : rig.aimAzimuth)
    const block = t ? occluders(g, t.cells, rig.aimAzimuth, rig.top ? 1.5 : (CAMERA.elevation * Math.PI) / 180) : new Set<number>()
    for (const id of g.board.blobs.keys()) v.setFade(id, block.has(id) ? 0.26 : 1)
    v.setFade(p.id, rig.top ? 0.5 : 1)
    $('dock').classList.toggle('bad', !t)
  }

  get qualityLabel(): string { return `${this.view.qualityName} ${this.view.size} ×${this.view.resScale.toFixed(2)} 層${QUALITY[this.view.qualityName].layers}` }
}
