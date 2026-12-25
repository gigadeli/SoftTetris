import type { V3 } from '../game/types'
import type { SoftBody } from '../physics/body'
import { ISO, step5, type Surface } from '../physics/shape'
import type { Skin } from '../physics/skin'
import { LOOK, MELT, RULES } from '../tuning'

/** 消える層の受け渡し。steps は消去からの120 Hz刻みで、止めれば溶けるのも止まる */
export type Pour = {
  /** 消える断片。body は接触したときの形を写し取るためだけに使う */
  gone: readonly { body: SoftBody; parent: readonly V3[]; cells: readonly V3[] }[]
  /** 残る塊と、消える直前に占めていたマス */
  left: readonly { body: SoftBody; cells: readonly V3[] }[]
  steps: number
}

/** 溶け方のうち、盤面のセルだけで決まる部分の元 */
export type Plan = { gone: readonly { cells: readonly V3[]; color: number }[]; left: readonly { cells: readonly V3[] }[] }
export type Few = { strings: number; drips: number; loose: number; beads: number }

const ease = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
const mix = (a: number, b: number, t: number): number => a + (b - a) * t

/** 折れ点を通り、行き過ぎも逆戻りもしない滑らかな曲線 */
export function curve(keys: readonly (readonly [number, number])[]): (x: number) => number {
  const n = keys.length, d = keys.slice(1).map((k, i) => (k[1] - keys[i]![1]) / (k[0] - keys[i]![0]))
  const m = keys.map((_, i) => (i === 0 || i === n - 1 ? 0 : d[i - 1]! * d[i]! <= 0 ? 0 : (2 * d[i - 1]! * d[i]!) / (d[i - 1]! + d[i]!)))
  return x => {
    if (x <= keys[0]![0]) return keys[0]![1]
    if (x >= keys[n - 1]![0]) return keys[n - 1]![1]
    let i = 0
    while (x > keys[i + 1]![0]) i++
    const h = keys[i + 1]![0] - keys[i]![0], t = (x - keys[i]![0]) / h, u = 1 - t
    return keys[i]![1] * (1 + 2 * t) * u * u + m[i]! * h * t * u * u + keys[i + 1]![1] * t * t * (3 - 2 * t) - m[i + 1]! * h * t * t * u
  }
}
const level = curve(MELT.level), neck = curve(MELT.neck), film = curve(MELT.film)
/** 液膜がすっかり退く時刻 */
export const FILM_END = MELT.film[MELT.film.length - 1]![0]

/** 薄くなるほど色を濃く集める倍率 */
export const density = (t: number): number => Math.min(MELT.dense, Math.pow(Math.max(0.02, level(t)), -0.62))

// 回転体の分割
const RINGS = 20, SEGS = 14
const PART_VERTS = (RINGS + 1) * SEGS

/** 液面が底の凹凸をならす割合 */
const LEVEL = 0.6
/** 面積が減り始める前に、ふちだけが薄くなる区間(面積の時刻表の割合)と、その始まりの水位 */
const THIN = 0.03, FULL = -0.34
/** しずくの中心を丸める幅(マス) */
const ROUND = 0.07
/** 退く面積から水位を引く表の細かさ */
const TIDE = 256

/** 丸めの段差の逆。支えの肩の高さを毎回探さず、表から引く */
const shoulder = (() => {
  const T = new Float64Array(513)
  for (let i = 0; i <= 512; i++) {
    let a = -LOOK.roundWidth, b = LOOK.roundWidth
    for (let k = 0; k < 24; k++) { const m = (a + b) / 2; if (step5(m) < i / 512) a = m; else b = m }
    T[i] = (a + b) / 2
  }
  return (v: number): number => { const x = Math.min(511.999, Math.max(0, v * 512)), i = Math.floor(x); return mix(T[i]!, T[i + 1]!, x - i) }
})()

type Foot = { ix: number; iz: number; x: number; z: number }
/** 糸。上は残る塊の底、下は液膜につながる */
type Strand = Foot & { ox: number; oz: number; snap: number; region: number; hang: Drip | null }
/** 支持面に残るしずく。under は載っている塊の番号(床なら -1)、hold は大きさに応じて液膜を余分に引き留める幅 */
type Bead = Foot & { y: number; r: number; from: number; gone: number; under: number; region: number; hold: number }
/** 空いた所へ落ちる雫 */
type Drip = Foot & { y: number; land: number; start: number; r: number; under: number; region: number }

/** 上下に続く消える層のひとまとまり。同じ高さの盤面全体を一枚の液膜として扱い、色の違う断片を同じ流れに載せる */
class Sheet {
  readonly n: number
  readonly X: Float64Array
  /** マスの中の位置(512分割)から、いちばん近い格子の番号 */
  private near: Uint8Array
  /** 支えに沿って垂れきったときの、底の高さ(負) */
  readonly sag: Float64Array
  /** 溶け始めの遅れ、壁への近さ、しずくへの近さ、糸に引かれる強さ、流れの向き */
  private lag: Float64Array; private wall: Float64Array; private keep: Float64Array; private pull: Float64Array
  private fx: Float64Array; private fz: Float64Array
  /** 色の境目と壁ぎわの、浅いくぼみ。色ごとに丸く盛り上がって見える */
  private vale: Float64Array
  /** 下が空いている度合い。溶けるのが少し早い */
  private open: Float64Array
  // 毎フレーム作り直す面
  readonly bot: Float64Array; readonly thick: Float64Array; readonly wet: Float64Array
  readonly dx: Float64Array; readonly dz: Float64Array
  /** 底と厚みの、横方向の傾き。法線はこれから直接求め、三角形の粗さを反射に出さない */
  readonly bx: Float64Array; readonly bz: Float64Array; readonly tx: Float64Array; readonly tz: Float64Array
  readonly strands: Strand[] = []
  readonly beads: Bead[] = []
  readonly drips: Drip[] = []
  /** そのうち、糸と別に落ちる数 */
  loose = 0
  readonly tall: number
  /** 液膜が退き始めるとき、しずくの中心から最も遠いふちまでの距離 */
  reach = 0
  /** 退く面積の割合から水位への表。盤面ごとに形が違っても、同じ時刻表で退かせる */
  private tide = new Float64Array(TIDE + 1)
  /** いまの水位。1でしずくの中心まで寄りきる */
  ebb = FULL

