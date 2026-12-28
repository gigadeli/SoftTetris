import { DurableObject, type Sock, type State } from 'cloudflare:workers'
import { WIDES, type Wide } from '../src/game/types'
import { PING, PONG, readUp, type Down, type Rule } from '../src/net/talk'
import { newTable, Room, type Table } from './room'

type Limit = { limit(o: { key: string }): Promise<{ success: boolean }> }
type Env = {
  ROOM: { getByName(name: string): { open(wide: Wide, rule: Rule, sec?: number): Promise<boolean>; fetch(r: Request): Promise<Response> } }
  /** 同じ所から、部屋を作る数と、部屋へ入ろうとする数の上限 */
  MAKE: Limit; ENTER: Limit
  /** 手元で動かすときだけ入る。試合の長さを短く頼める */
  SHORT?: string
}
/** つながり一本に付ける控え。席に着いた人の合い札だけを持つ */
type Tag = { key: string } | null

const SOCKETS = 6, PER_SEC = 20
const upgrade = (client: WebSocket): Response => new Response(null, { status: 101, webSocket: client } as ResponseInit)

/** 部屋一つ。規則は Room が持ち、ここは通信・保存・目覚ましだけを受け持つ */
export class RoomObject extends DurableObject<Env> {
  private room: Room | null
  private alarmAt = 0
  /** この1秒に届いた数 */
  private readonly rate = new WeakMap<Sock, { at: number; n: number }>()

  constructor(ctx: State, env: Env) {
    super(ctx, env)
    const t = ctx.storage.kv.get<Table>('table')
    this.room = t ? this.host(t) : null
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG))
  }

  /** 使われていない番号なら、部屋を用意する */
  open(wide: Wide, rule: Rule, sec?: number): boolean {
    if (this.room) return false
    this.room = this.host({ ...newTable(wide, rule, Date.now()), ...(sec ? { sec } : {}) })
    void this.keep()
    return true
  }
  private host(t: Table): Room { return new Room(t, i => { const s = this.sock(i); return s ? this.ctx.getWebSocketAutoResponseTimestamp(s)?.getTime() ?? 0 : null }) }

  fetch(): Response {
    const pair = new WebSocketPair(), ws = pair[1], many = this.ctx.getWebSockets().length >= SOCKETS
    if (this.room && !many) { this.ctx.acceptWebSocket(ws); return upgrade(pair[0]) }
    ws.accept(); this.say(ws, { t: 'no', why: many ? 'full' : 'none' }); ws.close(1000)
    return upgrade(pair[0])
  }

  async webSocketMessage(ws: Sock, text: string | ArrayBuffer): Promise<void> {
    const now = Date.now(), r = this.rate.get(ws)
    if (!r || now - r.at >= 1000) this.rate.set(ws, { at: now, n: 1 })
    else if (++r.n > PER_SEC) { ws.close(1008); await this.lost(ws); return }
    const m = readUp(text)
    if (!m || !this.room) return
    if (m.t !== 'hello') { const i = this.seat(ws); if (i < 0) return; this.room.heard(i, m, now) }
    else {
      const i = this.room.join(m, now)
      if (typeof i === 'string') { this.say(ws, { t: 'no', why: i }); ws.close(1000); return }
      // 同じ人がつなぎ直したら、前のつながりは片づける
      for (const o of this.ctx.getWebSockets()) if (o !== ws && (o.deserializeAttachment() as Tag)?.key === m.key) { o.serializeAttachment(null); o.close(4001) }
      ws.serializeAttachment({ key: m.key } satisfies Tag)
    }
    await this.keep()
  }

  webSocketClose(ws: Sock): Promise<void> { return this.lost(ws) }
  webSocketError(ws: Sock): Promise<void> { return this.lost(ws) }

  async alarm(): Promise<void> {
    this.alarmAt = 0
    if (!this.room) return
    if (this.room.wake(Date.now())) await this.shut(); else await this.keep()
  }

  private async lost(ws: Sock): Promise<void> {
    const i = this.seat(ws)
    ws.serializeAttachment(null)
    if (i < 0) return
    this.room!.left(i, Date.now()); await this.keep()
  }

  private seat(ws: Sock): number { const key = (ws.deserializeAttachment() as Tag)?.key; return key ? this.room?.table.seats.findIndex(s => s?.key === key) ?? -1 : -1 }
  private sock(i: number): Sock | undefined { const key = this.room?.table.seats[i]?.key; return key ? this.ctx.getWebSockets().find(s => (s.deserializeAttachment() as Tag)?.key === key) : undefined }
  private say(ws: Sock | undefined, m: Down): void { try { ws?.send(JSON.stringify(m)) } catch { /* 閉じかけのつながり。つなぎ直したときに、今の様子を送り直す */ } }

  /** たまった文を送り、いまの状態を残し、次の目覚ましを掛ける */
  private async keep(): Promise<void> {
    const { room, ctx } = this
    if (!room) return
    for (const { to, m } of room.drain()) this.say(this.sock(to), m)
    // 二人とも出ていったら、閉じる時刻を待たずに片づける
    if (room.empty) { await this.shut(); return }
    ctx.storage.kv.put('table', room.table)
    if (room.next !== this.alarmAt) { this.alarmAt = room.next; void ctx.storage.setAlarm(this.alarmAt) }
  }

  private async shut(): Promise<void> {
    this.room = null; this.alarmAt = 0
    for (const s of this.ctx.getWebSockets()) { this.say(s, { t: 'no', why: 'closed' }); s.close(1000) }
    await this.ctx.storage.deleteAll()
  }
}

/** 同じ住所のページから来たものだけを通す */
const ours = (r: Request): boolean => r.headers.get('origin') === `${new URL(r.url).protocol}//${r.headers.get('host')}`
/** 続けて何度も頼まれていないか。電話の回線では大勢が同じ住所に見えるので、上限はゆるくしてある */
const often = async (r: Request, by: Limit): Promise<boolean> => !(await by.limit({ key: r.headers.get('cf-connecting-ip') ?? '' })).success
const sixDigits = (): string => String(100_000 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 900_000))

export default {
  async fetch(r: Request, env: Env): Promise<Response> {
    const path = /^\/room(?:\/(\d{6}))?$/.exec(new URL(r.url).pathname)
    if (!path) return new Response(null, { status: 404 })
    if (!ours(r)) return new Response(null, { status: 403 })
    if (path[1]) {
      if (r.headers.get('upgrade') !== 'websocket') return new Response(null, { status: 426 })
      return (await often(r, env.ENTER)) ? new Response(null, { status: 429 }) : env.ROOM.getByName(path[1]).fetch(r)
    }
    if (r.method !== 'POST') return new Response(null, { status: 405 })
    const q = new URL(r.url).searchParams, wide = Number(q.get('wide')) as Wide, rule = q.get('rule') as Rule
    if (!WIDES.includes(wide) || !['junk', 'score'].includes(rule)) return new Response(null, { status: 400 })
    if (await often(r, env.MAKE)) return new Response(null, { status: 429 })
    const sec = env.SHORT ? Number(q.get('sec')) || undefined : undefined
    for (let i = 0; i < 8; i++) { const room = sixDigits(); if (await env.ROOM.getByName(room).open(wide, rule, sec)) return Response.json({ room }) }
    return new Response(null, { status: 503 })
  },
}
