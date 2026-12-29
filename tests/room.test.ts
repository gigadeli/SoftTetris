import { describe, expect, it } from 'vitest'
import { newTable, Room, TIME, type Post } from '../server/room'
import type { Wide } from '../src/game/types'
import { pack, readUp, unpack, VERSION, type Down, type Rule, type Up } from '../src/net/talk'

const KEYS = ['a', 'b', 'c'].map(c => c.repeat(32)) as [string, string, string]
type Of<T extends Down['t']> = Extract<Down, { t: T }>
/** 二人の端末に見立てて、部屋へ話しかける。got は、それぞれに届いた文 */
function table(rule: Rule = 'junk', wide: Wide = 4) {
  // 切れた席の alive は null、合図が途絶えた席は最後に届いた時刻の負の数。ほかは、いまも届いている
  const alive = (i: number): number | null => { const v = h.alive[i]!; return v === null ? null : v < 0 ? -v : h.now }
  let room = new Room(newTable(wide, rule, 0), alive, () => 0.5)
  const got: [Down[], Down[]] = [[], []], h = {
    now: 0, got, alive: [0, 0] as [number | null, number | null],
    get t() { return room.table }, get empty() { return room.empty },
    take() { for (const { to, m } of room.drain() as Post[]) got[to]!.push(m) },
    hello(who: number, game = 0, v = VERSION) { const r = room.join({ t: 'hello', v, key: KEYS[who]!, game }, h.now); if (typeof r === 'number') h.alive[r] = 0; h.take(); return r },
    say(i: number, m: Up) { room.heard(i, m, h.now); h.take() },
    turn(i: number, n: number, score: number, sent = 0) { h.say(i, { t: 'turn', game: room.table.game, n, score, sent, owed: 0, pile: [[1, n]] }) },
    left(i: number) { h.alive[i] = null; room.left(i, h.now); h.take() },
    wake() { const shut = room.wake(h.now); h.take(); return shut },
    get next() { return room.next },
    /** 目覚ましのとおりに起こしながら、時刻を進める */
    pass(ms: number): boolean { const to = h.now + ms; while (room.next <= to) { h.now = Math.max(h.now, room.next); if (h.wake()) return true } h.now = to; return false },
    of<T extends Down['t']>(i: number, t: T): Of<T>[] { return got[i]!.filter(m => m.t === t) as Of<T>[] },
    last<T extends Down['t']>(i: number, t: T): Of<T> | undefined { return h.of(i, t).at(-1) },
    /** 保存して読み直した部屋に入れ替える */
    reload() { room = new Room(JSON.parse(JSON.stringify(room.table)), alive) },
    play() { h.hello(0); h.hello(1); h.say(0, { t: 'ready' }); h.say(1, { t: 'ready' }); h.now += TIME.count },
    end: () => [h.last(0, 'end')?.win, h.last(1, 'end')?.win, h.last(0, 'end')?.why],
  }
  return h
}

