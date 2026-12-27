import type { Wide } from '../src/game/types'
import { VERSION, type Down, type Rule, type Turned, type Up, type Why } from '../src/net/talk'
import { BATTLE } from '../src/tuning'

/** 決まりの時間 ms */
export const TIME = {
  count: 3000,      // そろってから始まるまで
  away: 20_000,     // 一試合で離れていてよい合計
  grace: 15_000,    // 時間切れのあと、最後の手が片づくのを待つ長さ
  silent: 8000,     // 合図がこれだけ途絶えたら、切れたとみなす
  look: 5000,       // 試合中に、途絶えていないかを見る間隔
  idle: 600_000,    // 誰も何もしない部屋を閉じるまで
  late: 2000,       // 始まりの知らせを受け損ねた人が、入り直せる長さ
}

export type Seat = {
  key: string
  /** つながっているか、画面が隠れているか */
  here: boolean; hidden: boolean
  /** 離れた時刻と、この試合で離れていた合計 */
  since: number | null; spent: number
  /** 最後に何か届いた時刻 */
  seen: number
  ready: boolean
  /** この試合で届いた最後の番号、送った板の合計、置けなくなったか、最後の手まで片づいたか */
  n: number; sent: number; out: boolean; done: boolean
} & Turned
type End = { win: number | null; why: Why; scores: [number, number] }
export type Table = {
  wide: Wide; rule: Rule; phase: 'wait' | 'play' | 'over'
  game: number; seed: number; startAt: number; endAt: number; idleAt: number; lookAt: number
  /** 誰かが一度でも入ったか */
  used: boolean
  seats: [Seat | null, Seat | null]; end: End | null
}
export type Post = { to: number; m: Down }

export const newTable = (wide: Wide, rule: Rule, now: number): Table =>
  ({ wide, rule, phase: 'wait', game: 0, seed: 0, startAt: 0, endAt: 0, idleAt: now + TIME.idle, lookAt: 0, used: false, seats: [null, null], end: null })

/**
 * 一つの部屋の規則。人数、始まり、時間切れ、離れた人、勝ち負けを決め、板と盤面を相手へ渡す。
 * 時刻はいつも外から受け取り、送る文は post にためる。通信も保存も知らない
 */
export class Room {
  private post: Post[] = []
  constructor(readonly table: Table, private readonly random: () => number = Math.random) {}

  /** たまった文を取り出す */
  drain(): Post[] { const p = this.post; this.post = []; return p }
  /** 入った人が、みな出ていったか */
  get empty(): boolean { return this.table.used && this.table.seats.every(s => !s) }

  /** 席に着く。前と同じ合い札なら、元の席へ戻る。座れたら席の番号を返す */
  join(m: Extract<Up, { t: 'hello' }>, now: number): number | 'version' | 'full' {
    const t = this.table
    if (m.v !== VERSION) return 'version'
    let i = t.seats.findIndex(s => s?.key === m.key)
    if (i < 0) {
      // 空いた席か、離れたまま戻らない人の席。試合中の席は渡さない
      i = t.seats.findIndex(s => !s)
      if (i < 0 && t.phase !== 'play') i = t.seats.findIndex(s => s!.since !== null && !s!.here && now - s!.since >= TIME.away)
      if (i < 0) return 'full'
      t.seats[i] = { key: m.key, here: true, hidden: false, since: null, spent: 0, seen: now, ready: false, n: 0, sent: 0, out: false, done: false, score: 0, owed: 0, pile: [] }
    }
    const s = t.seats[i]!
    s.here = true; s.hidden = false; s.seen = now
    t.idleAt = now + TIME.idle; t.used = true
    // 読み込み直すと盤面は戻せない。始まってすぐなら、まだ間に合う
    const fresh = m.game !== t.game, late = now >= t.startAt + TIME.late
    if (t.phase === 'play' && fresh && late) this.settle(1 - i, 'gone', now)
    this.back(i, now)
    // 準備を済ませたまま切れていた人が戻った
    if (this.begin(now)) return i
    this.tell()
    if (t.phase === 'play') {
      if (fresh) this.start(i, now)
      const r = t.seats[1 - i]!
      this.send(i, { t: 'rival', game: t.game, score: r.score, owed: r.owed, pile: r.pile })
      if (r.sent) this.send(i, { t: 'junk', game: t.game, total: r.sent })
      if (r.since !== null) this.send(i, { t: 'gone', game: t.game, on: true })
    } else if (t.phase === 'over' && !fresh) this.finish(i)
    return i
  }

  heard(i: number, m: Up, now: number): void {
    const t = this.table, s = t.seats[i]
    if (!s) return
    s.seen = now
    this.alive(i, now)
    switch (m.t) {
      case 'hello': return
      case 'ready':
        if (t.phase === 'play') return
        s.ready = true; t.idleAt = now + TIME.idle
        if (!this.begin(now)) this.tell()
        return
      case 'away': s.hidden = true; this.absent(i, now); return
      case 'back': s.hidden = false; this.back(i, now); if (!this.begin(now)) this.tell(); return
      case 'leave':
        if (t.phase === 'play') this.settle(1 - i, 'gone', now)
        t.seats[i] = null
        this.tell()
        return
    }
    if (t.phase !== 'play' || m.game !== t.game) return
    const r = 1 - i
    if (m.t === 'quit') { this.settle(r, 'quit', now); return }
    s.score = Math.max(s.score, m.score)
    if (m.t === 'turn') {
      if (m.n <= s.n) return
      s.n = m.n; s.owed = m.owed; s.pile = m.pile
      this.send(r, { t: 'rival', game: t.game, score: s.score, owed: s.owed, pile: s.pile })
      if (t.rule === 'junk' && m.sent > s.sent) { s.sent = m.sent; this.send(r, { t: 'junk', game: t.game, total: s.sent }) }
    } else if (m.t === 'lost') s.out = true
    else s.done = true
    this.judge(now)
  }

