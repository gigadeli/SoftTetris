import { describe, expect, it } from 'vitest'
import { newTable, Room, TIME, type Post } from '../server/room'
import { pack, readUp, unpack, VERSION, type Down, type Rule, type Up } from '../src/net/talk'

const KEYS = ['a', 'b', 'c'].map(c => c.repeat(32)) as [string, string, string]
type Of<T extends Down['t']> = Extract<Down, { t: T }>
/** 二人の端末に見立てて、部屋へ話しかける。got は、それぞれに届いた文 */
function table(rule: Rule = 'junk', wide: 4 | 5 = 4) {
  let room = new Room(newTable(wide, rule, 0), () => 0.5)
  const got: [Down[], Down[]] = [[], []], h = {
    now: 0, got, alive: [0, 0] as [number | null, number | null],
    get t() { return room.table },
    take() { for (const { to, m } of room.drain() as Post[]) got[to]!.push(m) },
    hello(who: number, game = 0, v = VERSION) { const r = room.join({ t: 'hello', v, key: KEYS[who]!, game }, h.now); h.take(); return r },
    say(i: number, m: Up) { room.heard(i, m, h.now); h.take() },
    turn(i: number, n: number, score: number, sent = 0) { h.say(i, { t: 'turn', game: room.table.game, n, score, sent, owed: 0, pile: [[1, n]] }) },
    left(i: number) { room.left(i, h.now); h.take() },
    /** 目覚ましのとおりに起こしながら、時刻を進める */
    pass(ms: number): boolean { const to = h.now + ms; while (room.next <= to) { h.now = Math.max(h.now, room.next); const shut = room.wake(h.now, i => (h.alive[i] === null ? null : h.now)); h.take(); if (shut) return true } h.now = to; return false },
    of<T extends Down['t']>(i: number, t: T): Of<T>[] { return got[i]!.filter(m => m.t === t) as Of<T>[] },
    last<T extends Down['t']>(i: number, t: T): Of<T> | undefined { return h.of(i, t).at(-1) },
    /** 保存して読み直した部屋に入れ替える */
    reload() { room = new Room(JSON.parse(JSON.stringify(room.table))) },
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
    const h = table(); expect(new Room(h.t).empty).toBe(false); expect(h.pass(TIME.idle - 1)).toBe(false); expect(h.pass(1)).toBe(true)
  })
  it('二人とも出ると空になる', () => { const h = table(); h.hello(0); h.hello(1); h.say(0, { t: 'leave' }); expect(h.last(1, 'room')!.rival).toBe('none'); expect(new Room(h.t).empty).toBe(false); h.say(1, { t: 'leave' }); expect(new Room(h.t).empty).toBe(true) })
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
    const d = table(); d.play(); for (const i of [0, 1]) d.say(i, { t: 'done', game: 1, score: 40 }); expect(d.end()).toEqual([null, null, 'time'])
  })
  it('片づいた知らせが来なくても、15秒待てば、わかっている点で決める', () => {
    const h = table(); h.play(); h.turn(0, 1, 50); h.turn(1, 1, 20); h.pass(180_000 + TIME.grace - 1); expect(h.t.phase).toBe('play'); h.pass(1); expect(h.end()).toEqual(['you', 'rival', 'time'])
  })
  it('時間切れの間際に置けなくなったら、相手が先に片づいていても負け', () => { const h = table(); h.play(); h.say(0, { t: 'done', game: 1, score: 10 }); h.say(1, { t: 'lost', game: 1, score: 500 }); expect(h.end()).toEqual(['you', 'rival', 'stuck']) })
  it('スコアの勝負では、残った側が上回った時点か、片づいたときに決まる', () => {
    const h = table('score'); h.play(); h.say(0, { t: 'lost', game: 1, score: 300 }); expect(h.t.phase).toBe('play'); h.turn(1, 1, 300); expect(h.t.phase).toBe('play'); h.turn(1, 2, 310); expect(h.end()).toEqual(['rival', 'you', 'stuck'])
    const d = table('score'); d.play(); d.say(0, { t: 'lost', game: 1, score: 300 }); d.say(1, { t: 'done', game: 1, score: 200 }); expect(d.end()).toEqual(['you', 'rival', 'time'])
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

describe('届いた文を読む', () => {
  const turn = { t: 'turn', game: 1, n: 1, sent: 0, score: 10, owed: 0, pile: [[0, 1, 2], [6, 40]] }
  it('正しい形だけを通し、余分な中身は落とす', () => {
    expect(readUp(JSON.stringify({ ...turn, extra: 1 }))).toEqual(turn); expect(readUp('{"t":"ready","x":1}')).toEqual({ t: 'ready' })
    expect(readUp(JSON.stringify({ t: 'hello', v: 1, key: KEYS[0], game: 0 }))).not.toBeNull()
  })
  it.each(['', 'null', '[]', '7', '{', '{"t":"end"}', '{"t":"hello","v":1,"key":"短い","game":0}', '{"t":"quit"}', '{"t":"done","game":1,"score":"9"}',
    ...[{ score: -1 }, { score: 1.5 }, { score: 1e12 }, { n: null }, { pile: 'x' }, { pile: [[7, 1]] }, { pile: [[0]] }, { pile: [[0, 999]] }, { pile: [[0, '<b>']] }, { pile: Array.from({ length: 201 }, () => [0, 1]) }, { pile: [[0, ...Array.from({ length: 201 }, () => 1)]] }].map(v => JSON.stringify({ ...turn, ...v })), ' '.repeat(9000)])('形が違うものは捨てる %#', text => { expect(readUp(text)).toBeNull() })
  it('文字でないものは捨てる', () => { expect(readUp(new ArrayBuffer(8))).toBeNull() })
  it.each([4, 5])('盤面は、詰めて開いても変わらない (%i)', wide => {
    const b = [{ color: 6, cells: [[0, 0, 0], [wide - 1, 5, wide - 1]] as [number, number, number][] }, { color: 2, cells: [[1, 2, 3]] as [number, number, number][] }]
    expect(unpack(pack(b, wide), wide)).toEqual(b); expect(readUp(JSON.stringify({ ...turn, pile: pack(b, wide) }))).not.toBeNull()
  })
  it('5×5をすき間なく埋めた盤面でも、決めた大きさに収まる', () => {
    const full = Array.from({ length: 175 }, (_, i) => ({ color: 5, cells: [[i % 5, Math.floor(i / 25), Math.floor(i / 5) % 5] as [number, number, number]] }))
    expect(readUp(JSON.stringify({ ...turn, pile: pack(full, 5) }))).not.toBeNull()
  })
})