describe('部屋に入る', () => {
  it('二人までで、三人目は断る。版が違うページも断る', () => {
    const h = table()
    expect([h.hello(0), h.last(0, 'room')!.rival, h.hello(1), h.last(0, 'room')!.rival, h.last(1, 'room')!.rival, h.hello(2), h.hello(2, 0, VERSION + 1)]).toEqual([0, 'none', 1, 'here', 'here', 'full', 'version'])
  })
  it('6×6から上の部屋には、その広さを知らない古いページを入れない', () => {
    for (const [wide, got] of [[4, 0], [5, 0], [6, 'version'], [7, 'version']] as const) { const h = table('junk', wide); expect([h.hello(0, 0, 1), h.hello(1, 0, 0)], `${wide}`).toEqual([got, 'version']); expect(h.hello(1)).toBe(got === 0 ? 1 : 0) }
  })
  it('リンクを送りに別のアプリへ移っても、同じ合い札なら席に戻る', () => {
    const h = table(); h.hello(0); h.left(0); h.now += 90_000
    expect(h.hello(1)).toBe(1); expect(h.last(1, 'room')!.rival).toBe('away')
    expect(h.hello(0)).toBe(0); expect(h.last(1, 'room')!.rival).toBe('here')
  })
  it('切れたまま20秒戻らない席は、始まる前なら別の人に渡す', () => {
    const h = table(); h.hello(0); h.hello(1); h.left(1); h.now += 19_000
    expect(h.hello(2)).toBe('full'); h.now += 1000; expect(h.hello(2)).toBe(1)
  })
  it('二人とも準備して、その場にいるときだけ、同じ並びで同時に始まる', () => {
    const h = table(); h.hello(0); h.hello(1); h.say(0, { t: 'ready' }); expect(h.last(0, 'room')!.ready).toBe(true); expect(h.of(0, 'start').length).toBe(0)
    h.say(0, { t: 'away' }); h.say(1, { t: 'ready' }); expect(h.of(1, 'start').length).toBe(0)
    h.say(0, { t: 'back' }); expect(h.last(0, 'start')).toEqual({ t: 'start', game: 1, seed: 2 ** 31, in: 3000, sec: 180 }); expect(h.last(1, 'start')).toEqual(h.last(0, 'start'))
  })
  it('準備したまま切れた人は、つなぎ直したときに始まる。知らせは一度だけ届く', () => {
    const h = table(); h.hello(0); h.hello(1); h.say(0, { t: 'ready' }); h.left(0); h.say(1, { t: 'ready' }); h.hello(0)
    expect([h.of(0, 'start').length, h.of(1, 'start').length]).toEqual([1, 1])
  })
  it('誰も何もしなければ10分で閉じる。作っただけの部屋は、空でも残る', () => {
    const h = table(); expect(h.empty).toBe(false); expect(h.pass(TIME.idle - 1)).toBe(false); expect(h.pass(1)).toBe(true)
  })
  it('二人とも出ると空になる', () => { const h = table(); h.hello(0); h.hello(1); h.say(0, { t: 'leave' }); expect(h.last(1, 'room')!.rival).toBe('none'); expect(h.empty).toBe(false); h.say(1, { t: 'leave' }); expect(h.empty).toBe(true) })
})

describe('板と盤面の受け渡し', () => {
  it('相手の点と盤面が届き、板は合計で伝わる', () => {
    const h = table(); h.play(); h.turn(0, 1, 110, 1); h.turn(0, 2, 520, 5)
    expect(h.last(1, 'rival')).toEqual({ t: 'rival', game: 1, score: 520, owed: 0, pile: [[1, 2]] }); expect(h.of(1, 'junk').map(m => m.total)).toEqual([1, 5]); expect(h.of(0, 'junk').length).toBe(0)
  })
  it('同じものが二度届いても、順が前後しても、板は増えない', () => {
    const h = table(); h.play(); h.turn(0, 2, 520, 5); h.turn(0, 2, 520, 5); h.turn(0, 1, 110, 1)
    expect(h.of(1, 'junk').map(m => m.total)).toEqual([5]); expect(h.of(1, 'rival').length).toBe(1)
  })
  it('切れている間に送られた板は、つなぎ直したときに届く', () => {
    const h = table(); h.play(); h.left(1); expect(h.last(0, 'gone')!.on).toBe(true); h.got[1].length = 0; h.turn(0, 1, 410, 4); h.got[1].length = 0
    h.now += 5000; h.hello(1, 1); expect(h.last(1, 'junk')!.total).toBe(4); expect(h.last(1, 'rival')!.score).toBe(410); expect(h.last(0, 'gone')!.on).toBe(false); expect(h.of(1, 'start').length).toBe(0)
  })
  it('スコアの勝負では、板を渡さない', () => { const h = table('score'); h.play(); h.turn(0, 1, 110, 1); expect(h.of(1, 'junk').length).toBe(0) })
  it('前の試合の文は、次の試合に混ざらない', () => {
    const h = table(); h.play(); h.turn(0, 9, 900, 9); h.say(0, { t: 'quit', game: 1 }); h.say(0, { t: 'ready' }); h.say(1, { t: 'ready' }); h.now += TIME.count; h.got[1].length = 0
    h.say(0, { t: 'turn', game: 1, n: 10, score: 990, sent: 12, owed: 0, pile: [] }); h.say(0, { t: 'lost', game: 1, score: 990 })
    expect(h.got[1]).toEqual([]); expect(h.t.phase).toBe('play'); h.turn(0, 1, 10, 0); expect(h.last(1, 'rival')!.score).toBe(10)
  })
})

