import type { App, Arena } from '../app/app'
import type { Duel, GameEvent } from '../game/game'
import { WIDE, WIDES, type Wide } from '../game/types'
import { Link } from '../net/link'
import { pack, unpack, VERSION, type Down, type Rule, type Up } from '../net/talk'
import { BATTLE } from '../tuning'
import './arena.css'
import { Hud, plateCells, verdict } from './hud'
import './online.css'

const RULE: Record<Rule, string> = { junk: 'じゃまあり', score: 'スコア' }
const LOST = 'つなぎ直しています', AWAY = 'あいてが離れています', STUCK = 'もう置けません', WAIT = 'あいてを待っています', FAILED = 'つながりませんでした'
const NO = { version: 'ページを開き直してください', none: '部屋が見つかりません', full: '満員です', closed: '部屋は閉じました' }

let rooms: Rooms | null = null
/** 友だちとの対戦を開く。room があれば、そのまま部屋へ入る */
export function openRooms(app: App, room: string): void { (rooms ??= new Rooms(app)).open(room) }

/** この窓の合い札。読み込み直しても同じ席へ戻れるように、窓が閉じるまで残す */
function myKey(): string {
  let k: string | null = null
  try { k = sessionStorage.getItem('toron.key') } catch { /* 残せない端末では、読み込むたびに新しくする */ }
  if (!k) { k = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); try { sessionStorage.setItem('toron.key', k) } catch { /* 同上 */ } }
  return k
}

class Rooms implements Arena {
  readonly live = true
  private readonly hud = new Hud()
  private readonly lobby: HTMLElement
  private readonly table: HTMLElement
  private readonly count: HTMLElement
  private link: Link | null = null
  private number = ''
  private room: Extract<Down, { t: 'room' }> | null = null
  /** 何試合目か。0 は、まだ始めていない */
  private match = 0
  /** 始まりと終わり。端末の時計を直されても動かないよう、performance.now() で数える */
  private startAt = 0
  private endAt = 0
  private over = true
  private n = 0
  private sent = 0
  private got = 0
  private changed = false
  private last: Up | null = null
  private final: Up | null = null
  /** 部屋が受け取ったとわかるまで持っておく、準備と降参。どちらも、何試合目に押したか */
  private wants: number | null = null
  private quits = 0
  private rival = { score: 0, owed: 0 }

  constructor(private readonly app: App) {
    const sheet = (id: string, label: string, html: string): HTMLElement => { const e = document.createElement('section'); e.id = id; e.className = 'sheet'; e.setAttribute('aria-label', label); e.innerHTML = html; document.body.append(e); return e }
    const pick = (name: string, label: string, items: [string, string][], on: string): string => `<fieldset class="pick"><legend class="sr">${label}</legend>${items.map(([v, t]) => `<label><input type="radio" name="${name}" value="${v}"${v === on ? ' checked' : ''}>${t}</label>`).join('')}</fieldset>`
    this.lobby = sheet('lobby', '対戦', `<h2>対戦</h2>
${pick('size', '箱の広さ', WIDES.map(n => [`${n}`, `${n}×${n}`]), String(app.saved.wide))}${pick('rule', 'ルール', Object.entries(RULE), 'junk')}
<button id="make" class="drop">部屋を作る</button>
<form id="join"><input name="room" inputmode="numeric" autocomplete="off" maxlength="6" pattern="[0-9]{6}" required placeholder="部屋番号" aria-label="部屋番号"><button>入る</button></form>
<p class="note" role="status"></p>
<button class="text back">もどる</button>`)
    this.table = sheet('room', '部屋', `<p class="kind"></p><b class="number" aria-label="部屋番号"></b>
<button id="ready" class="drop">はじめる</button><button id="invite" class="drop"></button>
<p class="note" role="status"></p>
<button class="text back">やめる</button>`)
    this.count = document.createElement('b'); this.count.id = 'count'; this.count.hidden = true; document.body.append(this.count)
    const $ = (s: string): HTMLElement => document.querySelector<HTMLElement>(s)!
    $('#make').onclick = () => void this.make()
    $('#join').onsubmit = e => { e.preventDefault(); this.enter($('#join').querySelector('input')!.value) }
    $('#lobby .back').onclick = $('#room .back').onclick = () => this.leave()
    $('#ready').onclick = () => this.start()
    $('#invite').onclick = () => void this.invite()
    const add = (to: string, id: string, text: string, act: () => void): void => { const b = document.createElement('button'); b.id = id; b.className = 'text'; b.textContent = text; b.onclick = act; $(to).append(b) }
    add('#paused .row', 'quit', '降参する', () => { this.quits = this.match; this.link?.send({ t: 'quit', game: this.match }); app.setPaused(false) })
    add('#over', 'exit', '部屋を出る', () => this.leave())
    document.addEventListener('visibilitychange', () => { if (!this.link) return; this.link.send({ t: document.hidden ? 'away' : 'back' }); if (!document.hidden) this.link.nudge() })
  }