  /** つながりが切れた */
  left(i: number, now: number): void {
    const s = this.table.seats[i]
    if (!s?.here) return
    s.here = false
    this.absent(i, now)
  }

  /**
   * 目覚ましが鳴った。alive は、その席のつながりから最後に合図が届いた時刻で、つながりがなければ null。
   * 部屋を閉じるときだけ true を返す
   */
  wake(now: number, alive: (i: number) => number | null): boolean {
    const t = this.table
    if (t.phase !== 'play') return now >= t.idleAt
    // 途絶えていた合図が、同じつながりのまま戻っていた
    t.seats.forEach((s, i) => { const last = s!.here ? null : alive(i); if (last !== null && now - last < TIME.silent) this.alive(i, now) })
    if (now >= t.lookAt) {
      t.lookAt = now + TIME.look
      t.seats.forEach((s, i) => {
        if (!s?.here) return
        const last = alive(i), heard = Math.max(last ?? 0, s.seen)
        if (last === null || now - heard >= TIME.silent) this.left(i, last === null ? now : heard)
      })
    }
    const gone = t.seats.findIndex(s => s!.since !== null && now >= this.limit(s!))
    if (gone >= 0) this.settle(t.seats[1 - gone]!.since === null ? 1 - gone : null, t.seats[1 - gone]!.since === null ? 'gone' : 'void', now)
    else if (now >= t.endAt + TIME.grace) this.byScore(now)
    return false
  }
  /** 次に起きる時刻 */
  get next(): number {
    const t = this.table
    return t.phase !== 'play' ? t.idleAt : Math.min(t.lookAt, t.endAt + TIME.grace, ...t.seats.map(s => (s!.since === null ? Infinity : this.limit(s!))))
  }

  private limit(s: Seat): number { return s.since! + TIME.away - s.spent }
  private send(to: number, m: Down): void { this.post.push({ to, m }) }

  /** 離れたとみなした席から、また合図が届いた */
  private alive(i: number, now: number): void { const s = this.table.seats[i]!; if (!s.here) { s.here = true; this.back(i, now) } }

  private absent(i: number, now: number): void {
    const t = this.table, s = t.seats[i]!
    if (s.since !== null) return
    s.since = now
    if (t.phase === 'play') this.send(1 - i, { t: 'gone', game: t.game, on: true }); else this.tell()
  }
  private back(i: number, now: number): void {
    const t = this.table, s = t.seats[i]!
    if (s.since === null || !s.here || s.hidden) return
    s.spent += now - s.since; s.since = null
    if (t.phase === 'play') this.send(1 - i, { t: 'gone', game: t.game, on: false })
  }

  /** 部屋の様子を、それぞれの側から見た形で知らせる */
  private tell(): void {
    const t = this.table
    t.seats.forEach((s, i) => {
      const r = t.seats[1 - i]
      if (s) this.send(i, { t: 'room', wide: t.wide, rule: t.rule, rival: !r ? 'none' : r.since === null ? 'here' : 'away', ready: s.ready })
    })
  }

  /** 二人とも準備ができていて、その場にいれば始める */
  private begin(now: number): boolean {
    const t = this.table
    if (t.phase === 'play' || !t.seats.every(s => s?.ready && s.since === null)) return false
    t.phase = 'play'; t.end = null; t.game++
    t.seed = Math.floor(this.random() * 2 ** 32)
    t.startAt = now + TIME.count; t.endAt = t.startAt + BATTLE.matchSec[t.wide]! * 1000; t.lookAt = now + TIME.look
    for (const s of t.seats) Object.assign(s!, { spent: 0, n: 0, sent: 0, out: false, done: false, score: 0, owed: 0, pile: [], ready: false })
    this.start(0, now); this.start(1, now)
    return true
  }
  private start(i: number, now: number): void { const t = this.table; this.send(i, { t: 'start', game: t.game, seed: t.seed, in: t.startAt - now, sec: BATTLE.matchSec[t.wide]! }) }

  private judge(now: number): void {
    const t = this.table, [a, b] = t.seats as [Seat, Seat]
    if (t.rule === 'junk') { if (a.out !== b.out) { this.settle(a.out ? 1 : 0, 'stuck', now); return } }
    // スコアの勝負では、残った側が上回るまで続ける
    else if (a.out !== b.out) { const out = a.out ? 0 : 1; if (t.seats[1 - out]!.score > t.seats[out]!.score) { this.settle(1 - out, 'stuck', now); return } }
    if ((a.out || a.done) && (b.out || b.done)) this.byScore(now)
  }
  private byScore(now: number): void { const [a, b] = this.table.seats as [Seat, Seat]; this.settle(a.score === b.score ? null : a.score > b.score ? 0 : 1, 'time', now) }

  private settle(win: number | null, why: Why, now: number): void {
    const t = this.table
    t.phase = 'over'; t.idleAt = now + TIME.idle
    t.end = { win, why, scores: [t.seats[0]!.score, t.seats[1]!.score] }
    this.finish(0); this.finish(1)
  }
  private finish(i: number): void {
    const { end: e, game } = this.table
    if (e) this.send(i, { t: 'end', game, win: e.win === null ? null : e.win === i ? 'you' : 'rival', you: e.scores[i]!, rival: e.scores[1 - i]!, why: e.why })
  }
}