describe('勝ち負け', () => {
  it('置けなくなった側が負ける。二人同時なら、先に届いた方の負け', () => {
    const h = table(); h.play(); h.turn(1, 1, 900); h.say(1, { t: 'lost', game: 1, score: 900 }); h.say(0, { t: 'lost', game: 1, score: 10 })
    expect(h.end()).toEqual(['you', 'rival', 'stuck']); expect(h.of(0, 'end').length).toBe(1); expect(h.last(0, 'end')).toMatchObject({ you: 0, rival: 900 })
  })
  it('時間切れは、二人の最後の手が片づいてから、点の高い方の勝ち', () => {
    const h = table(); h.play(); h.now += 180_000; h.say(0, { t: 'done', game: 1, score: 300 }); expect(h.t.phase).toBe('play'); h.say(1, { t: 'done', game: 1, score: 310 }); expect(h.end()).toEqual(['rival', 'you', 'time'])
    const d = table(); d.play(); d.now += 180_000; for (const i of [0, 1]) d.say(i, { t: 'done', game: 1, score: 40 }); expect(d.end()).toEqual([null, null, 'time'])
  })
  it('片づいた知らせが来なくても、15秒待てば、わかっている点で決める', () => {
    const h = table(); h.play(); h.turn(0, 1, 50); h.turn(1, 1, 20); h.pass(180_000 + TIME.grace - 1); expect(h.t.phase).toBe('play'); h.pass(1); expect(h.end()).toEqual(['you', 'rival', 'time'])
  })
  it('時間切れの間際に置けなくなったら、相手が先に片づいていても負け', () => { const h = table(); h.play(); h.say(0, { t: 'done', game: 1, score: 10 }); h.say(1, { t: 'lost', game: 1, score: 500 }); expect(h.end()).toEqual(['you', 'rival', 'stuck']) })
  it('スコアの勝負では、残った側が上回った時点か、片づいたときに決まる', () => {
    const h = table('score'); h.play(); h.say(0, { t: 'lost', game: 1, score: 300 }); expect(h.t.phase).toBe('play'); h.turn(1, 1, 300); expect(h.t.phase).toBe('play'); h.turn(1, 2, 310); expect(h.end()).toEqual(['rival', 'you', 'stuck'])
    const d = table('score'); d.play(); d.say(0, { t: 'lost', game: 1, score: 300 }); d.now += 180_000; d.say(1, { t: 'done', game: 1, score: 200 }); expect(d.end()).toEqual(['you', 'rival', 'time'])
  })
  it('降参した側と、試合中に出ていった側は負け', () => {
    const h = table(); h.play(); h.say(0, { t: 'quit', game: 1 }); expect(h.end()).toEqual(['rival', 'you', 'quit'])
    const d = table(); d.play(); d.say(1, { t: 'leave' }); expect([d.last(0, 'end')!.win, d.last(0, 'end')!.why, d.last(0, 'room')!.rival]).toEqual(['you', 'gone', 'none'])
  })
  it('終わったあとに二人が押すと、新しい試合になる', () => { const h = table(); h.play(); h.say(0, { t: 'quit', game: 1 }); h.say(0, { t: 'ready' }); expect(h.t.phase).toBe('over'); h.say(1, { t: 'ready' }); expect(h.last(1, 'start')!.game).toBe(2) })
})

