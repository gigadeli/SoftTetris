import type { App, Arena } from '../app/app'
import { Game, type Duel, type GameEvent } from '../game/game'
import { WIDE } from '../game/types'
import { BATTLE } from '../tuning'
import './arena.css'
import { Bot, type Skill } from './bot'
import { Hud, plateCells, verdict } from './hud'
import { Match } from './match'

const SKILLS: Record<string, [label: string, Skill]> = {
  easy: ['ゆっくり', { think: 7, miss: 16 }], normal: ['ふつう', { think: 4, miss: 14 }], hard: ['速い', { think: 2.2, miss: 6 }], idle: ['何もしない', { think: Infinity, miss: 0 }],
}

/** 対戦の試作(?battle)。相手は自動で、通信はしない。板の重さと間隔を遊びながら決めるための画面 */
export function openArena(app: App): void { app.arena = new Practice(app); app.show('start') }

class Practice implements Arena {
  private match: Match | null = null
  private theirs: Game | null = null
  private bot: Bot | null = null
  private readonly hud = new Hud()
  private readonly panel: HTMLElement

  constructor(private app: App) {
    this.panel = document.createElement('div'); this.panel.id = 'arena'; document.body.append(this.panel)
    this.panel.innerHTML = `<label>相手<select name="skill">${Object.entries(SKILLS).map(([k, [t]]) => `<option value="${k}">${t}</option>`).join('')}</select></label>
<label>ルール<select name="rule"><option value="junk">じゃまあり</option><option value="score">スコア</option></select></label>
<label>板<select name="plate"><option value="">標準</option><option value="2x2">2×2</option><option value="2x3">2×3</option><option value="3x3">3×3</option></select></label>
<label>時間<select name="sec"><option value="">標準</option><option value="60">1分</option><option value="180">3分</option><option value="300">5分</option></select></label>
<label>持ち時間<select name="hold"><option value="10">10秒</option><option value="7">7秒</option><option value="15">15秒</option><option value="0">なし</option></select></label>
<div><button data-junk="1">板を1枚受ける</button><button data-junk="3">3枚</button></div>`
    this.field('skill').value = 'normal'
    this.field('skill').onchange = () => { if (this.bot) this.bot.skill = this.skill }
    for (const b of this.panel.querySelectorAll<HTMLElement>('[data-junk]')) b.onclick = () => { b.blur(); if (this.match && !this.match.result) app.game.receive(+b.dataset.junk!) }
    // 選んだあとの矢印キーやSpaceが、選択欄ではなく遊びに届くように
    for (const s of this.panel.querySelectorAll('select')) s.addEventListener('change', () => s.blur())
  }
  private field(name: string): HTMLSelectElement { return this.panel.querySelector(`[name=${name}]`)! }
  private get skill(): Skill { return SKILLS[this.field('skill').value]![1] }

  start(): void {
    const { app } = this, seed = (Math.random() * 2 ** 32) >>> 0, size = this.field('plate').value
    const plate = size ? (size.split('x').map(Number) as [number, number]) : BATTLE.plate[WIDE]!, junk = this.field('rule').value === 'junk'
    const duel: Duel = { plate, holdSec: +this.field('hold').value, junk }
    app.startGame(seed, duel)
    if (junk) app.stage.expect(plateCells(plate))
    this.theirs = new Game(seed, duel)
    this.bot = new Bot(this.theirs, this.skill, seed)
    this.match = new Match({ mine: app.game, theirs: this.theirs }, +this.field('sec').value || BATTLE.matchSec[WIDE]!, junk)
    document.body.classList.add('duel')
    app.layout(); this.draw(); this.frame(0)
  }

  get ended(): boolean { return !!this.match?.result }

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
    this.hud.show({ sec: m.left, left: app.game.left, owed: app.game.owed, theirs: theirs.owed, score: theirs.score })
  }

  private draw(): void { if (this.theirs) this.hud.draw([...this.theirs.board.blobs.values()]) }

  private finish(m: Match): void {
    const r = m.result!
    verdict(r.win === 'mine' ? 'かち' : r.win ? 'まけ' : '引き分け', r.scores.mine, r.scores.theirs)
    this.draw(); this.app.reveal()
  }
}