  constructor(readonly y0: number, readonly y1: number, readonly params: readonly number[], plan: Plan, first: number, eye: readonly [number, number], few: Few) {
    const N = params.length - 1, n = (this.n = N * 4 + 1), all = n * n
    this.tall = y1 - y0
    this.X = Float64Array.from({ length: n }, (_, i) => (i === n - 1 ? 4 : Math.floor(i / N) + params[i % N]!))
    this.near = Uint8Array.from({ length: 513 }, (_, q) => { let b = 0; for (let i = 1; i <= N; i++) if (Math.abs(params[i]! - q / 512) < Math.abs(params[b]! - q / 512)) b = i; return b })
    const make = () => new Float64Array(all)
    this.sag = make(); this.lag = make(); this.wall = make(); this.keep = make(); this.pull = make(); this.fx = make(); this.fz = make()
    this.bot = make(); this.thick = make(); this.wet = make(); this.dx = make(); this.dz = make(); this.vale = make(); this.open = make()
    this.bx = make(); this.bz = make(); this.tx = make(); this.tz = make()

    // 真下と真上にいる、残る塊
    const under = new Map<number, number>(), over = new Map<number, number>()
    const beds: (readonly V3[])[] = []
    for (const [body, { cells }] of plan.left.entries()) {
      const bed = cells.filter(c => c[1] === y0 - 1)
      if (bed.length) beds.push(bed)
      for (const c of bed) under.set(c[2] * 4 + c[0], body)
      for (const c of cells) if (c[1] === y1) over.set(c[2] * 4 + c[0], body)
    }
    const firm = (x: number, z: number) => y0 === 0 || under.has(z * 4 + x)
    this.drape(beds, firm, first)
    this.pick(plan, firm, under, over, first, eye, few)
    this.grain(first)
    this.mound(plan)
  }

  at(ix: number, iz: number): number { return iz * this.n + ix }
  /** 座標に最も近い格子の番号。面の頂点は必ず格子の上にある */
  index(x: number): number {
    const c = Math.min(3, Math.max(0, Math.floor(x + 1e-5)))
    return c * (this.params.length - 1) + this.near[Math.min(512, Math.max(0, Math.round((x - c) * 512)))]!
  }