describe('離れたとき', () => {
  it('切れたのと、隠れたのを合わせて20秒で負ける', () => {
    const h = table(); h.play(); h.say(0, { t: 'away' }); h.pass(12_000); h.say(0, { t: 'back' }); h.pass(30_000); h.left(0); h.alive[0] = null
    h.pass(7999); expect(h.t.phase).toBe('play'); h.pass(1); expect(h.end()).toEqual(['rival', 'you', 'gone'])
  })
  it('離れた長さは、次の試合に持ち越さない', () => {
    const h = table(); h.play(); h.say(0, { t: 'away' }); h.pass(15_000); h.say(0, { t: 'back' }); h.say(1, { t: 'quit', game: 1 }); h.say(0, { t: 'ready' }); h.say(1, { t: 'ready' }); h.pass(TIME.count)
    h.say(0, { t: 'away' }); h.pass(15_000); expect(h.t.phase).toBe('play')
  })
  it('二人とも離れたら、勝ち負けをつけない', () => { const h = table(); h.play(); h.say(0, { t: 'away' }); h.pass(3000); h.say(1, { t: 'away' }); h.pass(17_000); expect(h.end()).toEqual([null, null, 'void']) })
  it('切れたと知らされなくても、合図が途絶えれば離れたとみなす', () => {
    const h = table(); h.play(); h.alive[1] = null; h.pass(TIME.look); expect(h.last(0, 'gone')!.on).toBe(true); h.pass(TIME.away); expect(h.end()).toEqual(['you', 'rival', 'gone'])
  })
  it('途絶えた合図が、つなぎ直さずに戻っても、離れたままにはならない', () => {
    const h = table(); h.play(); h.alive[1] = null; h.pass(TIME.look); expect(h.last(0, 'gone')!.on).toBe(true); h.alive[1] = 0; h.pass(TIME.away); expect(h.last(0, 'gone')!.on).toBe(false); h.pass(TIME.away); expect(h.t.phase).toBe('play')
    h.left(1); h.now += 3000; h.turn(1, 1, 10); expect(h.last(0, 'gone')!.on).toBe(false); expect(h.last(0, 'rival')!.score).toBe(10)
  })
  it('読み込み直した人は負けになり、同じ席で次を待てる。始まってすぐなら、まだ入り直せる', () => {
    const h = table(); h.play(); h.now += 5000; h.left(0); expect(h.hello(0, 0)).toBe(0); expect(h.last(1, 'end')).toMatchObject({ win: 'you', why: 'gone' }); expect(h.last(0, 'room')!.rival).toBe('here')
    const d = table(); d.play(); d.left(0); d.now += 500; d.hello(0, 0); expect(d.t.phase).toBe('play'); expect(d.last(0, 'start')).toMatchObject({ game: 1, in: -500 })
  })
  it('決まったあとに戻った人にも、結果が届く', () => { const h = table(); h.play(); h.left(0); h.alive[0] = null; h.pass(TIME.away); h.got[0].length = 0; h.hello(0, 1); expect(h.last(0, 'end')).toMatchObject({ win: 'rival', why: 'gone' }) })
  it('部屋のプログラムが途中で入れ替わっても、保存した状態から続く', () => {
    const h = table(); h.play(); h.turn(0, 1, 110, 1); h.reload(); h.hello(0, 1); h.hello(1, 1); expect(h.last(1, 'junk')!.total).toBe(1); h.turn(0, 2, 220, 2); expect(h.last(1, 'junk')!.total).toBe(2); h.say(1, { t: 'lost', game: 1, score: 0 }); expect(h.end()).toEqual(['you', 'rival', 'stuck'])
  })
})

