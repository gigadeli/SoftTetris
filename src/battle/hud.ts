import type { V3 } from '../game/types'
import { picture, type Lump } from './picture'

const make = (tag: string, id: string, html: string): HTMLElement => { const e = document.createElement(tag); e.id = id; e.innerHTML = html; document.body.append(e); return e }
const digits = (n: number): string => n.toLocaleString('ja-JP')

/** 板の形。描画の側に、先に用意してもらうために渡す */
export const plateCells = ([w, d]: readonly [number, number]): V3[] => Array.from({ length: w * d }, (_, i) => [i % w, 0, Math.floor(i / w)] as const)

/** 結果の画面を書く。why は、点でも置けなくなったのでもなく決まったときの訳 */
export function verdict(title: string, mine: number, theirs: number, why = ''): void {
  const set = (id: string, t: string): void => { document.getElementById(id)!.textContent = t }
  document.querySelector('#over h2')!.textContent = title
  set('rscore', digits(mine)); set('rbest', `あいて ${digits(theirs)}`); set('rtotal', why)
}

/** 試合中の表示。残り時間、来ている板、あいての点と箱。自動の相手とも、友だちとも同じものを使う */
export class Hud {
  private readonly clock = make('div', 'clock', '<b role="timer"></b><p class="due"></p>')
  private readonly rival = make('aside', 'rival', '<p><span>あいて</span><b>0</b></p><p class="due"></p><canvas role="img" aria-label="あいての箱"></canvas>')
  private key = ''
  private lumps: readonly Lump[] = []
  constructor() { addEventListener('resize', () => this.draw()) }

  /** sec は試合の残り秒、left は一手の持ち時間の残り 0..1、owed と theirs はまだ落ちていない板 */
  show(v: { sec: number; left: number; owed: number; theirs: number; score: number }): void {
    const s = Math.ceil(v.sec), left = Math.ceil(v.left * 100), key = [s, left, v.owed, v.theirs, v.score].join()
    if (key === this.key) return
    this.key = key
    const clock = this.clock.querySelector('b')!
    clock.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
    clock.classList.toggle('soon', s <= 10)
    document.getElementById('dock')!.style.setProperty('--left', `${left}%`)
    this.due(this.clock, v.owed, '来ている板'); this.due(this.rival, v.theirs, 'あいてに来ている板')
    this.rival.querySelector('b')!.textContent = digits(v.score)
  }

  /** まだ落ちていない板を、枚数だけ並べる */
  private due(box: HTMLElement, n: number, label: string): void {
    const e = box.querySelector<HTMLElement>('.due')!
    if (e.dataset.n === String(n)) return
    e.dataset.n = String(n); e.setAttribute('aria-label', n ? `${label} ${n}枚` : '')
    e.innerHTML = '<i></i>'.repeat(Math.min(n, 6)) + (n > 6 ? `<span>${n}</span>` : '')
  }

  /** あいての箱を描く。省けば、前と同じ中身を今の大きさで描き直す */
  draw(lumps = this.lumps): void { this.lumps = lumps; picture(this.rival.querySelector('canvas')!, lumps) }
}
