import { BUTTON } from '../app/app'
import { cellKey, SIZE, type V3 } from '../game/types'
import { CAMERA } from '../tuning'

const INK = '#3a2856'
/** じゃまの板。黒い地に虹色の粒を、面ごとに決まった所へ散らす */
const JUNK = '#2a2133', SPECKS = ['#7ff0d8', '#ff9ad5', '#9db4ff', '#ffe27a', '#c79bff'], SPOTS = [[0.24, 0.3], [0.7, 0.2], [0.5, 0.56], [0.18, 0.76], [0.8, 0.74]] as const
const AZ = (CAMERA.azimuth * Math.PI) / 180, EL = (CAMERA.elevation * Math.PI) / 180

/** 絵にする塊。相手の端末から届いた盤面も、手元の盤面も同じ形で渡す */
export type Lump = { color: number; cells: readonly V3[] }

/** 相手の箱を、小さな積み木の絵で描く。一手ごとに一度だけ呼ぶので、描画の負担にならない */
export function picture(canvas: HTMLCanvasElement, lumps: readonly Lump[]): void {
  const dpr = Math.min(3, devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight, c = canvas.getContext('2d')!
  if (!w || !h) return
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr)
  const [W, H, D] = SIZE
  const flat = (x: number, y: number, z: number): [number, number] => [x * Math.cos(AZ) - z * Math.sin(AZ), (x * Math.sin(AZ) + z * Math.cos(AZ)) * Math.sin(EL) - y * Math.cos(EL)]
  const box = [0, W].flatMap(x => [0, H].flatMap(y => [0, D].map(z => flat(x, y, z)))), lo = [0, 1].map(i => Math.min(...box.map(p => p[i]!))), hi = [0, 1].map(i => Math.max(...box.map(p => p[i]!)))
  const k = Math.min((w - 4) / (hi[0]! - lo[0]!), (h - 4) / (hi[1]! - lo[1]!)), at = (x: number, y: number, z: number): [number, number] => { const p = flat(x, y, z); return [(p[0] - (lo[0]! + hi[0]!) / 2) * k + w / 2, (p[1] - (lo[1]! + hi[1]!) / 2) * k + h / 2] }
  const line = (pts: readonly V3[], close = false): void => { c.beginPath(); pts.forEach((p, i) => { const q = at(...p); if (i) c.lineTo(...q); else c.moveTo(...q) }); if (close) c.closePath() }
  c.setTransform(dpr, 0, 0, dpr, 0, 0); c.lineJoin = c.lineCap = 'round'
  // 床と奥の辺
  c.strokeStyle = 'rgba(58, 40, 86, .32)'; c.lineWidth = 1
  line([[0, 0, 0], [W, 0, 0], [W, 0, D], [0, 0, D]], true); c.fillStyle = 'rgba(255, 255, 255, .5)'; c.fill(); c.stroke()
  for (const [x, z] of [[0, 0], [W, 0], [0, D]] as const) { line([[x, 0, z], [x, H, z]]); c.stroke() }
  const cells = lumps.flatMap((b, id) => b.cells.map(p => ({ p, id }))), grid = new Map(cells.map(({ p, id }) => [cellKey(p), id]))
  const near = (p: V3): number => (p[0] * Math.sin(AZ) + p[2] * Math.cos(AZ)) * Math.cos(EL) + p[1] * Math.sin(EL)
  cells.sort((a, b) => near(a.p) - near(b.p))
  // 見えるのは上・右・手前の三面。同じ塊の続きには線を引かない
  const FACES = [
    { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1], shade: 0 }, { n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1], shade: 0.2 }, { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], shade: 0.09 },
  ] as const
  const add = (a: V3, b: V3, s = 1): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]
  for (const { p, id } of cells) for (const { n, u, v, shade } of FACES) {
    if (grid.has(cellKey(add(p, n)))) continue
    const o: V3 = [p[0] + n[0], p[1] + n[1], p[2] + n[2]], q = [o, add(o, u), add(add(o, u), v), add(o, v)]
    line(q, true)
    const own = BUTTON[lumps[id]!.color]
    c.fillStyle = own ?? JUNK; c.fill()
    if (!own) SPOTS.forEach(([a, b], i) => { const [x, y] = at(...add(add(o, u, a), v, b)); c.fillStyle = SPECKS[(i + p[0] + p[1] * 2 + p[2] * 3) % SPECKS.length]!; c.beginPath(); c.arc(x, y, Math.max(0.7, k * 0.075), 0, 7); c.fill() })
    if (shade) { line(q, true); c.globalAlpha = shade; c.fillStyle = INK; c.fill(); c.globalAlpha = 1 }
    c.strokeStyle = own ? 'rgba(58, 40, 86, .45)' : 'rgba(214, 200, 240, .75)'; c.lineWidth = Math.max(0.8, k * 0.07)
    const edge = [[v, -1, 0, 1], [u, 1, 1, 2], [v, 1, 2, 3], [u, -1, 3, 0]] as const
    for (const [d, s, a, b] of edge) { const m = add(p, d, s); if (grid.get(cellKey(m)) !== id || grid.has(cellKey(add(m, n)))) { line([q[a]!, q[b]!]); c.stroke() } }
  }
  // 手前の辺
  c.strokeStyle = 'rgba(58, 40, 86, .32)'; c.lineWidth = 1
  line([[0, H, 0], [W, H, 0], [W, H, D], [0, H, D]], true); c.stroke()
  line([[W, 0, D], [W, H, D]]); c.stroke()
}
