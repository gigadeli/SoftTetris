// 部屋(server/worker.ts)が使う分だけの、Workers の型
declare module 'cloudflare:workers' {
  export interface Sock extends WebSocket {
    accept(): void
    serializeAttachment(v: unknown): void
    deserializeAttachment(): unknown
  }
  export interface State {
    storage: {
      kv: { get<T>(key: string): T | undefined; put(key: string, v: unknown): void; delete(key: string): boolean }
      setAlarm(at: number): Promise<void>
      deleteAll(): Promise<void>
    }
    acceptWebSocket(ws: Sock): void
    getWebSockets(): Sock[]
    setWebSocketAutoResponse(pair: unknown): void
    getWebSocketAutoResponseTimestamp(ws: Sock): Date | null
  }
  export class DurableObject<Env> {
    protected ctx: State
    protected env: Env
    constructor(ctx: State, env: Env)
  }
}
declare const WebSocketPair: new () => { 0: WebSocket; 1: import('cloudflare:workers').Sock }
declare const WebSocketRequestResponsePair: new (request: string, response: string) => object