  // ---- 入口と部屋 ----

  open(room: string): void {
    this.app.arena = this
    document.body.classList.add('online')
    if (/^\d{6}$/.test(room)) this.enter(room); else this.sheet(this.lobby, room ? NO.none : '')
  }

  /** 開いている画面を一つに替える */
  private sheet(s: HTMLElement, note = ''): void {
    for (const e of document.querySelectorAll('.sheet.open')) e.classList.remove('open')
    s.classList.add('open'); s.querySelector('.note')!.textContent = note
    this.app.layout()
  }

  private async make(): Promise<void> {
    const b = this.lobby.querySelector<HTMLButtonElement>('#make')!, of = (n: string): string => this.lobby.querySelector<HTMLInputElement>(`[name=${n}]:checked`)!.value
    b.disabled = true
    try {
      const r = await fetch(`/room?wide=${of('size')}&rule=${of('rule')}`, { method: 'POST' })
      if (!r.ok) throw new Error(String(r.status))
      const { room } = (await r.json()) as { room: string }
      if (this.app.arena === this) this.enter(room)
    } catch (e) { console.warn(e); this.lobby.querySelector('.note')!.textContent = FAILED }
    b.disabled = false
  }

  private enter(room: string): void {
    this.link?.close()
    this.number = room; this.room = null; this.match = 0; this.over = true; this.last = this.final = this.wants = null; this.quits = 0
    history.replaceState(null, '', `${location.pathname}?room=${room}`)
    this.table.querySelector('.number')!.textContent = room
    this.sheet(this.table); this.refresh()
    this.link = new Link(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/room/${room}`, () => ({ t: 'hello', v: VERSION, key: myKey(), game: this.match }), m => this.hear(m), on => this.linked(on))
  }

  /** 部屋を出て、最初の画面へ戻る */
  private leave(note = ''): void {
    this.link?.send({ t: 'leave' }); this.link?.close(); this.link = null; this.over = true
    const { app } = this
    history.replaceState(null, '', location.pathname)
    document.body.classList.remove('duel'); this.count.hidden = true
    app.audio.resume(); app.stage.widen(app.saved.wide); app.show('start')
    if (note) { this.sheet(this.lobby, note); return }
    app.arena = null
    document.body.classList.remove('online')
    for (const e of [this.lobby, this.table]) e.classList.remove('open')
    app.layout()
  }

  private async invite(): Promise<void> {
    const url = `${location.origin}${location.pathname}?room=${this.number}`, note = this.table.querySelector('.note')!
    try {
      if (this.shares) await navigator.share({ url })
      else { await navigator.clipboard.writeText(url); note.textContent = 'コピーしました' }
    } catch (e) { if ((e as Error).name !== 'AbortError') note.textContent = '番号を伝えてください' }
  }
  private get shares(): boolean { return matchMedia('(pointer: coarse)').matches && !!navigator.share }

  /** 部屋と結果の画面を、いまの様子に合わせる */
  private refresh(): void {
    const r = this.room, set = (id: string, on: boolean, text?: string): void => { const b = document.getElementById(id) as HTMLButtonElement; b.hidden = !on; if (text !== undefined) b.textContent = text }
    const alone = r?.rival === 'none', wait = !!r?.ready
    this.table.querySelector('.kind')!.textContent = r ? `${r.wide}×${r.wide}　${RULE[r.rule]}` : ''
    set('invite', alone, this.shares ? 'リンクを送る' : 'リンクをコピー')
    set('ready', !!r && !alone && !wait)
    if (this.table.classList.contains('open')) this.table.querySelector('.note')!.textContent = !r ? 'つないでいます' : alone || wait ? WAIT : ''
    if (!this.match) return
    set('again', !alone && !wait)
    if (this.over && (alone || wait)) document.getElementById('rtotal')!.textContent = alone ? 'あいてが部屋を出ました' : WAIT
    this.app.layout()
  }

  // ---- 部屋からの知らせ ----

  private linked(on: boolean): void {
    if (on) {
      this.app.unsay(LOST)
      if (document.hidden) this.link?.send({ t: 'away' })
      // 切れている間に進んだ分。どちらも合計や最後の姿なので、二度届いてもよい
      if (this.last) this.link?.send(this.last)
      if (this.final) this.link?.send(this.final)
      if (this.quits && !this.over) this.link?.send({ t: 'quit', game: this.quits })
    } else if (!this.over) this.app.say(LOST, Infinity)
    else if (this.table.classList.contains('open')) this.table.querySelector('.note')!.textContent = LOST
  }

  private hear(m: Down): void {
    const { app } = this
    if (m.t === 'no') { this.link?.close(); this.link = null; this.leave(NO[m.why]); return }
    if (m.t === 'room') {
      // 押した「はじめる」が、切れていて届いていなかった
      if (this.wants === m.game && !m.ready) { m.ready = true; this.link?.send({ t: 'ready' }) } else if (this.wants !== m.game) this.wants = null
      this.room = m; this.refresh(); return
    }
    if (m.t === 'start') { if (m.game !== this.match) this.begin(m); return }
    if (m.t === 'end' && m.game > this.match && this.room) this.missed(m)
    if (m.game !== this.match || this.over) return
    switch (m.t) {
      case 'rival': this.rival = m; this.hud.draw(unpack(m.pile, WIDE)); return
      case 'junk': if (m.total > this.got) { app.game.receive(m.total - this.got); this.got = m.total; this.changed = true } return
      // 眠っていた端末の時計は遅れる。届くまでの遅れも含め、いちばん早い見積もりが正しい
      case 'time': this.endAt = Math.min(this.endAt, performance.now() + m.left); return
      case 'gone': if (m.on) app.say(AWAY, Infinity); else app.unsay(AWAY); return
      case 'end': {
        this.over = true; this.quits = 0
        for (const t of [AWAY, STUCK, LOST]) app.unsay(t)
        this.count.hidden = true
        app.game.close()
        verdict(m.why === 'void' ? '中断しました' : m.win === 'you' ? 'かち' : m.win ? 'まけ' : '引き分け', m.you, m.rival,
          m.why === 'quit' && m.win === 'you' ? 'あいてが降参しました' : m.why === 'gone' ? (m.win === 'you' ? 'あいてが離れました' : 'つながりが切れました') : '')
        if (this.room) this.room.ready = false
        ;(document.getElementById('again') as HTMLButtonElement).hidden = false
        app.reveal()
      }
    }
  }

  private begin(m: Extract<Down, { t: 'start' }>): void {
    this.startAt = performance.now() + m.in; this.endAt = this.startAt + m.sec * 1000
    this.set(m.game, m.seed)
    this.frame()
  }
  /** 読み込み直すなどして見ていないうちに決まった試合。空の箱を置いて、結果だけを見せる */
  private missed(m: Extract<Down, { t: 'end' }>): void {
    this.startAt = this.endAt = performance.now()
    this.set(m.game, 0)
    this.rival.score = m.rival; document.getElementById('score')!.textContent = m.you.toLocaleString('ja-JP')
    document.getElementById('say')!.classList.remove('on')
  }
  /** 新しい箱を用意する */
  private set(game: number, seed: number): void {
    const { app } = this, { wide, rule } = this.room!, plate = BATTLE.plate[wide], junk = rule === 'junk'
    this.match = game; this.over = false
    this.n = this.sent = this.got = this.quits = 0; this.changed = false; this.last = this.final = this.wants = null; this.rival = { score: 0, owed: 0 }
    app.stage.widen(wide as Wide)
    app.startGame(seed, { plate, holdSec: BATTLE.holdSec, junk } satisfies Duel)
    if (junk) app.stage.expect(plateCells(plate))
    this.table.classList.remove('open')
    document.body.classList.add('duel')
    app.layout(); this.hud.draw([])
  }

  // ---- 試合 ----

  /** 「はじめる」と「もういちど」。二人がそろうと、部屋から始まりが届く */
  start(): void {
    this.link?.send({ t: 'ready' })
    if (this.room) { this.wants = this.room.game; this.room.ready = true; this.refresh() }
  }

  get waiting(): boolean { return !this.over && performance.now() < this.startAt }
  /** 描画を待たずに締める。期限のあとに押した手は受け付けない */
  close(): void { if (!this.over && performance.now() >= this.endAt) this.app.game.close() }

  get ended(): boolean { return this.over }

  shown(s: string): void { document.body.classList.toggle('duel', s === 'game') }

  heard(e: GameEvent): void {
    if (this.over) return
    if (e.type === 'attack') this.sent += e.plates
    else if (e.type === 'land' || e.type === 'clear' || e.type === 'junked') this.changed = true
    else if (e.type === 'over') {
      const lost = this.app.game.isStuck
      this.final = { t: lost ? 'lost' : 'done', game: this.match, score: e.score }
      this.changed = true
      if (lost) this.app.say(STUCK, Infinity)
    }
  }

  tick(): void {
    if (!this.changed || this.over) return
    this.changed = false
    const { score, owed, board } = this.app.game
    this.last = { t: 'turn', game: this.match, n: ++this.n, score, owed, sent: this.sent, pile: pack(board.blobs.values(), WIDE) }
    this.link?.send(this.last)
    if (this.final) this.link?.send(this.final)
  }

  frame(): void {
    if (this.over && this.app.over) return
    const now = performance.now(), g = this.app.game, wait = this.over ? 0 : this.startAt - now
    this.count.hidden = wait <= 0
    if (wait > 0) this.count.textContent = String(Math.ceil(wait / 1000))
    // 時間は実際の時刻で数える。描画が遅い端末でも、試合は長くならない
    const sec = Math.max(0, (this.endAt - Math.max(now, this.startAt)) / 1000)
    this.close()
    this.hud.show({ sec, left: g.left, owed: g.owed, theirs: this.rival.owed, score: this.rival.score })
  }
}