describe('期限と、届く順', () => {
  /** 5秒で離れ、期限は25秒。目覚ましが鳴る前に、別の文が届いたことにする */
  const gone = (at: number): ReturnType<typeof table> => { const h = table(); h.hello(0); h.hello(1); h.say(0, { t: 'ready' }); h.say(1, { t: 'ready' }); h.now = 5000; h.say(0, { t: 'away' }); h.now = at; return h }
  const acts: [string, (h: ReturnType<typeof table>) => void, unknown[] | null][] = [
    ['復帰', h => h.say(0, { t: 'back' }), null], ['つなぎ直し', h => h.hello(0, 1), null], ['相手の降参', h => h.say(1, { t: 'quit', game: 1 }), ['you', 'rival', 'quit']],
    ['相手の退出', h => h.say(1, { t: 'leave' }), ['you', 'rival', 'gone']], ['相手も切れる', h => h.left(1), null], ['見回り', h => h.wake(), null],
  ]
  it.each(acts)('%sが先に届いても、20秒を過ぎていれば負けは変わらない', (_, act, before) => {
    const h = gone(24_999); act(h); if (before) expect(h.end()).toEqual(before); else expect(h.t.phase).toBe('play')
    for (const at of [25_000, 25_001, 60_000]) { const g = gone(at); act(g); expect(g.end()).toEqual(['rival', 'you', 'gone']); expect([g.of(0, 'end').length > 0, g.of(1, 'end').length]).toEqual([true, 1]) }
  })
  it('12秒と8秒に分けて離れても、合わせて20秒で決まる', () => {
    for (const [ms, phase] of [[7999, 'play'], [8000, 'over']] as const) { const h = gone(17_000); h.say(0, { t: 'back' }); h.now += 5000; h.say(0, { t: 'away' }); h.now += ms; h.say(0, { t: 'back' }); expect(h.t.phase).toBe(phase) }
  })
  it('二人とも離れていたら、先に期限が来た時点の様子で決める', () => {
    const h = gone(24_000); h.say(1, { t: 'away' }); h.now = 50_000; h.say(1, { t: 'quit', game: 1 }); expect(h.end()).toEqual([null, null, 'void'])
  })
  it('集計の締め切りと離席の期限は、早いほうで決まる', () => {
    const play = (away: number): ReturnType<typeof table> => { const h = table(); h.play(); h.turn(0, 1, 50); h.now = h.t.endAt + away; h.say(0, { t: 'away' }); h.now = h.t.endAt + 60_000; h.say(1, { t: 'quit', game: 1 }); return h }
    expect(play(-5001).end()).toEqual(['rival', 'you', 'gone']); expect(play(-4999).end()).toEqual(['you', 'rival', 'time'])
  })
  it('一度決まった結果は、あとから届いた文で変わらない', () => {
    const h = table(); h.play(); h.say(0, { t: 'quit', game: 1 }); const was = JSON.stringify(h.t.end); h.say(1, { t: 'quit', game: 1 }); h.say(1, { t: 'lost', game: 1, score: 9 }); h.say(1, { t: 'leave' }); h.now += 99_000; h.wake(); expect(JSON.stringify(h.t.end)).toBe(was)
  })
  it('合図が戻った時刻は、見回った時刻ではなく、届いた時刻で数える', () => {
    const h = table(); h.play(); h.alive[1] = -3000; h.now = 12_000; h.wake(); expect(h.last(0, 'gone')!.on).toBe(true)
    h.alive[1] = -18_000; h.now = 24_500; h.wake(); expect([h.t.phase, h.t.seats[1]!.spent]).toEqual(['play', 15_000])
  })
  it('二人とも片づいたと早く言ってきても、終わりの時刻までは決めない', () => {
    const h = table(); h.play(); h.now = 7000; h.say(0, { t: 'done', game: 1, score: 50 }); h.now = 8000; h.say(1, { t: 'done', game: 1, score: 0 }); expect([h.t.phase, h.next]).toEqual(['play', TIME.look])
    h.pass(h.t.endAt - h.now - 1); expect(h.t.phase).toBe('play'); h.pass(1); expect(h.end()).toEqual(['you', 'rival', 'time'])
  })
  it('戻った人とつなぎ直した人には、残り時間を知らせる', () => {
    const h = table(); h.play(); h.now = 10_000; h.say(0, { t: 'away' }); h.now = 12_000; h.say(0, { t: 'back' }); expect(h.last(0, 'time')).toEqual({ t: 'time', game: 1, left: 171_000 })
    h.left(1); h.now = 13_000; h.hello(1, 1); expect(h.last(1, 'time')!.left).toBe(170_000)
  })
})

