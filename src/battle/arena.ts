import type { App, Arena } from '../app/app'
import { Game, type Duel, type GameEvent } from '../game/game'
import { WIDE, type V3 } from '../game/types'
import { BATTLE } from '../tuning'
import './arena.css'
import { Bot, type Skill } from './bot'
import { Match } from './match'
import { picture } from './picture'

const SKILLS: Record<string, [label: string, Skill]> = {
  easy: ['ゆっくり', { think: 7, miss: 16 }], normal: ['ふつう', { think: 4, miss: 14 }], hard: ['速い', { think: 2.2, miss: 6 }], idle: ['何もしない', { think: Infinity, miss: 0 }],
}

/** 対戦の試作(?battle)。相手は自動で、通信はしない。板の重さと間隔を遊びながら決めるための画面 */
export function openArena(app: App): void { app.arena = new Practice(app); app.show('start') }

class Practice implements Arena {
  private match: Match | null = null
  private theirs: Game | null = null
  private bot: Bot | null = null
  private shownKey = ''
  private readonly hud: HTMLElement
  private readonly rival: HTMLElement
  private readonly panel: HTMLElement

  constructor(private app: App) {
    const make = (tag: string, id: string, html: string): HTMLElement => { const e = document.createElement(tag); e.id = id; e.innerHTML = html; document.body.append(e); return e }
    this.hud = make('div', 'clock', '<b role="timer"></b><p class="due"></p>')
    this.rival = make('aside', 'rival', '<p><span>あいて</span><b>0</b></p><p class="due"></p><canvas role="img" aria-label="あいての箱"></canvas>')
    this.panel = make('div', 'arena', `<label>相手<select name="skill">${Object.entries(SKILLS).map(([k, [t]]) => `<option value="${k}">${t}</option>`).join('')}</select></label>
<label>ルール<select name="rule"><option value="junk">じゃまあり</option><option value="score">スコア</option></select></label>
<label>板<select name="plate"><option value="">標準</option><option value="2x2">2×2</option><option value="2x3">2×3</option><option value="3x3">3×3</option></select></label>
<label>時間<select name="sec"><option value="">標準</option><option value="60">1分</option><option value="180">3分</option><option value="300">5分</option></select></label>
<label>持ち時間<select name="hold"><option value="10">10秒</option><option value="7">7秒</option><option value="15">15秒</option><option value="0">なし</option></select></label>
<div><button data-junk="1">板を1枚受ける</button><button data-junk="3">3枚</button></div>`)
    this.field('skill').value = 'normal'
    this.field('skill').onchange = () => { if (this.bot) this.bot.skill = this.skill }
    for (const b of this.panel.querySelectorAll<HTMLElement>('[data-junk]')) b.onclick = () => { b.blur(); if (this.match && !this.match.result) app.game.receive(+b.dataset.junk!) }
    // 選んだあとの矢印キーやSpaceが、選択欄ではなく遊びに届くように
    for (const s of this.panel.querySelectorAll('select')) s.addEventListener('change', () => s.blur())
    addEventListener('resize', () => this.draw())
  }
  private field(name: string): HTMLSelectElement { return this.panel.querySelector(`[name=${name}]`)! }
  private get skill(): Skill { return SKILLS[this.field('skill').value]![1] }

  start(): void {
    const { app } = this, seed = (Math.random() * 2 ** 32) >>> 0, size = this.field('plate').value
    const plate = size ? (size.split('x').map(Number) as [number, number]) : BATTLE.plate[WIDE]!, junk = this.field('rule').value === 'junk'
    const duel: Duel = { plate, holdSec: +this.field('hold').value, junk }
    app.startGame(seed, duel)
    if (junk) app.stage.expect(Array.from({ length: plate[0] * plate[1] }, (_, i) => [i % plate[0], 0, Math.floor(i / plate[0])] as V3))
    this.theirs = new Game(seed, duel)
    this.bot = new Bot(this.theirs, this.skill, seed)
    this.match = new Match({ mine: app.game, theirs: this.theirs }, +this.field('sec').value || BATTLE.matchSec[WIDE]!, junk)
    this.shownKey = ''
    document.body.classList.add('duel')
    app.layout(); this.draw(); this.frame(0)
  }

  shown(s: string): void { document.body.classList.toggle('duel', s === 'game'); document.body.classList.add('arena'); if (s !== 'game') this.match = null }

  heard(e: GameEvent): void { this.match?.heard('mine', e) }

  tick(): void {
    const { match: m, theirs: g } = this
    if (!m || !g) return
    if (!m.result) {
      this.bot!.tick(); g.tick()
      let changed = false
      for (const e of g.drain()) { m.heard('theirs', e); changed ||= e.type === 'land' || e.type === 'clear' || e.type === 'junked' }
      if (changed) this.draw()
    }
    if (m.judge()) this.finish(m)
  }

  frame(sec: number): void {
    const { match: m, app, theirs } = this
    if (!m || !theirs) return
    m.pass(sec)
    const s = Math.ceil(m.left), left = Math.ceil(app.game.left * 100), key = [s, left, app.game.owed, theirs.owed, theirs.score].join()
    if (key === this.shownKey) return
    this.shownKey = key
    const clock = this.hud.querySelector('b')!
    clock.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
    clock.classList.toggle('soon', s <= 10)
    document.getElementById('dock')!.style.setProperty('--left', `${left}%`)
    this.due(this.hud, app.game.owed, '来ている板'); this.due(this.rival, theirs.owed, 'あいてに来ている板')
    this.rival.querySelector('b')!.textContent = theirs.score.toLocaleString('ja-JP')
  }

  /** まだ落ちていない板を、枚数だけ並べる */
  private due(box: HTMLElement, n: number, label: string): void {
    const e = box.querySelector<HTMLElement>('.due')!
    if (e.dataset.n === String(n)) return
    e.dataset.n = String(n); e.setAttribute('aria-label', n ? `${label} ${n}枚` : '')
    e.innerHTML = '<i></i>'.repeat(Math.min(n, 6)) + (n > 6 ? `<span>${n}</span>` : '')
  }

  private draw(): void { if (this.theirs) picture(this.rival.querySelector('canvas')!, this.theirs.board) }

  private finish(m: Match): void {
    const r = m.result!, over = document.getElementById('over')!, set = (id: string, t: string): void => { document.getElementById(id)!.textContent = t }
    over.querySelector('h2')!.textContent = r.win === 'mine' ? 'かち' : r.win ? 'まけ' : '引き分け'
    set('rscore', r.scores.mine.toLocaleString('ja-JP')); set('rbest', `あいて ${r.scores.theirs.toLocaleString('ja-JP')}`); set('rtotal', '')
    this.draw(); this.app.reveal()
  }
}
