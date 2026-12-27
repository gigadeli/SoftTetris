import { PING, PONG, type Down, type Up } from './talk'

// 離れていてよいのは合わせて20秒。気づくのとつなぎ直すのを、その半分ほどで終える
const BEAT = 2000, SILENT = 6000

/**
 * 部屋との一本のつながり。切れたら、閉じるまでつなぎ直し続ける。
 * つながるたびに hello を送り、部屋から返事が来たら、つながったとみなす。切れている間の send は捨てるので、大事な中身は呼ぶ側が送り直す
 */
export class Link {
  private ws: WebSocket | null = null
  private closed = false
  private tries = 0
  private heardAt = 0
  /** 名乗りに、部屋から返事が来たか。合図が返るだけでは、席に着けたとは限らない */
  private seated = false
  private again = 0
  private readonly beat: number
  private readonly offline = (): void => { const ws = this.ws; if (ws) { this.drop(); ws.close() } }
  private readonly online = (): void => this.nudge()

  /** state は、つながりが切れたとき・戻ったときに呼ぶ */
  constructor(private readonly url: string, private readonly hello: () => Up, private readonly heard: (m: Down) => void, private readonly state: (on: boolean) => void) {
    this.beat = window.setInterval(() => this.check(), BEAT)
    addEventListener('offline', this.offline); addEventListener('online', this.online)
    this.open()
  }

  send(m: Up): void { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)) }

  /** 画面へ戻ったときなど、待たずに確かめる */
  nudge(): void { if (!this.closed && !this.ws) { clearTimeout(this.again); this.open() } }

  close(): void {
    this.closed = true
    clearInterval(this.beat); clearTimeout(this.again)
    removeEventListener('offline', this.offline); removeEventListener('online', this.online)
    this.ws?.close(); this.ws = null
  }

  private open(): void {
    const ws = (this.ws = new WebSocket(this.url))
    this.heardAt = performance.now(); this.seated = false
    ws.onopen = () => { if (this.ws !== ws) return; this.heardAt = performance.now(); ws.send(JSON.stringify(this.hello())) }
    ws.onmessage = e => {
      if (this.ws !== ws) return
      if (e.data === PONG) { if (this.seated) this.heardAt = performance.now(); return }
      this.heardAt = performance.now(); this.tries = 0
      let m: Down
      try { m = JSON.parse(String(e.data)) as Down } catch { return }
      if (!this.seated) { this.seated = true; this.state(true) }
      this.heard(m)
    }
    ws.onclose = e => {
      if (this.ws !== ws) return
      // 同じ人が別の窓で開き直した。取り合いにならないよう、こちらは引く
      if (e.code === 4001) { this.close(); this.heard({ t: 'no', why: 'closed' }); return }
      this.drop()
    }
  }

  private drop(): void {
    this.ws = null
    if (this.closed) return
    this.state(false)
    this.again = window.setTimeout(() => this.open(), Math.min(2000, 400 * 2 ** this.tries++) * (0.7 + Math.random() * 0.6))
  }

  /** 電波が消えても、切れたと知らされないことがある。返事が途絶えたら、こちらから切ってつなぎ直す */
  private check(): void {
    const ws = this.ws
    if (!ws || document.hidden) return
    if (performance.now() - this.heardAt > SILENT) { this.drop(); ws.close(); return }
    if (ws.readyState === WebSocket.OPEN) ws.send(PING)
  }
}