describe('開き直したとき', () => {
  const kinds = (h: ReturnType<typeof table>, i: number): string[] => h.got[i]!.map(m => m.t)
  it('準備したまま開き直しても、広さとルールが始まりより先に届く', () => {
    for (const again of [false, true]) {
      const h = table('score', 5); h.hello(0); h.hello(1); if (again) { h.say(0, { t: 'ready' }); h.say(1, { t: 'ready' }); h.now += 5000; h.say(0, { t: 'quit', game: 1 }) }
      h.say(0, { t: 'ready' }); h.left(0); h.say(1, { t: 'ready' }); h.got[0].length = 0; h.hello(0)
      expect(h.got[0][0]).toMatchObject({ t: 'room', wide: 5, rule: 'score' }); expect(kinds(h, 0)).toContain('start'); expect(h.last(0, 'start')).toEqual(h.last(1, 'start')); expect(h.last(0, 'start')!.game).toBe(again ? 2 : 1)
    }
  })
  it.each([[1999, 'play'], [2000, 'over'], [2001, 'over']] as const)('始まって %i ミリ秒なら %s', (ms, phase) => {
    const h = table(); h.play(); h.now += ms; h.left(0); h.got[0].length = 0; h.hello(0, 0); expect(h.t.phase).toBe(phase); expect(h.got[0][0]!.t).toBe('room')
    if (phase === 'over') expect(h.last(0, 'end')).toMatchObject({ game: 1, win: 'rival', why: 'gone' }); else expect(h.of(0, 'start').length).toBe(1)
  })
  it('一手でも着いていれば、始まってすぐでも、開き直しは負けになる', () => {
    const h = table(); h.play(); h.now += 1200; h.turn(0, 1, 10); h.left(0); h.now += 200; h.hello(0, 0); expect(h.end()).toEqual(['rival', 'you', 'gone'])
    const d = table(); d.play(); d.now += 1200; d.turn(0, 1, 10); d.left(0); d.now += 200; d.hello(0, 1); expect(d.t.phase).toBe('play')
  })
  it('離れている間に決まった試合も、開き直した本人には届く。席を引き継いだ人には届かない', () => {
    const h = table(); h.play(); h.now += 5000; h.left(0); h.say(1, { t: 'quit', game: 1 }); h.got[0].length = 0; h.hello(0, 0)
    expect(kinds(h, 0)).toEqual(['room', 'end', 'room']); expect(h.last(0, 'end')).toMatchObject({ game: 1, win: 'you', why: 'quit' })
    h.left(0); h.now += 20_000; h.got[0].length = 0; expect(h.hello(2, 0)).toBe(0); h.left(0); h.hello(2, 0); expect(h.of(0, 'end').length).toBe(0)
  })
})