  /** 支えの丸い肩、壁との溝、下が空いたマスへの垂れ方 */
  private drape(beds: readonly (readonly V3[])[], firm: (x: number, z: number) => boolean, seed: number): void {
    const { n, X, sag } = this
    if (this.y0 === 0) return
    const floor = new Float64Array(n * n).fill(-9), solid: number[] = [], hole = new Uint8Array(16)
    for (let c = 0; c < 16; c++) if (firm(c % 4, c >> 2)) solid.push(c); else hole[c] = 1
    // 支えの丸みは縦横の積なので、軸ごとに先に求める
    const S = new Float64Array(n * 4), a0 = new Uint8Array(n), a1 = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      const v = X[i]!
      for (let c = 0; c < 4; c++) S[i * 4 + c] = step5(v - c) - step5(v - c - 1)
      a1[i] = Math.min(3, Math.floor(v)); a0[i] = v === a1[i] && v > 0 ? a1[i]! - 1 : a1[i]!
    }
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const x = X[ix]!, z = X[iz]!, o = iz * n + ix
      // 支えは塊ごとに丸い。いちばん高く支えている塊の面をとる
      let a = 0
      for (const bed of beds) {
        let s = 0
        for (const c of bed) s += S[ix * 4 + c[0]]! * S[iz * 4 + c[2]]!
        a = Math.max(a, s)
      }
      if (a > ISO + 1e-3) floor[o] = shoulder(1 - ISO / a)
      let open = false
      for (let cx = a0[ix]!; cx <= a1[ix]!; cx++) for (let cz = a0[iz]!; cz <= a1[iz]!; cz++) if (hole[cz * 4 + cx]) open = true
      if (open) {
        // すき間の縁から離れるほど深く垂れる
        let d = 81
        for (const c of solid) { const cx = c % 4, cz = c >> 2, p = Math.max(cx - x, x - cx - 1, 0), q = Math.max(cz - z, z - cz - 1, 0); d = Math.min(d, p * p + q * q) }
        this.open[o] = ease(0, 0.5, Math.sqrt(d))
        sag[o] = -MELT.droop * (0.3 + 0.7 * this.open[o]!)
      } else if (ix === 0 || iz === 0 || ix === n - 1 || iz === n - 1) {
        // 壁ぎわは、場所ごとに長さの違う舌になって垂れる
        const s = iz === 0 ? x : ix === n - 1 ? 4 + z : iz === n - 1 ? 12 - x : 16 - z
        const tongue = Math.pow(0.5 + 0.5 * Math.sin(s * 5.6 + 1.5 * Math.sin(s * 1.57 + seed)), 1.6)
        const corner = ease(0.05, 0.7, Math.hypot(Math.min(x, 4 - x), Math.min(z, 4 - z)))
        sag[o] = -MELT.droop * (0.25 + 0.75 * tongue * corner)
      } else sag[o] = Math.max(-0.1, floor[o]!)
    }
    // なじませる。支えの面より下へは入れない
    const t = new Float64Array(sag.length), U = new Float64Array(n + 1)
    for (let i = 1; i < n; i++) U[i] = 1 / (0.03 + X[i]! - X[i - 1]!)      // i-1 と i の近さ。両端は0
    for (let k = 0; k < 6; k++) {
      t.set(sag)
      for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
        const o = iz * n + ix
        let l = U[ix]!, r = U[ix + 1]!, u = U[iz]!, d = U[iz + 1]!
        // 壁の舌は壁に沿ってだけならし、内側の浅い面に引き上げさせない
        const wx = ix === 0 || ix === n - 1, wz = iz === 0 || iz === n - 1
        if (wx && !wz) l = r = 0; else if (wz && !wx) u = d = 0
        const s = (l && l * t[o - 1]!) + (r && r * t[o + 1]!) + (u && u * t[o - n]!) + (d && d * t[o + n]!)
        sag[o] = Math.max(-MELT.droop, floor[o]!, mix(t[o]!, s / (l + r + u + d), 0.5))
      }
    }
  }

  /** 糸の起点、しずくの残る所、雫の落ちる所を選ぶ。乱数は使わず、よく見える側から決める */
  private pick(plan: Plan, firm: (x: number, z: number) => boolean, under: Map<number, number>, over: Map<number, number>, seed: number, eye: readonly [number, number], few: Few): void {
    const region = new Map<string, number>()
    plan.gone.forEach((g, i) => { for (const c of g.cells) if (c[1] >= this.y0 && c[1] < this.y1) region.set(c.join(), i) })
    const foot = (x: number, z: number): Foot => ({ x, z, ix: this.index(x), iz: this.index(z) })
    const facing = (x: number, z: number) => (x - 2) * eye[0] + (z - 2) * eye[1]
    const wobble = (k: number) => Math.sin(seed * 12.9898 + k * 78.233) * 0.5

    // 糸: 塊の縁のうち、見る側に開いたマスの、縁寄り
    const spots: { x: number; z: number; ox: number; oz: number; body: number; score: number }[] = []
    for (const [k, body] of over) {
      const x = k % 4, z = Math.floor(k / 4)
      let ox = 0, oz = 0, seen = 0
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const face = a * eye[0] + b * eye[1], nx = x + a, nz = z + b
        if (face > 0.2 && !(nx >= 0 && nz >= 0 && nx < 4 && nz < 4 && over.has(nz * 4 + nx))) { ox += a * 0.2; oz += b * 0.2; seen += face }
      }
      spots.push({ x: x + 0.5 + ox, z: z + 0.5 + oz, ox: ox + wobble(k) * 0.08, oz: oz + wobble(k + 7) * 0.08, body, score: seen + facing(x + 0.5, z + 0.5) * 0.15 })
    }
    spots.sort((a, b) => b.score - a.score)
    const taken: typeof spots = []
    // まず塊ごとに1本、余れば離れた所へもう1本。足元が空いた糸は先に雫が下がるので、雫の残りがあるときだけ選ぶ
    const airy = (s: { x: number; z: number }) => !firm(Math.min(3, Math.floor(s.x)), Math.min(3, Math.floor(s.z)))
    for (const again of [false, true]) for (const s of spots) {
      if (taken.length >= few.strings) break
      if (airy(s) && taken.filter(airy).length >= few.drips) continue
      if (taken.includes(s) || (!again && taken.some(t => t.body === s.body)) || taken.some(t => Math.hypot(t.x - s.x, t.z - s.z) < 0.75)) continue
      taken.push(s)
    }
    taken.forEach((s, i) => {
      const f = foot(s.x, s.z), cx = Math.min(3, Math.floor(s.x)), cz = Math.min(3, Math.floor(s.z))
      this.strands.push({ ...f, ox: s.ox, oz: s.oz, snap: mix(MELT.snap[0], MELT.snap[1], taken.length > 1 ? i / (taken.length - 1) : 0.4), region: region.get([cx, this.y1 - 1, cz].join())!, hang: null })
    })

    const rest = (cx: number, cz: number) => under.get(cz * 4 + cx) ?? -1
    const lay = (x: number, z: number, r: number, id: number, late: number): void => {
      const cx = Math.min(3, Math.floor(x)), cz = Math.min(3, Math.floor(z))
      if (this.beads.length >= few.beads || !firm(cx, cz) || this.beads.some(b => Math.hypot(b.x - x, b.z - z) < (b.r + r) * 0.9)) return
      this.beads.push({ ...foot(x, z), y: this.y0, r, hold: (r - MELT.bead * 0.85) * 1.6, from: 23.4 + late * 0.3, gone: MELT.end - 2.4 + late * 0.6, under: rest(cx, cz), region: id })
    }
    this.strands.forEach((s, i) => lay(mix(Math.floor(s.x) + 0.5, s.x, 0.55), mix(Math.floor(s.z) + 0.5, s.z, 0.55), MELT.bead * 1.12, region.get([Math.floor(s.x), this.y0, Math.floor(s.z)].join()) ?? s.region, 2.4 - i * 0.2))
    // 色ごとに一つずつ。大きさと位置をばらつかせ、粒が等間隔に並んで見えないようにする
    const list = plan.gone.map((g, i) => ({ i, c: g.cells.filter(c => c[1] === this.y0 && firm(c[0], c[2])) })).filter(g => g.c.length)
    list.sort((a, b) => Math.max(...b.c.map(c => facing(c[0], c[2]))) - Math.max(...a.c.map(c => facing(c[0], c[2]))))
    for (const pass of [0, 1]) for (const { i, c } of list) {
      const s = [...c].sort((p, q) => facing(q[0], q[2]) - facing(p[0], p[2]))[pass]
      if (s) lay(s[0] + 0.5 + wobble(i * 3 + pass) * 0.4, s[2] + 0.5 + wobble(i * 5 + pass + 1) * 0.4, MELT.bead * (0.6 + Math.abs(wobble(i + pass * 9 + 2))), i, 1 + wobble(i + 4) * 2)
    }

    // 下の空いたマスへ落ちる雫。最初の支持面までの高さを先に調べる
    const cells = new Map<string, number>()
    for (const [body, { cells: cs }] of plan.left.entries()) for (const c of cs) cells.set(c.join(), body)
    const holes: { x: number; z: number; y: number; body: number }[] = []
    if (this.y0 > 0) for (let z = 0; z < 4; z++) for (let x = 0; x < 4; x++) {
      if (firm(x, z)) continue
      let y = this.y0 - 1
      while (y > 0 && !cells.has([x, y - 1, z].join())) y--
      holes.push({ x, z, y, body: cells.get([x, y - 1, z].join()) ?? -1 })
    }
    const fall = (h: (typeof holes)[number], x: number, z: number, start: number): Drip => ({
      ...foot(x, z), y: h.y, start, land: start + Math.sqrt((2 * Math.max(0, this.y0 - MELT.droop - h.y)) / RULES.gravity) * RULES.tickHz,
      r: 0.1, under: h.body, region: region.get([h.x, this.y0, h.z].join())!,
    })
    // 糸の足元が空いていれば、先に雫がぶら下がる。糸が切れたら一緒に落ちる
    for (const s of this.strands) {
      const h = holes.find(h => h.x === Math.min(3, Math.floor(s.x)) && h.z === Math.min(3, Math.floor(s.z)))
      if (h) this.drips.push((s.hang = fall(h, s.x, s.z, s.snap)))
    }
    holes.sort((a, b) => facing(b.x, b.z) - facing(a.x, a.z))
    for (const h of holes) {
      if (this.drips.length >= few.drips || this.loose >= few.loose) break
      const x = h.x + 0.5 + 0.12 * eye[0], z = h.z + 0.5 + 0.12 * eye[1]
      if (this.drips.some(d => Math.hypot(d.x - x, d.z - z) < 1.2)) continue
      this.drips.push(fall(h, x, z, 13 + this.drips.length * 1.6))
      this.loose++
    }
  }

  /** 場所ごとに決まっていて動かないむら */
  private grain(seed: number): void {
    const { n, X } = this
    const p = (k: number) => (seed * 2.399 + k * 1.71) % 6.283, [p0, p1, p2, p3] = [p(0), p(1), p(2), p(3)]
    // 壁を通り抜けない流れ。流れ関数の回転なので、寄り集まりも湧き出しもしない
    const waves = ([[3, 2, 0.6, 4], [4, 5, 0.4, 5], [5, 3, 0.35, 6]] as const).map(([i, j, a, f]) => {
      const kx = (i * Math.PI) / 4, kz = (j * Math.PI) / 4, k = (a * Math.cos(p(f)) >= 0 ? a : -a) / Math.max(kx, kz)
      return { a: k * kz, b: k * kx, sx: X.map(x => Math.sin(kx * x)), cx: X.map(x => Math.cos(kx * x)), sz: X.map(z => Math.sin(kz * z)), cz: X.map(z => Math.cos(kz * z)) }
    })
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const o = this.at(ix, iz), x = X[ix]!, z = X[iz]!
      this.wall[o] = 1 - ease(0.05, 0.5, Math.min(x, z, 4 - x, 4 - z))
      const v = 0.5 + 0.25 * (Math.sin(1.9 * x + 1.1 * z + p0) + Math.sin(-1.2 * x + 2.3 * z + p1))
      this.lag[o] = MELT.lag * v * (1 - 0.8 * this.open[o]!)
      // しずくから遠い所ほど先に乾く。距離に比例させ、ふちが一定の速さで寄っていくようにする
      // しずく同士の中間を尖らせず、膜の穴を丸く開かせる
      let sum = 0, pull = 0
      for (const b of this.beads) sum += Math.exp(-4.5 * (Math.sqrt((x - b.x) ** 2 + (z - b.z) ** 2) - b.hold))
      for (const s of this.strands) {
        const d2 = (x - s.x) ** 2 + (z - s.z) ** 2
        pull = Math.max(pull, Math.exp(-d2 / 0.24 ** 2))
        // 糸が引いている根元は遅くまで残る。下が空いていれば、雫が離れる前に膜のほうが先に引く
        sum += Math.exp(-4.5 * (Math.sqrt(d2) + (s.hang ? 0.34 : 0)))
      }
      // 壁に触れているふちは、先に壁から離れる
      const side = Math.min(x, z, 4 - x, 4 - z), near = sum > 0 ? -Math.log(sum) / 4.5 : 1
      // 中心で折り返す所も丸める。折れたままだと、液面に輪が映る
      const far = ROUND * Math.log(1 + Math.exp(near / ROUND))
      this.keep[o] = far + 0.4 * Math.exp(-((side / 0.3) ** 2)) + 0.06 * (1 + Math.sin(3.7 * x + p2) * Math.sin(3.1 * z + p3)) * Math.min(1, far * 2)
      this.reach = Math.max(this.reach, this.keep[o]!)
      this.pull[o] = pull
      let fx = 0, fz = 0
      for (const q of waves) { fx += q.a * q.sx[ix]! * q.cz[iz]!; fz -= q.b * q.cx[ix]! * q.sz[iz]! }
      const l = Math.sqrt(fx * fx + fz * fz), c = l > 1 ? 1 / l : 1
      this.fx[o] = fx * c; this.fz[o] = fz * c
    }
    for (let o = 0; o < this.keep.length; o++) this.keep[o] = 1 - this.keep[o]! / this.reach
    // 水位ごとに、そこまでに退く面積を数え、逆に引けるようにする
    const sum = new Float64Array(TIDE), wide = X.map((_, i) => ((X[Math.min(n - 1, i + 1)]! - X[Math.max(0, i - 1)]!) / 8))
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) sum[Math.min(TIDE - 1, Math.floor(this.keep[iz * n + ix]! * TIDE))]! += wide[ix]! * wide[iz]!
    let acc = 0, k = 0
    for (let i = 0; i <= TIDE; i++) {
      while (k < TIDE && acc + sum[k]! < i / TIDE - 1e-9) acc += sum[k++]!
      this.tide[i] = Math.min(1, (k + (sum[k] ? (i / TIDE - acc) / sum[k]! : 0)) / TIDE)
    }
    this.tide[TIDE] = 1
  }
  /** この時刻の水位 */
  private level(t: number): number {
    const gone = 1 - film(t), at = (v: number): number => { const i = Math.min(TIDE - 1, Math.floor(v * TIDE)); return mix(this.tide[i]!, this.tide[i + 1]!, v * TIDE - i) }
    return gone < THIN ? mix(FULL, at(THIN), gone / THIN) : at(gone)
  }

  private mound(plan: Plan): void {
    const { n, X } = this, id = new Map<number, number>()
    plan.gone.forEach((g, i) => { for (const c of g.cells) if (c[1] === this.y1 - 1) id.set(c[2] * 4 + c[0], i) })
    // 隣り合うマスの色が違う辺を集め、そこからの近さで浅い谷にする
    const lines: { x0: number; z0: number; x1: number; z1: number }[] = []
    for (let z = 0; z < 4; z++) for (let x = 0; x < 4; x++) {
      const a = id.get(z * 4 + x)
      if (x < 3 && id.get(z * 4 + x + 1) !== a) lines.push({ x0: x + 1, z0: z, x1: x + 1, z1: z + 1 })
      if (z < 3 && id.get(z * 4 + 4 + x) !== a) lines.push({ x0: x, z0: z + 1, x1: x + 1, z1: z + 1 })
    }
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const x = X[ix]!, z = X[iz]!
      let d2 = 9
      for (const q of lines) { const a = Math.max(q.x0 - x, x - q.x1, 0), b = Math.max(q.z0 - z, z - q.z1, 0); d2 = Math.min(d2, a * a + b * b) }
      const side = Math.min(x, z, 4 - x, 4 - z)
      this.vale[this.at(ix, iz)] = Math.min(1.2, Math.exp(-d2 / 0.34 ** 2) + 0.9 * Math.exp(-((side / 0.32) ** 2)))
    }
  }

  /** t は消去からの tick。液膜の底、厚み、流れ、ぬれている範囲を求める */
  flow(t: number): void {
    const { n, X, sag, lag, wall, keep, pull, fx, fz, vale, bot, thick, wet, dx, dz, bx, bz, tx, tz, tall } = this
    const sink = ease(MELT.sag[0], MELT.sag[1], t), run = MELT.bulge * ease(3, 22, t)
    const wave = MELT.wave * ease(3, 11, t) * (1 - 0.75 * ease(15, 25, t))
    const dip = MELT.mound * ease(3, 13, t)
    const lift = MELT.meniscus * ease(5, 14, t) * (1 - ease(21, 27, t)), dry = (this.ebb = this.level(t))
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const o = iz * n + ix, x = X[ix]!, z = X[iz]!
      const h = level(t - lag[o]! * (1 - t / 34))
      const ripple = wave * (Math.sin(2.3 * x + 1.2 * z - 0.16 * t) + 0.7 * Math.sin(-1.5 * x + 2.7 * z + 0.13 * t + 1.3) + 0.4 * Math.sin(3.2 * x - 2.1 * z - 0.18 * t))
      const w = (wet[o] = Math.min(1, (keep[o]! - dry) * 3.2))
      // 退いていく液膜は、ふちに厚く集まる
      const rim = w < 1 ? Math.max(0, w) ** 0.5 * (1 + 0.55 * Math.max(0, w) * (1 - Math.max(0, w)) * 4) : 1
      const top = (tall * h - dip * vale[o]! * Math.sqrt(h)) * rim + (ripple * Math.min(1, h * 1.4) + lift * pull[o]!) * Math.min(1, Math.max(0, w)) * (1 - 0.5 * wall[o]!)
      thick[o] = Math.min(tall, Math.max(0.0015, top))
      // 退くふちは、垂れた分も一緒に引き上げる
      bot[o] = sag[o]! * sink * (0.3 + 0.7 * Math.max(0, w))
      dx[o] = fx[o]! * run; dz[o] = fz[o]! * run
    }
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const a = Math.max(0, ix - 1), b = Math.min(n - 1, ix + 1), c = Math.max(0, iz - 1), d = Math.min(n - 1, iz + 1)
      const o = iz * n + ix, l = iz * n + a, m = iz * n + b, u = c * n + ix, v = d * n + ix, kx = 1 / (X[b]! - X[a]!), kz = 1 / (X[d]! - X[c]!)
      bx[o] = (bot[m]! - bot[l]!) * kx; tx[o] = (thick[m]! - thick[l]!) * kx
      bz[o] = (bot[v]! - bot[u]!) * kz; tz[o] = (thick[v]! - thick[u]!) * kz
    }
  }

  /** 溶ける前の点を、いまの液膜の中へ移す。光の計算の粒と気泡に使う */
  carry(x: number, y: number, z: number, out: number[]): void {
    const o = this.at(this.index(Math.min(4, Math.max(0, x))), this.index(Math.min(4, Math.max(0, z)))), v = Math.min(1, Math.max(0, (y - this.y0) / this.tall))
    out[0] = x + this.dx[o]! * v; out[1] = this.y0 + this.bot[o]! * (1 - LEVEL * v) + v * this.thick[o]!; out[2] = z + this.dz[o]! * v
    out[3] = this.wet[o]! > 0 ? this.thick[o]! / this.tall : 0
  }
}

