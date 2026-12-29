import { WIDES, type Wide } from '../game/types'

/** やりとりの版。中身の形を変えたら上げる。開いたままの古いページを見分ける。2 で 6×6 と 7×7 が入った */
export const VERSION = 2
/** その広さの部屋に入れる、いちばん古い版 */
export const oldest = (wide: Wide): number => (wide > 5 ? 2 : 1)
/** つながっているかを確かめる合図。部屋を起こさずに返る */
export const PING = 'ping', PONG = 'pong'
export type Rule = 'junk' | 'score'
/** 盤面。塊ごとに [色, マスの番号…]。番号は x + z×一辺 + y×一辺² */
export type Pile = number[][]
export type Why = 'stuck' | 'time' | 'quit' | 'gone' | 'void'
export type Turned = { score: number; owed: number; pile: Pile }

/**
 * 端末 → 部屋。game は何試合目か、n はその試合での通し番号。
 * sent は試合の初めから送った板の合計。合計で伝えるので、途中が届かなくても、同じものが二度届いても狂わない
 */
export type Up =
  | { t: 'hello'; v: number; key: string; game: number }
  | { t: 'ready' | 'away' | 'back' | 'leave' }
  | ({ t: 'turn'; game: number; n: number; sent: number } & Turned)
  | { t: 'lost' | 'done'; game: number; score: number }
  | { t: 'quit'; game: number }

/** 部屋 → 端末。junk の total も、その試合で受けた板の合計 */
export type Down =
  | { t: 'no'; why: 'version' | 'none' | 'full' | 'closed' }
  | { t: 'room'; wide: Wide; rule: Rule; rival: 'none' | 'away' | 'here'; ready: boolean; game: number }
  | { t: 'start'; game: number; seed: number; in: number; sec: number }
  | ({ t: 'rival'; game: number } & Turned)
  | { t: 'junk'; game: number; total: number }
  /** 試合が終わるまでの残り ms */
  | { t: 'time'; game: number; left: number }
  | { t: 'gone'; game: number; on: boolean }
  | { t: 'end'; game: number; win: 'you' | 'rival' | null; you: number; rival: number; why: Why }

const LONGEST = 8192, MOST = 1e9
const count = (v: unknown, most = MOST): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= most
/** いちばん広い箱で、上まで積んだうえに板が乗っても収まる数 */
const CELLS = Math.max(...WIDES) ** 2 * 8
const pileOk = (v: unknown): v is Pile => {
  if (!Array.isArray(v) || v.length > CELLS) return false
  let n = 0
  return v.every(b => Array.isArray(b) && b.length > 1 && (n += b.length - 1) <= CELLS && count(b[0], 6) && b.every(c => count(c, CELLS)))
}

const bytes = new TextEncoder()
/** 届いた文を読む。形が違うもの、大きすぎるものは null */
export function readUp(text: unknown): Up | null {
  if (typeof text !== 'string' || text.length > LONGEST || bytes.encode(text).length > LONGEST) return null
  let m: Record<string, unknown>
  try { m = JSON.parse(text) as Record<string, unknown> } catch { return null }
  if (!m || typeof m !== 'object') return null
  const { t, v, key, game, n, sent, score, owed, pile } = m
  switch (t) {
    case 'hello': return count(v) && typeof key === 'string' && /^[0-9a-f]{32}$/.test(key) && count(game) ? { t, v, key, game } : null
    case 'ready': case 'away': case 'back': case 'leave': return { t }
    case 'turn': return count(game) && count(n) && count(sent) && count(score) && count(owed) && pileOk(pile) ? { t, game, n, sent, score, owed, pile } : null
    case 'lost': case 'done': return count(game) && count(score) ? { t, game, score } : null
    case 'quit': return count(game) ? { t, game } : null
    default: return null
  }
}

type Cells = { color: number; cells: readonly (readonly [number, number, number])[] }
export const pack = (blobs: Iterable<Cells>, wide: number): Pile => [...blobs].map(b => [b.color, ...b.cells.map(([x, y, z]) => x + z * wide + y * wide * wide)])
export const unpack = (pile: Pile, wide: number): Cells[] => pile.map(([color, ...c]) => ({ color: color!, cells: c.map(i => [i % wide, Math.floor(i / wide / wide), Math.floor(i / wide) % wide] as const) }))