describe('待っている間に黙った席', () => {
  it('準備した人が黙っていたら始めず、戻れば始まる', () => {
    const h = table(); h.hello(0); h.hello(1); h.say(0, { t: 'ready' }); h.alive[0] = -1000; h.now = 60_000; h.say(1, { t: 'ready' })
    expect([h.t.phase, h.last(1, 'room')!.rival, h.next]).toEqual(['wait', 'away', 65_000]); h.pass(20_000); expect(h.t.phase).toBe('wait')
    h.alive[0] = 0; h.pass(5000); expect(h.t.phase).toBe('play'); expect(h.of(0, 'start').length).toBe(1)
  })
  it('20秒黙った席は、次の人に渡す', () => {
    for (const [now, got] of [[20_999, 'full'], [21_000, 0]] as const) { const h = table(); h.hello(0); h.hello(1); h.alive[0] = -1000; h.now = now; expect(h.hello(2)).toBe(got) }
  })
  it('リンクを送りに隠れている人の席は、つながっているかぎり渡さない', () => {
    const h = table(); h.hello(0); h.now = 1000; h.say(0, { t: 'away' }); h.alive[0] = -1000; h.now = 90_000; expect(h.hello(1)).toBe(1); expect(h.last(1, 'room')!.rival).toBe('away')
    expect(h.hello(2)).toBe('full'); h.say(0, { t: 'back' }); expect(h.last(1, 'room')!.rival).toBe('here')
    h.say(0, { t: 'away' }); h.left(0); h.now += 20_000; expect(h.hello(2)).toBe(0)
  })
  it('ふだんは、待っている部屋を起こさない', () => {
    const h = table(); h.hello(0); h.hello(1); expect(h.next).toBe(TIME.idle); h.say(0, { t: 'ready' }); h.left(1); expect(h.next).toBe(TIME.idle); h.hello(1); h.now += 9000; h.play(); h.say(0, { t: 'quit', game: 1 }); expect(h.next).toBe(h.t.idleAt)
  })
})

describe('届いた文を読む', () => {
  const turn = { t: 'turn', game: 1, n: 1, sent: 0, score: 10, owed: 0, pile: [[0, 1, 2], [6, 40]] }
  it('正しい形だけを通し、余分な中身は落とす', () => {
    expect(readUp(JSON.stringify({ ...turn, extra: 1 }))).toEqual(turn); expect(readUp('{"t":"ready","x":1}')).toEqual({ t: 'ready' })
    expect(readUp(JSON.stringify({ t: 'hello', v: 1, key: KEYS[0], game: 0 }))).not.toBeNull()
  })
  it.each(['', 'null', '[]', '7', '{', '{"t":"end"}', '{"t":"hello","v":1,"key":"短い","game":0}', '{"t":"quit"}', '{"t":"done","game":1,"score":"9"}',
    ...[{ score: -1 }, { score: 1.5 }, { score: 1e12 }, { n: null }, { pile: 'x' }, { pile: [[7, 1]] }, { pile: [[0]] }, { pile: [[0, 999]] }, { pile: [[0, '<b>']] }, { pile: Array.from({ length: 393 }, () => [0, 1]) }, { pile: [[0, ...Array.from({ length: 393 }, () => 1)]] }].map(v => JSON.stringify({ ...turn, ...v })), ' '.repeat(9000), JSON.stringify({ t: 'ready', x: 'あ'.repeat(3000) })])('形が違うものは捨てる %#', text => { expect(readUp(text)).toBeNull() })
  it('文字でないものは捨てる', () => { expect(readUp(new ArrayBuffer(8))).toBeNull() })
  it.each([4, 5, 6, 7])('盤面は、詰めて開いても変わらない (%i)', wide => {
    const b = [{ color: 6, cells: [[0, 0, 0], [wide - 1, 5, wide - 1]] as [number, number, number][] }, { color: 2, cells: [[1, 2, 3]] as [number, number, number][] }]
    expect(unpack(pack(b, wide), wide)).toEqual(b); expect(readUp(JSON.stringify({ ...turn, pile: pack(b, wide) }))).not.toBeNull()
  })
  it.each([5, 6, 7])('%i×の箱をすき間なく埋めた盤面でも、決めた大きさに収まる', w => {
    const full = Array.from({ length: w * w * 7 }, (_, i) => ({ color: 5, cells: [[i % w, Math.floor(i / w / w), Math.floor(i / w) % w] as [number, number, number]] }))
    expect(readUp(JSON.stringify({ ...turn, pile: pack(full, w) }))).not.toBeNull()
  })
})
