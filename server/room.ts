import type { Wide } from '../src/game/types'
import { oldest, VERSION, type Down, type Rule, type Turned, type Up, type Why } from '../src/net/talk'
import { BATTLE } from '../src/tuning'

/** 決まりの時間 ms */
export const TIME = {
  count: 3000,      // そろってから始まるまで
  away: 20_000,     // 一試合で離れていてよい合計
  grace: 15_000,    // 時間切れのあと、最後の手が片づくのを待つ長さ
  silent: 8000,     // 合図がこれだけ途絶えたら、切れたとみなす
  look: 5000,       // 途絶えていないかを見る間隔
  idle: 600_000,    // 誰も何もしない部屋を閉じるまで
  late: 2000,       // 始まりの知らせを受け損ねた人が、入り直せる長さ。ちょうどは間に合わない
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
  /** 最後に出た試合。席を引き継いだ人へ、前の人の結果を見せないため */
  game: number
  /** この試合で届いた最後の番号、送った板の合計、置けなくなったか、最後の手まで片づいたか */
  n: number; sent: number; out: boolean; done: boolean
} & Turned
type End = { win: number | null; why: Why; scores: [number, number] }
export type Table = {
  wide: Wide; rule: Rule; phase: 'wait' | 'play' | 'over'
  /** lookAt は、次に途絶えていないかを見る時刻。見なくてよいときは 0 */
  game: number; seed: number; startAt: number; endAt: number; idleAt: number; lookAt: number
  /** 試合の長さ 秒。検査で短くしたときだけ入る */
  sec?: number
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
  /** alive は、その席のつながりから最後に合図が届いた時刻で、つながりがなければ null */
  constructor(readonly table: Table, private readonly alive: (i: number) => number | null, private readonly random: () => number = Math.random) {}

  /** たまった文を取り出す */
  drain(): Post[] { const p = this.post; this.post = []; return p }
  /** 入った人が、みな出ていったか */
  get empty(): boolean { return this.table.used && this.table.seats.every(s => !s) }

  /** 席に着く。前と同じ合い札なら、元の席へ戻る。座れたら席の番号を返す */
  join(m: Extract<Up, { t: 'hello' }>, now: number): number | 'version' | 'full' {
    const t = this.table
    if (m.v > VERSION || m.v < oldest(this.table.wide)) return 'version'
    this.due(now)
    let i = t.seats.findIndex(s => s?.key === m.key)
    if (t.phase !== 'play') this.watch(now, i)
    if (i < 0) {
      // 空いた席か、離れたまま戻らない人の席。試合中の席は渡さない
      i = t.seats.findIndex(s => !s)
      if (i < 0 && t.phase !== 'play') i = t.seats.findIndex(s => s!.since !== null && !s!.here && now - s!.since >= TIME.away)
      if (i < 0) return 'full'
      t.seats[i] = { key: m.key, here: true, hidden: false, since: null, spent: 0, seen: now, ready: false, game: 0, n: 0, sent: 0, out: false, done: false, score: 0, owed: 0, pile: [] }
    }
    const s = t.seats[i]!
    s.here = true; s.hidden = false; s.seen = now
    t.idleAt = now + TIME.idle; t.used = true
    // 読み込み直すと盤面は戻せない。始まってすぐで、まだ一手も着いていなければ間に合う
    const fresh = m.game !== t.game, late = now >= t.startAt + TIME.late
    if (t.phase === 'play' && fresh && (late || s.n > 0)) this.settle(1 - i, 'gone', now)
    this.back(i, now)
    // 決まったあとに戻った人へ。読み込み直して、どの試合に出ていたかを忘れていても届ける
    if (t.phase === 'over' && s.game === t.game && !this.post.some(p => p.to === i && p.m.t === 'end')) this.finish(i)
    // 準備を済ませたまま切れていた人が戻った
    const begun = this.begin(now)
    if (!begun) this.tell()
    // 開き直したページは、広さもルールも知らない。始まりや結果より先に届ける
    this.post.unshift({ to: i, m: this.view(i) })
    if (begun) return i
    if (t.phase === 'play') {
      if (fresh) this.start(i, now); else this.time(i, now)
      const r = t.seats[1 - i]!
      this.send(i, { t: 'rival', game: t.game, score: r.score, owed: r.owed, pile: r.pile })
      if (r.sent) this.send(i, { t: 'junk', game: t.game, total: r.sent })
      if (r.since !== null) this.send(i, { t: 'gone', game: t.game, on: true })
    }
    return i
  }

  heard(i: number, m: Up, now: number): void {
    const t = this.table, s = t.seats[i]
    if (!s) return
    this.due(now)
    s.seen = now
    if (!s.here) { s.here = true; this.back(i, now) }
    switch (m.t) {
      case 'hello': return
      case 'ready':
        if (t.phase === 'play') return
        s.ready = true; t.idleAt = now + TIME.idle
        this.watch(now, i)
        if (!this.begin(now)) this.tell()
        return
      case 'away': s.hidden = true; this.absent(i, now); return
      case 'back':
        s.hidden = false; this.back(i, now)
        if (t.phase === 'play') { this.time(i, now); return }
        this.watch(now, i)
        if (!this.begin(now)) this.tell()
        return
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
  left(i: number, now: number): void { this.due(now); this.cut(i, now) }

  /** 目覚ましが鳴った。部屋を閉じるときだけ true を返す */
  wake(now: number): boolean {
    const t = this.table
    if (t.phase === 'play') {
      this.look(now)
      if (now >= t.lookAt) t.lookAt = now + TIME.look
      this.due(now)
      return false
    }
    if (now >= t.idleAt) return true
    this.watch(now); this.begin(now)
    return false
  }
  /** 次に起きる時刻 */
  get next(): number {
    const t = this.table
    if (t.phase !== 'play') return t.lookAt ? Math.min(t.lookAt, t.idleAt) : t.idleAt
    return Math.min(t.lookAt, this.close, ...t.seats.map(s => this.limit(s!)))
  }

  /**
   * 過ぎた期限があれば、いちばん早いもので決める。届いた文は、これを済ませてから読む。
   * 目覚ましが遅れても、先に届いた復帰や降参で結果が変わらない
   */
  private due(now: number): void {
    const t = this.table
    if (t.phase !== 'play') return
    const [a, b] = t.seats.map(s => this.limit(s!)) as [number, number], gone = a <= b ? 0 : 1, at = Math.min(a, b)
    if (Math.min(at, this.close) > now) return
    if (at > this.close) { this.byScore(now); return }
    // その時点で相手も離れていたら、勝ち負けをつけない
    const r = t.seats[1 - gone]!.since, both = r !== null && r <= at
    this.settle(both ? null : 1 - gone, both ? 'void' : 'gone', now)
  }
  /** 離れたままでいられる期限 */
  private limit(s: Seat): number { return s.since === null ? Infinity : s.since + TIME.away - s.spent }
  /** 点で決める時刻。二人とも最後の手まで片づいていれば、終わりの時刻ちょうど */
  private get close(): number { const { seats, endAt } = this.table; return seats.every(s => s!.out || s!.done) ? endAt : endAt + TIME.grace }

  /** 合図が途絶えた席と、途絶えていた合図が同じつながりのまま戻った席を見つける。me は、いま話しかけてきた席 */
  private look(now: number, me = -1): void {
    const t = this.table
    t.seats.forEach((s, i) => {
      if (!s || i === me) return
      const last = this.alive(i)
      // 戻った時刻は、見回った時刻ではなく、合図が届いた時刻で数える
      if (!s.here && last !== null && last > s.since! && (t.phase !== 'play' || last < this.limit(s))) { s.here = true; this.back(i, last) }
      if (!s.here) return
      const heard = Math.max(last ?? 0, s.seen)
      // リンクを送りに別のアプリへ移った人は、隠れている間は合図を送らない。待っている間は席を取り上げない
      const excused = s.hidden && t.phase !== 'play'
      if (last === null || (now - heard >= TIME.silent && !excused)) this.cut(i, last === null ? now : heard)
    })
  }
  /** 試合の外での見回り。いつもは人が動いたときだけ見て、二人とも準備したのに始められない間だけ、くり返す */
  private watch(now: number, me = -1): void {
    const t = this.table
    this.look(now, me)
    t.lookAt = t.seats.every(s => s?.ready) && t.seats.some((s, i) => !s!.here && this.alive(i) !== null) ? now + TIME.look : 0
  }

  private send(to: number, m: Down): void { this.post.push({ to, m }) }

  private cut(i: number, at: number): void {
    const s = this.table.seats[i]
    if (!s?.here) return
    s.here = false
    this.absent(i, at)
  }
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
  private tell(): void { this.table.seats.forEach((s, i) => { if (s) this.send(i, this.view(i)) }) }
  private view(i: number): Down {
    const t = this.table, r = t.seats[1 - i]
    return { t: 'room', wide: t.wide, rule: t.rule, rival: !r ? 'none' : r.since === null ? 'here' : 'away', ready: t.seats[i]!.ready, game: t.game }
  }

  /** 二人とも準備ができていて、その場にいれば始める */
  private begin(now: number): boolean {
    const t = this.table
    if (t.phase === 'play' || !t.seats.every(s => s?.ready && s.since === null)) return false
    t.phase = 'play'; t.end = null; t.game++
    t.seed = Math.floor(this.random() * 2 ** 32)
    t.startAt = now + TIME.count; t.endAt = t.startAt + this.sec * 1000; t.lookAt = now + TIME.look
    for (const s of t.seats) Object.assign(s!, { spent: 0, game: t.game, n: 0, sent: 0, out: false, done: false, score: 0, owed: 0, pile: [], ready: false })
    this.start(0, now); this.start(1, now)
    return true
  }
  private start(i: number, now: number): void { const t = this.table; this.send(i, { t: 'start', game: t.game, seed: t.seed, in: t.startAt - now, sec: this.sec }) }
  private get sec(): number { return this.table.sec ?? BATTLE.matchSec[this.table.wide] }
  /** 残り時間を知らせる。眠っていた端末は、時計が遅れていることがある */
  private time(i: number, now: number): void { const t = this.table; this.send(i, { t: 'time', game: t.game, left: t.endAt - now }) }

  private judge(now: number): void {
    const t = this.table, [a, b] = t.seats as [Seat, Seat]
    if (t.rule === 'junk') { if (a.out !== b.out) { this.settle(a.out ? 1 : 0, 'stuck', now); return } }
    // スコアの勝負では、残った側が上回るまで続ける
    else if (a.out !== b.out) { const out = a.out ? 0 : 1; if (t.seats[1 - out]!.score > t.seats[out]!.score) { this.settle(1 - out, 'stuck', now); return } }
    // 二人とも置けなければ、もう点は動かない。片づいただけなら、終わりの時刻までは決めない
    if (a.out && b.out) this.byScore(now); else this.due(now)
  }
  private byScore(now: number): void { const [a, b] = this.table.seats as [Seat, Seat]; this.settle(a.score === b.score ? null : a.score > b.score ? 0 : 1, 'time', now) }

  private settle(win: number | null, why: Why, now: number): void {
    const t = this.table
    if (t.phase !== 'play') return
    t.phase = 'over'; t.idleAt = now + TIME.idle; t.lookAt = 0
    t.end = { win, why, scores: [t.seats[0]!.score, t.seats[1]!.score] }
    this.finish(0); this.finish(1)
  }
  private finish(i: number): void {
    const { end: e, game } = this.table
    if (e) this.send(i, { t: 'end', game, win: e.win === null ? null : e.win === i ? 'you' : 'rival', you: e.scores[i]!, rival: e.scores[1 - i]!, why: e.why })
  }
}
