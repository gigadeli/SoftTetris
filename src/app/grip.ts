import type { Game } from '../game/game'
import { SIZE, type V3 } from '../game/types'
import { POINTER } from '../tuning'

type P3 = readonly [number, number, number]
/** 画面の一点から盤面へ伸ばした線 */
export type Ray = { o: P3; d: P3 }
/** 押し始めの視点。あとで箱やカメラが動いても、同じ点は同じ線になる */
export type Eye = (px: number, py: number) => Ray
/** 線が最初に当たったもの。wall は、床にも塊にも当たらず奥の壁へ抜けたとき */
export type Spot = { kind: 'piece' | 'column' | 'wall'; x: number; z: number; at: P3 }

/** 直方体に入る距離と出る距離。当たらなければ null */
function span({ o, d }: Ray, lo: P3, hi: P3): [number, number] | null {
  let a = 0, b = Infinity
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]!) < 1e-9) { if (o[i]! < lo[i]! || o[i]! > hi[i]!) return null; continue }
    const p = (lo[i]! - o[i]!) / d[i]!, q = (hi[i]! - o[i]!) / d[i]!
    a = Math.max(a, Math.min(p, q)); b = Math.min(b, Math.max(p, q))
  }
  return a <= b ? [a, b] : null
}
const along = ({ o, d }: Ray, t: number): P3 => [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]
const inside = (v: number, i: 0 | 2): number => Math.min(SIZE[i] - 1, Math.max(0, Math.floor(v)))

/** 箱の中で最初に見えているもの。箱の外なら null。held は構えたピースの、いまのセルの隅 */
export function probe(ray: Ray, heights: readonly (readonly number[])[], held: readonly P3[] = []): Spot | null {
  const m = POINTER.margin, top = Math.max(SIZE[1], ...held.map(c => c[1] + 1))
  const box = span(ray, [-m, 0, -m], [SIZE[0] + m, top, SIZE[2] + m])
  if (!box) return null
  let best: Spot | null = null, near = Infinity
  const hit = (kind: Spot['kind'], lo: P3, hi: P3): void => {
    const s = span(ray, lo, hi)
    if (s && s[0] < near) { near = s[0]; best = { kind, x: lo[0], z: lo[2], at: along(ray, s[0]) } }
  }
  for (const c of held) hit('piece', c, [c[0] + 1, c[1] + 1, c[2] + 1])
  heights.forEach((row, z) => row.forEach((h, x) => hit('column', [x, 0, z], [x + 1, h, z + 1])))
  if (best) return best
  const at = along(ray, box[1])
  return { kind: at[1] < 1e-6 ? 'column' : 'wall', x: inside(at[0], 0), z: inside(at[2], 2), at }
}

/** 狙った列にかかる置き方のうち、形の真ん中がいちばん近いもの。この向きでは届かなければ null */
export function reach(rel: readonly V3[], x: number, z: number, now: { x: number; z: number }): { x: number; z: number } | null {
  const mid = [0, 2].map(i => rel.reduce((s, c) => s + c[i]!, 0) / rel.length) as [number, number]
  let best: { x: number; z: number } | null = null, near = Infinity
  for (const c of rel) {
    const p = { x: x - c[0], z: z - c[2] }
    if (rel.some(q => q[0] + p.x < 0 || q[0] + p.x >= SIZE[0] || q[2] + p.z < 0 || q[2] + p.z >= SIZE[2])) continue
    const d = (p.x + mid[0] - x) ** 2 + (p.z + mid[1] - z) ** 2 + 1e-3 * (Math.abs(p.x - now.x) + Math.abs(p.z - now.z))
    if (d < near - 1e-9) { near = d; best = p }
  }
  return best
}

export type GripHost = {
  readonly game: Game
  /** 本編を遊んでいて、ピースを動かしてよい画面か */
  readonly playing: boolean
  eye(): Eye
  /** 箱を仮に回す角度。0で戻す */
  slide(angle: number): void
  turn(step: 1 | -1): void
  /** この向きでは届かない列が選ばれた */
  far(): void
  /** ピースにも箱にも触れない、短い一押し */
  tap?(): void
}
export type Point = { id: number; x: number; y: number; touch: boolean; time: number }