/** 一つの色の、閉じた液膜の面と、そこから出る糸としずく */
export type MeltMesh = {
  body: SoftBody
  pos: Float32Array; nor: Float32Array; wet: Float32Array; rest: Float32Array; index: Uint32Array
  /** 液膜が退いたら描かない */
  shown: boolean
}
/** 面の三角形を4つに割ったもの。元の頂点のあとに、辺の中点が続く */
type Fine = { ends: Uint32Array; index: Uint32Array; rest: Float32Array }
const fines = new WeakMap<Surface, Fine>()
export function refine(surf: Surface): Fine {
  let f = fines.get(surf)
  if (f) return f
  const n = surf.pos.length / 3, mid = new Map<number, number>(), ends: number[] = [], index = new Uint32Array(surf.index.length * 4)
  const half = (a: number, b: number): number => {
    const key = a < b ? a * n + b : b * n + a
    let m = mid.get(key)
    if (m === undefined) { mid.set(key, (m = n + ends.length / 2)); ends.push(a, b) }
    return m
  }
  for (let i = 0; i < surf.index.length; i += 3) {
    const a = surf.index[i]!, b = surf.index[i + 1]!, c = surf.index[i + 2]!, p = half(a, b), q = half(b, c), r = half(c, a)
    index.set([a, p, r, p, b, q, r, q, c, p, q, r], i * 4)
  }
  f = { ends: new Uint32Array(ends), index, rest: new Float32Array(surf.pos.length + (ends.length / 2) * 3) }
  spread(surf.pos, f, f.rest)
  fines.set(surf, f)
  return f
}
/** 元の頂点の値を、辺の中点にも行き渡らせる */
function spread(src: Float32Array, { ends }: Fine, out: Float32Array): Float32Array {
  out.set(src)
  for (let i = 0, k = src.length; i < ends.length; i += 2, k += 3) {
    const a = ends[i]! * 3, b = ends[i + 1]! * 3
    out[k] = (src[a]! + src[b]!) / 2; out[k + 1] = (src[a + 1]! + src[b + 1]!) / 2; out[k + 2] = (src[a + 2]! + src[b + 2]!) / 2
  }
  return out
}
const halves = (p: readonly number[]): number[] => p.flatMap((v, i) => (i ? [(p[i - 1]! + v) / 2, v] : [v]))

type Film = {
  sheet: Sheet; mesh: MeltMesh; verts: number
  /** 糸としずく。液膜とは別の塊として描き、細くても色が残る濃さにする */
  drops: MeltMesh | null
  /** 接触時の位置、丸い静止形状への差、マスの境目への差、動きの勢い */
  P: Float32Array; N: Float32Array; relax: Float32Array; fill: Float32Array; drift: Float32Array
  node: Int32Array; top: Float32Array
  strands: Strand[]; beads: Bead[]; drips: Drip[]
}

/** 回転体 n 個ぶんの、静止形状と三角形 */
function lathe(n: number): [Float32Array, Uint32Array] {
  const rest = new Float32Array(n * PART_VERTS * 3), index = new Uint32Array(n * RINGS * SEGS * 6)
  let e = 0
  for (let p = 0; p < n; p++) for (let r = 0; r <= RINGS; r++) for (let s = 0; s < SEGS; s++) {
    const base = p * PART_VERTS, a = base + r * SEGS + s, c = base + r * SEGS + ((s + 1) % SEGS), w = (s / SEGS) * 2 * Math.PI
    rest.set([p + Math.cos(w) * 0.1, r / RINGS, Math.sin(w) * 0.1], a * 3)
    if (r < RINGS) { index.set([a, a + SEGS, c, c, a + SEGS, c + SEGS], e); e += 6 }
  }
  return [rest, index]
}