/**
 * 画面を押している一本の指、またはマウスの左ボタン。
 * 何を動かすかは押した瞬間に決め、離すまで変えない。箱の中ならピース、外なら視点。
 * 動かした量だけを盤面へ写すので、どこから引いても最初に飛ばない。離しても落とさない。
 */
export class Grip {
  mode: 'piece' | 'turn' | 'idle' | null = null
  touch = false
  private id = -1
  private from!: Point
  private eye!: Eye
  private spot: Spot | null = null
  private moved = false
  private pieceId = -1
  /** 押し始めの基準セルの位置と、最後に自分で動かした先 */
  private base: [number, number] = [0, 0]
  private last: [number, number] = [0, 0]
  constructor(private host: GripHost) {}

  /** いま動かせるピース。離す予約が入ったあとは触らせない */
  private get free() { const g = this.host.game; return this.host.playing && g.phase === 'hold' && !g.isReleasing ? g.piece : null }

  look(eye: Eye, x: number, y: number): Spot | null {
    const g = this.host.game, p = this.free
    // 見えている姿(揺れや移動の途中)に当てる
    const held = p ? g.relCells(p).map(c => [c[0] + p.at.p[0] - 0.5, c[1] + p.at.p[1] - 0.5, c[2] + p.at.p[2] - 0.5] as const) : []
    return probe(eye(x, y), g.board.heights(), held)
  }

  down(e: Point): boolean {
    if (this.mode) return false
    this.id = e.id; this.from = e; this.touch = e.touch; this.moved = false
    this.eye = this.host.eye()
    this.spot = this.host.playing ? this.look(this.eye, e.x, e.y) : null
    const p = this.free
    this.mode = !this.spot ? 'turn' : p ? 'piece' : 'idle'
    if (p) { this.pieceId = p.id; this.base = [p.x, p.z]; this.last = [p.x, p.z] }
    return true
  }

  move(e: Point): void {
    if (!this.mode || e.id !== this.id) return
    if (Math.hypot(e.x - this.from.x, e.y - this.from.y) > (this.touch ? POINTER.slackTouch : POINTER.slackMouse)) this.moved = true
    if (!this.moved) return
    if (this.mode === 'turn') { this.host.slide(-Math.max(-1, Math.min(1, (e.x - this.from.x) / POINTER.turnSpan)) * POINTER.turnMax); return }
    if (this.mode !== 'piece') return
    const p = this.free
    // 離したあとの古い指では、次のピースを動かさない
    if (!p || p.id !== this.pieceId) { this.mode = 'idle'; return }
    const { o, d } = this.eye(e.x, e.y), at = this.spot!.at
    if (d[1] > -1e-3) return
    const t = (at[1] - o[1]) / d[1]
    // 回転で壁から押し戻された分などは、指の位置に足し直す
    this.base[0] += p.x - this.last[0]; this.base[1] += p.z - this.last[1]
    const x = step(this.base[0] + o[0] + d[0] * t - at[0], p.x), z = step(this.base[1] + o[2] + d[2] * t - at[2], p.z)
    if (x !== p.x || z !== p.z) this.host.game.moveTo(x, z)
    this.last = [p.x, p.z]
  }

  up(e: Point): void {
    if (!this.mode || e.id !== this.id) return
    const { mode, spot, moved, from } = this, p = this.free, quick = !moved && e.time - from.time < POINTER.tapMs
    this.cancel()
    if (mode === 'turn') {
      const dx = e.x - from.x
      if (Math.abs(dx) > POINTER.turnMin) this.host.turn(dx > 0 ? -1 : 1)
      else if (quick) this.host.tap?.()
    } else if (mode === 'piece' && quick && p && p.id === this.pieceId && spot!.kind !== 'piece') {
      const to = reach(this.host.game.relCells(p), spot!.x, spot!.z, p)
      if (to) this.host.game.moveTo(to.x, to.z)
      else this.host.far()
    }
  }

  /** 動かしかけの状態と、仮に回した角度を捨てる。ピースは今の列に残す */
  cancel(id = this.id): void {
    if (!this.mode || id !== this.id) return
    if (this.mode === 'turn') this.host.slide(0)
    this.mode = null
  }
}

/** 境目を少し越えるまで今のマスに留める。指の震えで行き来しない */
const step = (v: number, now: number): number => (Math.abs(v - now) > 0.5 + POINTER.stick ? Math.round(v) : now)