const planOf = (p: Pour): Plan => ({ gone: p.gone.map(g => ({ cells: g.cells, color: g.body.color })), left: p.left })
const draftKey = (p: Plan, params: readonly number[], fine: boolean): string =>
  [p.gone.map(g => `${g.color}:${g.cells.join(';')}`).join('|'), p.left.map(g => g.cells.join(';')).join('|'), params.length, fine].join('/')

export type Pose = { R: ArrayLike<number>; pos: ArrayLike<number>; pivot: ArrayLike<number> }
/** 一つの断片の、接触時の揺れによらない部分。still は揺れのない丸い形、fill はそこからマスの境目への差 */
type Still = { sheet: Sheet; fine: Fine | null; node: Int32Array; top: Float32Array; still: Float32Array; fill: Float32Array; index: Uint32Array; rest: Float32Array; pose: number[] }

/** 盤面のセルだけで決まる下ごしらえ。着地してから消えるまでの間に、少しずつ済ませておける */
export class Draft {
  readonly key: string
  readonly sheets: Sheet[] = []
  private stills = new Map<number, Still>()

  constructor(readonly plan: Plan, params: readonly number[], readonly fine: boolean, eye: readonly [number, number], few: Few) {
    this.key = draftKey(plan, params, fine)
    const ys = [...new Set(plan.gone.flatMap(g => g.cells.map(c => c[1])))].sort((a, b) => a - b)
    const seed = plan.gone.reduce((s, g) => s + g.color * 3 + g.cells.length, ys[0]! * 7)
    // 本数は波全体での上限。離れた層が同時に消えるときは分け合い、上の層が余らせた分は下へ回す
    const rest = { ...few }, grid = fine ? halves(params) : params
    let more = ys.filter((y, i) => ys[i - 1] !== y - 1).length
    for (let i = ys.length - 1; i >= 0;) {
      let j = i
      while (j > 0 && ys[j - 1] === ys[j]! - 1) j--
      const share = (n: number): number => Math.ceil(n / more), mine = { strings: share(rest.strings), drips: share(rest.drips), loose: share(rest.loose), beads: share(rest.beads) }
      const s = new Sheet(ys[j]!, ys[i]! + 1, grid, plan, seed + ys[j]!, eye, mine)
      more--
      rest.strings -= s.strands.length; rest.drips -= s.drips.length; rest.loose -= s.loose; rest.beads -= s.beads.length
      this.sheets.push(s)
      i = j - 1
    }
  }

  still(i: number, surf: Surface, { R, pos, pivot }: Pose): Still {
    // 切り分けても変わらない、ローカルからワールドへの写し方
    const pose = Array.from(R), off = [0, 1, 2].map(r => pos[r]! - pose[r * 3]! * pivot[0]! - pose[r * 3 + 1]! * pivot[1]! - pose[r * 3 + 2]! * pivot[2]!)
    pose.push(...off)
    const had = this.stills.get(i)
    if (had && had.pose.every((v, k) => Math.abs(v - pose[k]!) < 2e-3)) return had
    const y = this.plan.gone[i]!.cells[0]![1], sheet = this.sheets.find(s => y >= s.y0 && y < s.y1)!
    const fine = this.fine ? refine(surf) : null, len = fine ? fine.rest.length : surf.pos.length, verts = len / 3
    const wide = (a: Float32Array): Float32Array => (fine ? spread(a, fine, new Float32Array(len)) : a)
    const shape = wide(surf.startPos ?? surf.pos), raw = wide(surf.raw)
    const still = new Float32Array(len), fill = new Float32Array(len), node = new Int32Array(verts), top = new Float32Array(verts), s = [0, 0, 0], q = [0, 0, 0]
    const [R0, R1, R2, R3, R4, R5, R6, R7, R8, ox, oy, oz] = pose as [number, number, number, number, number, number, number, number, number, number, number, number]
    const world = (src: Float32Array, k: number, out: number[]): void => {
      const a = src[k]!, c = src[k + 1]!, d = src[k + 2]!
      out[0] = R0 * a + R1 * c + R2 * d + ox; out[1] = R3 * a + R4 * c + R5 * d + oy; out[2] = R6 * a + R7 * c + R8 * d + oz
    }
    for (let v = 0, k = 0; v < verts; v++, k += 3) {
      world(shape, k, s); world(raw, k, q)
      const x = q[0]!, z = q[2]!
      node[v] = sheet.at(sheet.index(x), sheet.index(z))
      const up = (q[1]! - sheet.y0) / sheet.tall, side = Math.min(x, z, 4 - x, 4 - z)
      top[v] = up > 1 - 1e-4 ? 1 - ease(0.35, 0, side) : 0
      // 色の境目は溝を埋めてつなぎ、壁ぎわの上の角には丸みを残す
      const w = 1 - ease(0.34, 0.04, side) * mix(0.3, 0.72, ease(0.1, 0.7, up))
      if (x < 1e-4) q[0] = -0.008; else if (x > 4 - 1e-4) q[0] = 4.008
      if (z < 1e-4) q[2] = -0.008; else if (z > 4 - 1e-4) q[2] = 4.008
      for (let a = 0; a < 3; a++) { still[k + a] = s[a]!; fill[k + a] = (q[a]! - s[a]!) * w }
    }
    const made: Still = { sheet, fine, node, top, still, fill, index: fine?.index ?? surf.index, rest: fine?.rest ?? surf.pos, pose }
    this.stills.set(i, made)
    return made
  }
}

/** 1回の消去で溶けるもの全部。時刻だけから形が決まり、物理・ルール・音へは何も返さない */
export class Melt {
  readonly sheets: readonly Sheet[]
  readonly films: Film[] = []
  tick = 0

  constructor(readonly pour: Pour, params: readonly number[], fine: boolean, eye: readonly [number, number], few: Few, skin: (body: SoftBody, parent?: readonly V3[]) => { surf: Surface; skin: Skin }, ready?: Draft | null) {
    const plan = planOf(pour), draft = ready?.key === draftKey(plan, params, fine) ? ready : new Draft(plan, params, fine, eye, few)
    this.sheets = draft.sheets
    pour.gone.forEach((g, i) => this.films.push(this.film(draft, i, g.body, skin(g.body, g.cells.length === g.parent.length ? undefined : g.parent))))
  }

  get done(): boolean { return this.pour.steps >= (MELT.end / RULES.tickHz) * 120 }

  private film(draft: Draft, i: number, b: SoftBody, { surf, skin }: { surf: Surface; skin: Skin }): Film {
    const { sheet, fine, node, top, still, fill, index, rest } = draft.still(i, surf, b)
    const mine = <T extends { region: number }>(l: T[]) => l.filter(q => q.region === i)
    const strands = mine(sheet.strands), beads = mine(sheet.beads), drips = mine(sheet.drips)
    const parts = strands.length + beads.length + drips.length, len = still.length, verts = len / 3
    const wide = (a: Float32Array): Float32Array => (fine ? spread(a, fine, new Float32Array(len)) : a)
    const [p0, p1, n1] = [0, 1, 2].map(() => new Float32Array(surf.pos.length)) as [Float32Array, Float32Array, Float32Array]
    // 前の刻みとの差を勢いとして残し、溶け始めで動きが急に止まらないようにする
    skin.update(0, 0, p0, n1); skin.update(1, 0, p1, n1)
    for (let k = 0; k < p0.length; k++) p0[k] = Math.max(-0.02, Math.min(0.02, p1[k]! - p0[k]!))
    const P = wide(p1), N = wide(n1), drift = wide(p0), relax = new Float32Array(len)
    for (let k = 0; k < len; k++) relax[k] = still[k]! - P[k]!
    const blank = (n: number, rest: Float32Array, index: Uint32Array): MeltMesh => ({ body: b, pos: new Float32Array(n * 3), nor: new Float32Array(n * 3), wet: new Float32Array(n).fill(1), rest, index, shown: true })
    return { sheet, mesh: blank(verts, rest, index), drops: parts ? blank(parts * PART_VERTS, ...lathe(parts)) : null, verts, P, N, relax, fill, drift, node, top, strands, beads, drips }
  }

  /** 描く時刻(tick)の形にする */
  update(t: number): void {
    this.tick = t
    for (const s of this.sheets) s.flow(t)
    for (const f of this.films) {
      if ((f.mesh.shown = t < FILM_END)) this.pourFilm(f, t)
      let at = 0
      for (const s of f.strands) { this.strand(f, at, s, t); at += PART_VERTS }
      for (const b of f.beads) { this.bead(f, at, b, t); at += PART_VERTS }
      for (const d of f.drips) { this.drip(f, at, d, t); at += PART_VERTS }
    }
  }

  private pourFilm(f: Film, t: number): void {
    const { sheet: s, P, N, relax, fill, drift, node, top, mesh, verts } = f, { pos, nor, wet } = mesh
    const rel = ease(2, 12, t), full = ease(MELT.soften[0], MELT.soften[1], t), calm = ease(0, 9, t), go = 6 * (1 - Math.exp(-t / 3)) * (1 - rel)
    const { bot, thick, dx, dz, bx, bz, tx, tz, y0, tall } = s
    for (let v = 0, k = 0; v < verts; v++, k += 3) {
      const o = node[v]!
      const x = P[k]! + drift[k]! * go + relax[k]! * rel + fill[k]! * full
      const y = P[k + 1]! + drift[k + 1]! * go + relax[k + 1]! * rel + fill[k + 1]! * full
      const z = P[k + 2]! + drift[k + 2]! * go + relax[k + 2]! * rel + fill[k + 2]! * full
      const h = (y - y0) / tall
      // 底は支持面に粘りつき、上ほど大きく流れる
      const slip = Math.min(1, Math.max(0, h)) ** 0.7
      pos[k] = x + dx[o]! * slip; pos[k + 2] = z + dz[o]! * slip
      pos[k + 1] = y0 + bot[o]! * (1 - LEVEL * h) + h * thick[o]!
      wet[v] = s.wet[o]!
      // 溝が埋まった色の境目は上を向き、隣と同じ傾きになって反射がつながる
      const j = top[v]! * calm, a = N[k]! * (1 - j), b = N[k + 1]! + (1 - N[k + 1]!) * j, c = N[k + 2]! * (1 - j)
      // 縦に潰れた分だけ上を向かせ、底と厚みの傾きに沿わせる
      const up = (b * tall) / Math.max(0.03, thick[o]!), low = 1 - LEVEL * h
      const nx = a - up * (bx[o]! * low + tx[o]! * h), nz = c - up * (bz[o]! * low + tz[o]! * h)
      const l = 1 / Math.sqrt(nx * nx + up * up + nz * nz || 1)
      nor[k] = nx * l; nor[k + 1] = up * l; nor[k + 2] = nz * l
    }
  }

  /** 軸に沿った断面(半径と高さ)から、閉じた回転体を作る */
  private turn(f: Film, at: number, x: (k: number) => number, z: (k: number) => number, r: (k: number) => number, y: (k: number) => number): void {
    const { pos, nor } = f.drops!
    for (let i = 0; i <= RINGS; i++) {
      const k = i / RINGS, e = 1 / RINGS, a = Math.max(0, k - e), b = Math.min(1, k + e)
      const R = i === 0 || i === RINGS ? 0 : Math.max(0, r(k)), Y = y(k), X = x(k), Z = z(k)
      const ra = i <= 1 ? 0 : r(a), rb = i >= RINGS - 1 ? 0 : r(b)
      let nr = y(b) - y(a), ny = ra - rb
      if (i === 0) { nr = 0; ny = -1 } else if (i === RINGS) { nr = 0; ny = 1 }
      const l = 1 / (Math.hypot(nr, ny) || 1)
      for (let s = 0; s < SEGS; s++) {
        const q = (at + i * SEGS + s) * 3, c = Math.cos((s / SEGS) * 2 * Math.PI), d = Math.sin((s / SEGS) * 2 * Math.PI)
        pos[q] = X + R * c; pos[q + 1] = Y; pos[q + 2] = Z + R * d
        nor[q] = c * nr * l; nor[q + 1] = ny * l; nor[q + 2] = d * nr * l
      }
    }
  }
  private hide(f: Film, at: number): void { f.drops!.pos.fill(0, at * 3, (at + PART_VERTS) * 3) }

  /** 糸: 太い首が伸びて細り、上端から切れて液面へ引き戻される */
  private strand(f: Film, at: number, s: Strand, t: number): void {
    const o = f.sheet.at(s.ix, s.iz), S = f.sheet, end = s.snap + MELT.recoil
    const film = S.y0 + S.bot[o]! * (1 - LEVEL) + S.thick[o]!, tip0 = S.y1
    const base = s.hang ? mix(film, this.hanging(S, s.hang, t) + s.hang.r * 1.4, 1 - Math.max(0, S.wet[o]!)) : film
    if (t < 1.5 || t >= end || tip0 - base < 0.004) { this.hide(f, at); return }
    const cut = t < s.snap ? 0 : ((t - s.snap) / MELT.recoil), back = 1 - (1 - cut) ** 2.2
    const foot = base - Math.min(0.03, S.thick[o]! * 0.5), tip = mix(tip0 + 0.012, foot + 0.02, back), tall = tip0 - base
    // 太いうちは塊の底の中央で支え、細るにつれて見える縁へ寄る。付け根は底からはみ出さない
    const mid = neck(t) * (1 - 0.3 * back), lean = 1 - Math.min(1, Math.max(0, (mid - 0.04) / 0.22)), sx = s.x - s.ox * (1 - lean), sz = s.z - s.oz * (1 - lean)
    const flare = Math.min(0.2, tall * 0.7, Math.max(0.01, 0.35 - Math.hypot(s.ox, s.oz) * lean - mid)) * (1 - ease(20, s.snap, t) * 0.35)
    // 切れる間際に上寄りがくびれ、上の付け根も細って離れる
    const pinch = ease(s.snap - 5, s.snap, t), head = flare * (1 - pinch) ** 1.3
    const bx = sx + S.dx[o]!, bz = sz + S.dz[o]!, sway = 0.03 * ease(10, 22, t) * (1 - back)
    const drop = cut > 0 ? 0.034 * (1 - cut * 0.4) : 0
    this.turn(f, at,
      k => mix(bx, sx, k) + sway * Math.sin(Math.PI * k), k => mix(bz, sz, k) - sway * 0.6 * Math.sin(Math.PI * k),
      k => {
        const thin = mid * (1 - 0.72 * pinch * Math.exp(-(((k - 0.8) / 0.22) ** 2)))
        const body = cut > 0 ? mid * (1 - 0.55 * k) * Math.sqrt(Math.min(1, (1 - k) * 9)) : thin
        return body + flare * (1 - back * 0.4) * (1 - k) ** 5 + head * k ** 6 + drop * Math.exp(-(((k - 0.9) / 0.07) ** 2))
      },
      k => mix(foot, tip, k))
  }

  /** 雫の下端の高さ */
  private hanging(S: Sheet, d: Drip, t: number): number {
    const out = ease(d.start - 5, d.start + 1, t)
    return Math.max(d.y, S.y0 - (MELT.droop * 0.75 + 0.06) * out - 0.5 * RULES.gravity * Math.max(0, (t - d.start) / RULES.tickHz) ** 2)
  }

  /** 塊が落ち始めたら、載っているしずくも一緒に下がる */
  private ride(on: number): number {
    const b = this.pour.left[on]?.body
    if (!b || b.mode !== 'fall') return 0
    return -0.5 * RULES.gravity * Math.max(0, (this.tick - RULES.squeezeTicks) / RULES.tickHz) ** 2
  }

  /** 支持面に残る、ふちの丸いしずく */
  private dome(f: Film, at: number, x: number, y: number, z: number, r: number, h: number): void {
    if (r < 0.004 || h < 0.002) { this.hide(f, at); return }
    // 底の平らな円から縁を回り、頂上へ
    this.turn(f, at, () => x, () => z,
      k => (k < 0.2 ? r * (k / 0.2) * 0.97 : r * Math.cos(((k - 0.2) / 0.8) * Math.PI * 0.5)),
      k => y + (k < 0.2 ? -0.004 : h * Math.sin(((k - 0.2) / 0.8) * Math.PI * 0.5)))
  }

  private bead(f: Film, at: number, b: Bead, t: number): void {
    const S = f.sheet, o = S.at(b.ix, b.iz), grow = ease(b.from, b.from + 2.6, t), go = Math.max(0, (t - RULES.squeezeTicks + 1) / (b.gone - RULES.squeezeTicks + 1))
    const left = go < 1 ? 1 - go ** 1.7 : 0
    // 退いてくる液膜のふちをそのまま引き継ぎ、寄りきって丸くなる
    const edge = Math.min(0.42, S.reach * (1 - S.ebb) + b.hold), r = Math.max(b.r, edge * mix(1, 0.86, ease(25, 27, t))) * left, h = b.r * MELT.beadHeight * grow * Math.sqrt(left)
    if (t < b.from || !left) { this.hide(f, at); return }
    // 広いうちは壁の内側へ寄せ、箱の外へはみ出させない
    const inside = (v: number): number => Math.min(4 - r, Math.max(r, v))
    this.dome(f, at, inside(b.x + S.dx[o]! * 0.4), b.y + S.bot[o]! * 0.4 + this.ride(b.under), inside(b.z + S.dz[o]! * 0.4), r, h)
  }

  /** 垂れの先から離れ、最初の支持面で止まって広がる */
  private drip(f: Film, at: number, d: Drip, t: number): void {
    const S = f.sheet, o = S.at(d.ix, d.iz)
    if (t < d.start - 5 || t >= MELT.end) { this.hide(f, at); return }
    const out = ease(d.start - 5, d.start + 1, t), last = 1 - ease(MELT.end - 6, MELT.end, t) ** 1.5
    const x = d.x + S.dx[o]! * 0.3, z = d.z + S.dz[o]! * 0.3
    if (t >= d.land) {
      const k = ease(d.land, d.land + 4, t)
      this.dome(f, at, x, d.y + this.ride(d.under), z, d.r * mix(0.9, 1.9, k) * last, d.r * mix(1.5, 0.5, k) * Math.sqrt(last))
      return
    }
    const low = this.hanging(S, d, t), r = d.r * out * last
    // 上へ細い尾を引く雫。尾は離れたあと縮む
    const tail = r * (2.1 + 2.6 * ease(d.start - 2, d.start + 4, t) * (1 - ease(d.start + 5, d.start + 13, t)))
    this.turn(f, at, () => x, () => z, k => (k < 0.45 ? r * Math.sin((k / 0.45) * Math.PI * 0.5) ** 0.75 : r * (1 - (k - 0.45) / 0.55) ** 1.35), k => low + tail * k * (0.55 + 0.45 * k))
  }
}
