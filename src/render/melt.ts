import { curve } from '../curve'
export { curve }
import { CELLS, colOf, rowOf, WIDE, type V3 } from '../game/types'
import type { SoftBody } from '../physics/body'
import { ISO, step5, type Surface } from '../physics/shape'
import type { Skin } from '../physics/skin'
import { MELT, RESIDUE, RULES } from '../tuning'
import { Bed, cellOf, depthOf, ease, Field, FLOAT, jitter, mix, SHORE, shoulder, Swarm, type Ground } from './liquid'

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
/** 上限の数と、液の地図の細かさ */
export type Few = { strings: number; drips: number; loose: number; grains: number; pool: number }

export const level = curve(MELT.level), neck = curve(MELT.neck)
/** 液膜を残液へ渡す時刻。ここから先の液は residue が描く */
export const FILM_END = MELT.swap

/** 薄くなるほど色を濃く集める倍率。渡す時刻には残液と同じ濃さになる */
export const density = (t: number): number => mix(Math.min(MELT.dense, Math.pow(Math.max(0.02, level(t)), -0.62)), MELT.dense, ease(FILM_END - 9, FILM_END, t))
/** 液膜の形が残液の形へ寄る割合 */
export const settling = (t: number): number => ease(MELT.gather[0], FILM_END, t)
/** 溶けていく層の上に載っていた液が、上面と一緒に下がった分 */
export const sunken = (t: number, tall: number): number => (level(t) - 1) * tall

/** 溶ける前の高さ h(底0..上1)が、時刻 t までにどれだけほどけたか。下ほど先に進み、終わりには上下がそろう */
export const loosened = (h: number, t: number): number => ease(MELT.climb * h, MELT.climb * h + MELT.loosen, t)
/** 上の輪郭が引っ込み、裾だけが壁まで広がって見える度合い */
const flared = (t: number): number => ease(MELT.hemAt[0], MELT.hemAt[1], t) * (1 - ease(MELT.hemAt[2], MELT.hemAt[3], t))
/** ほどけた所が潰れる割合の上限。これより下げると、上下の順が入れ替わりかねない */
const CRUSH = 0.93
/** 格子の点ごとの下ごしらえを、一度に進める列の数 */
const BATCH = 12
const BINS = 48, COLS = 8, GRIP = 0.24

// 回転体の分割
const RINGS = 20, SEGS = 14
const PART_VERTS = (RINGS + 1) * SEGS

/** 液面が底の凹凸をならす割合 */
const LEVEL = 0.6

type Foot = { ix: number; iz: number; x: number; z: number }
/** 糸。上は残る塊の底、下は液膜につながる */
type Strand = Foot & { ox: number; oz: number; snap: number; region: number; hang: Drip | null }
/** 空いた所へ落ちる雫。start で離れ、land で最初の支持面に着く見込み */
export type Drip = Foot & { y: number; land: number; start: number; r: number; under: number; region: number }

/** 上下に続く消える層のひとまとまり。同じ高さの盤面全体を一枚の液膜として扱い、色の違う断片を同じ流れに載せる */
class Sheet {
  readonly n: number
  readonly X: Float64Array
  /** マスの中の位置(512分割)から、いちばん近い格子の番号 */
  private near: Uint8Array
  /** 支えに沿って垂れきったときの、底の高さ(負) */
  readonly sag: Float64Array
  /** 溶け始めの遅れ、壁への近さ、糸に引かれる強さ */
  private lag: Float64Array; private wall: Float64Array; private pull: Float64Array
  /** 高さごとの [ほどけた割合を底から積み上げたもの, その高さのほどけ, 横へ流れた割合, その傾き, 引っ込み, その傾き, 四隅の丸め, その傾き] */
  readonly table = new Float64Array((BINS + 1) * COLS)
  /** 上面が沈んで縦に潰れる割合と、その分を高さ全体へならす倍率 */
  readonly squash: Float64Array; readonly even: Float64Array
  /** 壁から内向きの距離。上の輪郭だけがこの向きへ引っ込み、裾との差になる */
  readonly inX: Float64Array; readonly inZ: Float64Array
  readonly nookX: Float64Array; readonly nookZ: Float64Array
  /** 渦に沿った移動。d = u·τ + w·τ² */
  private ux: Float32Array; private uz: Float32Array; private wx: Float32Array; private wz: Float32Array
  /** 色の境目と壁ぎわの、浅いくぼみ。色ごとに丸く盛り上がって見える */
  private vale: Float64Array
  /** 下が空いている度合いと、上に塊が載っている度合い。どちらも溶けるのが少し早い */
  private open: Float64Array; private load: Float64Array
  // 毎フレーム作り直す面。bot と top は y0 からの高さ、crest は縁の丸みと厚みの起伏を除いた上面
  readonly bot: Float64Array; readonly top: Float64Array; private crest: Float64Array
  /** 厚みと、濃さの余り。余りが負の所は、もう乾いている */
  readonly thick: Float64Array; readonly wet: Float64Array
  readonly dx: Float64Array; readonly dz: Float64Array
  /** 底と上面の、横方向の傾き。法線はこれから直接求め、三角形の粗さを反射に出さない */
  readonly bx: Float64Array; readonly bz: Float64Array; readonly tx: Float64Array; readonly tz: Float64Array
  readonly strands: Strand[] = []
  readonly drips: Drip[] = []
  /** そのうち、糸と別に落ちる数 */
  loose = 0
  /** 残液が載る面と、そこを塞ぐもの */
  get bed(): Bed { return (this.laid ??= this.lay()) }
  private laid: Bed | null = null
  private readonly lay: () => Bed
  /** 残液と共通の、液の濃さの地図 */
  readonly field: Field
  private readonly swirl: Swirl
  private pooled: Gather | null = null
  private readonly start: Omit<Start, 'swirl' | 'strands' | 'drips'>
  readonly tall: number

  constructor(readonly y0: number, readonly y1: number, readonly params: readonly number[], plan: Plan, first: number, eye: readonly [number, number], few: Few) {
    const N = params.length - 1, n = (this.n = N * WIDE + 1), all = n * n
    this.tall = y1 - y0
    this.X = Float64Array.from({ length: n }, (_, i) => (i === n - 1 ? WIDE : Math.floor(i / N) + params[i % N]!))
    this.near = Uint8Array.from({ length: 513 }, (_, q) => { let b = 0; for (let i = 1; i <= N; i++) if (Math.abs(params[i]! - q / 512) < Math.abs(params[b]! - q / 512)) b = i; return b })
    const make = () => new Float64Array(all), slim = () => new Float32Array(all)
    this.sag = make(); this.lag = make(); this.wall = make(); this.pull = make(); this.vale = make(); this.open = make(); this.load = make()
    this.bot = make(); this.top = make(); this.crest = make(); this.thick = make(); this.wet = make(); this.dx = make(); this.dz = make()
    this.bx = make(); this.bz = make(); this.tx = make(); this.tz = make()
    this.ux = slim(); this.uz = slim(); this.wx = slim(); this.wz = slim()
    this.squash = make(); this.even = make(); this.inX = make(); this.inZ = make(); this.nookX = make(); this.nookZ = make()

    // 真下と真上にいる、残る塊
    const under = new Map<number, number>(), over = new Map<number, number>()
    const beds: (readonly V3[])[] = []
    for (const [body, { cells }] of plan.left.entries()) {
      const bed = cells.filter(c => c[1] === y0 - 1)
      if (bed.length) beds.push(bed)
      for (const c of bed) under.set(c[2] * WIDE + c[0], body)
      for (const c of cells) if (c[1] === y1) over.set(c[2] * WIDE + c[0], body)
    }
    const firm = (x: number, z: number) => y0 === 0 || under.has(z * WIDE + x)
    this.pick(plan, firm, over, first, eye, few)
    this.swirl = new Swirl(first)
    this.rest = this.build(beds, firm, over, plan, first)

    // 残液が載る面。液膜は、溶けきるまでにこの形へ寄る
    const free = Uint8Array.from({ length: CELLS }, (_, c) => (firm(colOf(c), rowOf(c)) ? 1 : 0))
    this.lay = () => new Bed(few.pool, y0 ? beds : null)
    this.field = new Field(few.pool)
    this.field.bound(free)
    const who = new Int16Array(CELLS * (y1 - y0)).fill(-1)
    plan.gone.forEach((g, i) => { for (const c of g.cells) if (c[1] >= y0 && c[1] < y1) who[(c[1] - y0) * CELLS + c[2] * WIDE + c[0]] = i })
    this.start = { who, color: plan.gone.map(g => g.color), free, seed: first, grains: few.grains }
  }
  /** 格子の点ごとに決まる値。点が多いので、何列かずつ小分けにして作れる */
  private *build(beds: readonly (readonly V3[])[], firm: (x: number, z: number) => boolean, over: Map<number, number>, plan: Plan, seed: number): Generator<void> {
    this.drape(beds, firm, seed)
    yield
    yield* this.grain(seed, over)
    yield* this.mound(plan)
  }
  private readonly rest: Generator<void>
  /** 一つ分だけ進める。まだ残っていれば true */
  advance(): boolean { return !this.rest.next().done }
  finish(): this { while (this.advance()); return this }

  /** 液の粒の動き。解放までは外から何も受けないので、先に全部計算しておける */
  get gather(): Gather { return this.brew(1) }
  /** 計算を割合 k まで進める。溶ける前の空いた時間に、小分けにして済ませるため */
  brew(k: number): Gather {
    this.pooled ??= new Gather({ ...this.start, swirl: this.swirl, strands: this.strands, drips: this.drips })
    this.pooled.run(k)
    return this.pooled
  }

  at(ix: number, iz: number): number { return iz * this.n + ix }
  /** 座標に最も近い格子の番号。面の頂点は必ず格子の上にある */
  index(x: number): number {
    const c = Math.min(WIDE - 1, Math.max(0, Math.floor(x + 1e-5)))
    return c * (this.params.length - 1) + this.near[Math.min(512, Math.max(0, Math.round((x - c) * 512)))]!
  }

  /** 支えの丸い肩、壁との溝、下が空いたマスへの垂れ方 */
  private drape(beds: readonly (readonly V3[])[], firm: (x: number, z: number) => boolean, seed: number): void {
    const { n, X, sag } = this, W = WIDE
    if (this.y0 === 0) return
    const floor = new Float64Array(n * n).fill(-9), solid: number[] = [], hole = new Uint8Array(CELLS)
    for (let c = 0; c < CELLS; c++) if (firm(colOf(c), rowOf(c))) solid.push(c); else hole[c] = 1
    // 支えの丸みは縦横の積なので、軸ごとに先に求める
    const S = new Float64Array(n * WIDE), a0 = new Uint8Array(n), a1 = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      const v = X[i]!
      for (let c = 0; c < W; c++) S[i * W + c] = step5(v - c) - step5(v - c - 1)
      a1[i] = Math.min(WIDE - 1, Math.floor(v)); a0[i] = v === a1[i] && v > 0 ? a1[i]! - 1 : a1[i]!
    }
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const x = X[ix]!, z = X[iz]!, o = iz * n + ix
      // 支えは塊ごとに丸い。いちばん高く支えている塊の面をとる
      let a = 0
      for (const bed of beds) {
        let s = 0
        for (const c of bed) s += S[ix * W + c[0]]! * S[iz * W + c[2]]!
        a = Math.max(a, s)
      }
      if (a > ISO + 1e-3) floor[o] = shoulder(1 - ISO / a)
      let open = false
      for (let cx = a0[ix]!; cx <= a1[ix]!; cx++) for (let cz = a0[iz]!; cz <= a1[iz]!; cz++) if (hole[cz * W + cx]) open = true
      if (open) {
        // すき間の縁から離れるほど深く垂れる
        let d = 81
        for (const c of solid) { const cx = c % W, cz = (c / W) | 0, p = Math.max(cx - x, x - cx - 1, 0), q = Math.max(cz - z, z - cz - 1, 0); d = Math.min(d, p * p + q * q) }
        this.open[o] = ease(0, 0.5, Math.sqrt(d))
        sag[o] = -MELT.droop * (0.3 + 0.7 * this.open[o]!)
      } else if (ix === 0 || iz === 0 || ix === n - 1 || iz === n - 1) {
        // 壁ぎわは、場所ごとに長さの違う舌になって垂れる
        const s = iz === 0 ? x : ix === n - 1 ? WIDE + z : iz === n - 1 ? 3 * WIDE - x : 4 * WIDE - z
        const tongue = Math.pow(0.5 + 0.5 * Math.sin(s * 5.6 + 1.5 * Math.sin(s * 1.57 + seed)), 1.6)
        const corner = ease(0.05, 0.7, Math.hypot(Math.min(x, WIDE - x), Math.min(z, WIDE - z)))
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
  private pick(plan: Plan, firm: (x: number, z: number) => boolean, over: Map<number, number>, seed: number, eye: readonly [number, number], few: Few): void {
    const region = new Map<string, number>()
    plan.gone.forEach((g, i) => { for (const c of g.cells) if (c[1] >= this.y0 && c[1] < this.y1) region.set(c.join(), i) })
    const foot = (x: number, z: number): Foot => ({ x, z, ix: this.index(x), iz: this.index(z) })
    const facing = (x: number, z: number) => (x - WIDE / 2) * eye[0] + (z - WIDE / 2) * eye[1]
    const wobble = (k: number) => Math.sin(seed * 12.9898 + k * 78.233) * 0.5

    // 糸: 塊の縁のうち、見る側に開いたマスの、縁寄り
    const spots: { x: number; z: number; ox: number; oz: number; body: number; score: number }[] = []
    for (const [k, body] of over) {
      const x = colOf(k), z = rowOf(k)
      let ox = 0, oz = 0, seen = 0
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const face = a * eye[0] + b * eye[1], nx = x + a, nz = z + b
        if (face > 0.2 && !(nx >= 0 && nz >= 0 && nx < WIDE && nz < WIDE && over.has(nz * WIDE + nx))) { ox += a * 0.2; oz += b * 0.2; seen += face }
      }
      spots.push({ x: x + 0.5 + ox, z: z + 0.5 + oz, ox: ox + wobble(k) * 0.08, oz: oz + wobble(k + 7) * 0.08, body, score: seen + facing(x + 0.5, z + 0.5) * 0.15 })
    }
    spots.sort((a, b) => b.score - a.score)
    const taken: typeof spots = []
    // まず塊ごとに1本、余れば離れた所へもう1本。足元が空いた糸は先に雫が下がるので、雫の残りがあるときだけ選ぶ
    const airy = (s: { x: number; z: number }) => !firm(Math.min(WIDE - 1, Math.floor(s.x)), Math.min(WIDE - 1, Math.floor(s.z)))
    for (const again of [false, true]) for (const s of spots) {
      if (taken.length >= few.strings) break
      if (airy(s) && taken.filter(airy).length >= few.drips) continue
      if (taken.includes(s) || (!again && taken.some(t => t.body === s.body)) || taken.some(t => Math.hypot(t.x - s.x, t.z - s.z) < 0.75)) continue
      taken.push(s)
    }
    taken.forEach((s, i) => {
      const f = foot(s.x, s.z), cx = Math.min(WIDE - 1, Math.floor(s.x)), cz = Math.min(WIDE - 1, Math.floor(s.z))
      this.strands.push({ ...f, ox: s.ox, oz: s.oz, snap: mix(MELT.snap[0], MELT.snap[1], taken.length > 1 ? i / (taken.length - 1) : 0.4), region: region.get([cx, this.y1 - 1, cz].join())!, hang: null })
    })

    // 下の空いたマスへ落ちる雫。最初の支持面までの高さを先に調べる
    const cells = new Map<string, number>()
    for (const [body, { cells: cs }] of plan.left.entries()) for (const c of cs) cells.set(c.join(), body)
    const holes: { x: number; z: number; y: number; body: number }[] = []
    if (this.y0 > 0) for (let z = 0; z < WIDE; z++) for (let x = 0; x < WIDE; x++) {
      if (firm(x, z)) continue
      let y = this.y0 - 1
      while (y > 0 && !cells.has([x, y - 1, z].join())) y--
      holes.push({ x, z, y, body: cells.get([x, y - 1, z].join()) ?? -1 })
    }
    const fall = (h: (typeof holes)[number], x: number, z: number, start: number): Drip => ({
      ...foot(x, z), y: h.y, start, land: start + Math.sqrt((2 * Math.max(0, this.y0 - MELT.droop - h.y)) / RULES.gravity) * RULES.tickHz,
      r: MELT.drip, under: h.body, region: region.get([h.x, this.y0, h.z].join())!,
    })
    // 糸の足元が空いていれば、先に雫がぶら下がる。糸が切れたら一緒に落ちる
    for (const s of this.strands) {
      const h = holes.find(h => h.x === Math.min(WIDE - 1, Math.floor(s.x)) && h.z === Math.min(WIDE - 1, Math.floor(s.z)))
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
  private *grain(seed: number, over: Map<number, number>): Generator<void> {
    const { n, X, swirl } = this, W = WIDE, load = [...over.keys()].map(c => [colOf(c), rowOf(c)] as const)
    const p = (k: number) => (seed * 2.399 + k * 1.71) % 6.283, [p0, p1] = [p(0), p(1)]
    // 渦に沿った移動は粗い格子で追い、間を補う
    const m = 6 * WIDE + 1, D = [0, 1, 2, 3].map(() => new Float32Array(m * m)), o4 = [0, 0, 0, 0]
    for (let j = 0; j < m; j++) { if (j % BATCH === BATCH - 1) yield; for (let i = 0; i < m; i++) { swirl.path((i * WIDE) / (m - 1), (j * WIDE) / (m - 1), o4); for (let k = 0; k < 4; k++) D[k]![j * m + i] = o4[k]! } }
    const read = (a: Float32Array, x: number, z: number): number => {
      const u = Math.min(m - 1.001, (x * (m - 1)) / W), v = Math.min(m - 1.001, (z * (m - 1)) / W), i = Math.floor(u), j = Math.floor(v), o = j * m + i
      return mix(mix(a[o]!, a[o + 1]!, u - i), mix(a[o + m]!, a[o + m + 1]!, u - i), v - j)
    }
    yield
    for (let iz = 0; iz < n; iz++) { if (iz % BATCH === BATCH - 1) yield; for (let ix = 0; ix < n; ix++) {
      const o = this.at(ix, iz), x = X[ix]!, z = X[iz]!
      this.ux[o] = read(D[0]!, x, z); this.uz[o] = read(D[1]!, x, z); this.wx[o] = read(D[2]!, x, z); this.wz[o] = read(D[3]!, x, z)
      this.wall[o] = 1 - ease(0.05, 0.5, Math.min(x, z, WIDE - x, WIDE - z))
      this.inX[o] = inward(x); this.inZ[o] = inward(z)
      // 四隅は、縦横どちらの壁にも近い所だけを斜めに引いて丸める
      const nook = Math.abs(nearWall(x) * nearWall(z)); this.nookX[o] = nook * Math.sign(WIDE / 2 - x); this.nookZ[o] = nook * Math.sign(WIDE / 2 - z)
      let d = 9
      for (const [cx, cz] of load) d = Math.min(d, Math.hypot(Math.max(cx - x, x - cx - 1, 0), Math.max(cz - z, z - cz - 1, 0)))
      this.load[o] = 1 - ease(0, 0.7, d)
      // 荷重のかかった肩と、空いた側の縁から先に崩れる
      const v = 0.5 + 0.25 * (Math.sin(1.9 * x + 1.1 * z + p0) + Math.sin(-1.2 * x + 2.3 * z + p1))
      this.lag[o] = MELT.lag * v * (1 - 0.8 * this.open[o]!) * (1 - 0.6 * this.load[o]!)
      let pull = 0
      for (const s of this.strands) pull = Math.max(pull, Math.exp(-((x - s.x) ** 2 + (z - s.z) ** 2) / 0.24 ** 2))
      this.pull[o] = pull
    } }
  }

  private *mound(plan: Plan): Generator<void> {
    const { n, X } = this, id = new Map<number, number>()
    plan.gone.forEach((g, i) => { for (const c of g.cells) if (c[1] === this.y1 - 1) id.set(c[2] * WIDE + c[0], i) })
    // 隣り合うマスの色が違う辺を集め、そこからの近さで浅い谷にする
    const lines: { x0: number; z0: number; x1: number; z1: number }[] = []
    for (let z = 0; z < WIDE; z++) for (let x = 0; x < WIDE; x++) {
      const a = id.get(z * WIDE + x)
      if (x < WIDE - 1 && id.get(z * WIDE + x + 1) !== a) lines.push({ x0: x + 1, z0: z, x1: x + 1, z1: z + 1 })
      if (z < WIDE - 1 && id.get(z * WIDE + WIDE + x) !== a) lines.push({ x0: x, z0: z + 1, x1: x + 1, z1: z + 1 })
    }
    for (let iz = 0; iz < n; iz++) { if (iz % BATCH === 0) yield; for (let ix = 0; ix < n; ix++) {
      const x = X[ix]!, z = X[iz]!
      let d2 = 9
      for (const q of lines) { const a = Math.max(q.x0 - x, x - q.x1, 0), b = Math.max(q.z0 - z, z - q.z1, 0); d2 = Math.min(d2, a * a + b * b) }
      const side = Math.min(x, z, WIDE - x, WIDE - z)
      this.vale[this.at(ix, iz)] = Math.min(1.2, Math.exp(-d2 / 0.34 ** 2) + 0.9 * Math.exp(-((side / 0.32) ** 2)))
    } }
  }

  /** t は消去からの tick。液膜の底、上面、流れ、ぬれている範囲を求める */
  flow(t: number): void {
    const { n, X, sag, lag, wall, pull, vale, open, squash, bot, top, crest, thick, wet, dx, dz, bx, bz, tx, tz, tall, field, bed, even } = this
    const edge = ease(MELT.sag[0], MELT.sag[1], t), hole = ease(MELT.sagOpen[0], MELT.sagOpen[1], t), run = MELT.bulge * churn(t)
    // 上面がほどけるまでは、液面の起伏を出さない
    const wave = MELT.wave * ease(MELT.climb, MELT.climb + 8, t) * (1 - 0.75 * ease(15, 25, t))
    const dip = MELT.mound * ease(MELT.climb, MELT.climb + 9, t)
    this.rack(t)
    const most = this.table[BINS * COLS]!
    const lift = MELT.meniscus * ease(5, 14, t) * (1 - ease(20, FILM_END, t))
    // 粒の寄り合いが、しだいに形を決める。初めは一面が液で、濃さの足りない所から乾いていく
    const w = settling(t), near = ease(MELT.gather[1], FILM_END - 1, t), dry = drying(t)
    if (w > 0) { field.clear(); this.gather.each(t, (x, z, r, a) => field.splat(x, z, r, a)); field.settle(near) }
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const o = iz * n + ix, x = X[ix]!, z = X[iz]!
      const h = level(t - lag[o]! * (1 - t / 34))
      const ripple = wave * (Math.sin(2.3 * x + 1.2 * z - 0.16 * t) + 0.7 * Math.sin(-1.5 * x + 2.7 * z + 0.13 * t + 1.3) + 0.4 * Math.sin(3.2 * x - 2.1 * z - 0.18 * t))
      let T = tall * h - dip * vale[o]! * Math.sqrt(h) + (ripple * Math.min(1, h * 1.4) + lift * pull[o]!) * (1 - 0.5 * wall[o]!), e = 2
      let b = sag[o]! * mix(edge, hole, open[o]!), low = b * (1 - LEVEL), skin = 0
      dx[o] = (this.ux[o]! + this.wx[o]! * run) * run; dz[o] = (this.uz[o]! + this.wz[o]! * run) * run
      if (w > 0) {
        // 流れた先の場所で、残液と同じ地図を読む
        const u = x + dx[o]!, v = z + dz[o]!, f = field.read(field.phi, u, v), base = field.read(bed.base, u, v) + FLOAT
        e = f - SHORE + dry
        skin = depthOf(f) * w
        T = Math.max(0.0015, mix(T, depthOf(f) + field.read(bed.fill, u, v), w))
        b = mix(b, base, w); low = mix(low, base, w)
      }
      T = Math.min(tall, Math.max(0.0015, T))
      squash[o] = most > 1e-6 ? Math.min(CRUSH, (1 - T / tall) / most) : 0; even[o] = 1 / (1 - squash[o]! * most)
      thick[o] = T; wet[o] = e; bot[o] = b; crest[o] = low + T - skin
      top[o] = Math.max(b + 0.0015, low + T)
    }
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const a = Math.max(0, ix - 1), b = Math.min(n - 1, ix + 1), c = Math.max(0, iz - 1), d = Math.min(n - 1, iz + 1)
      const o = iz * n + ix, l = iz * n + a, m = iz * n + b, u = c * n + ix, v = d * n + ix, kx = 1 / (X[b]! - X[a]!), kz = 1 / (X[d]! - X[c]!)
      bx[o] = (bot[m]! - bot[l]!) * kx; tx[o] = (crest[m]! - crest[l]!) * kx
      bz[o] = (bot[v]! - bot[u]!) * kz; tz[o] = (crest[v]! - crest[u]!) * kz
    }
  }

  /**
   * 溶ける前の高さ h が、いまの厚みの中のどこに来るか。out は [高さの割合, その場所の縦の伸び, 横へ流れた割合, その傾き, 引っ込み, その傾き, 四隅の丸め, その傾き]。
   * 上面の高さは変えずに、沈んだ分を先にほどけた下の方へ多く配る。溶ける前の高さだけから決まるので、沈んだ所が続けて溶けることはない。
   */
  fold(o: number, h: number, out: Float64Array): void {
    const a = this.squash[o]!, T = this.table, all = this.even[o]!
    const u = h <= 0 ? 0 : h >= 1 ? BINS : h * BINS, i = u >= BINS ? BINS - 1 : u | 0, f = u - i, p = i * COLS, q = p + COLS, g = 1 - f
    if (h < 0 || h > 1) { out[0] = h; out[1] = 1 } else { out[0] = (h - a * (T[p]! * g + T[q]! * f)) * all; out[1] = (1 - a * (T[p + 1]! * g + T[q + 1]! * f)) * all }
    out[2] = T[p + 2]! * g + T[q + 2]! * f; out[3] = T[p + 3]! * g + T[q + 3]! * f
    out[4] = T[p + 4]! * g + T[q + 4]! * f; out[5] = T[p + 5]! * g + T[q + 5]! * f; out[6] = T[p + 6]! * g + T[q + 6]! * f; out[7] = T[p + 7]! * g + T[q + 7]! * f
  }
  /** fold で求めた高さの、横への移動。液面の頂点も、気泡も、光の計算の粒も、同じ式で動かす */
  sideX(o: number, m: Float64Array): number { return this.dx[o]! * m[2]! + this.inX[o]! * m[4]! + this.nookX[o]! * m[6]! }
  sideZ(o: number, m: Float64Array): number { return this.dz[o]! * m[2]! + this.inZ[o]! * m[4]! + this.nookZ[o]! * m[6]! }
  /** その移動の、高さに対する傾き。法線に使う */
  slantX(o: number, m: Float64Array): number { return this.dx[o]! * m[3]! + this.inX[o]! * m[5]! + this.nookX[o]! * m[7]! }
  slantZ(o: number, m: Float64Array): number { return this.dz[o]! * m[3]! + this.inZ[o]! * m[5]! + this.nookZ[o]! * m[7]! }
  /** この時刻の、高さごとの値を並べる。頂点ごとに求め直すと重いので、フレームに一度だけ */
  private rack(t: number): void {
    const { table: T } = this, stick = 1 - ease(MELT.climb, FILM_END - 5, t), out = flared(t), [p, q] = MELT.hemHigh
    for (let i = 0, k = 0; i <= BINS; i++, k += COLS) {
      const h = i / BINS, w = loosened(h, t), s = Math.min(1, Math.max(0, (h - p) / (q - p))), hem = MELT.hem * out
      T[k] = i ? T[k - COLS]! + loosened(h - 0.5 / BINS, t) / BINS : 0; T[k + 1] = w
      // 底は支持面に粘りつき、そのすぐ上のほどけた所から流れ出す。薄くなるにつれて、上下がそろって動く
      const r = Math.min(1, Math.max(0, (t - MELT.climb * h) / MELT.loosen)), dw = (-6 * r * (1 - r) * MELT.climb) / MELT.loosen, grip = ease(0, GRIP, h)
      T[k + 2] = mix(1, grip * w, stick); T[k + 3] = stick * (grip * dw + (h < GRIP ? (w * 6 * (h / GRIP) * (1 - h / GRIP)) / GRIP : 0))
      T[k + 4] = hem * s * s * (3 - 2 * s); T[k + 5] = (hem * 6 * s * (1 - s)) / (q - p)
      // 上の角はもともと丸いので、四隅は裾だけを丸める
      T[k + 6] = MELT.hemRound * out * (1 - s * s * (3 - 2 * s)); T[k + 7] = (-MELT.hemRound * out * 6 * s * (1 - s)) / (q - p)
    }
  }
  /** 上の角がほどけるまでの遅れを、高さに掛ける割合。糸の付け根だけは、引かれて先にぬれる */
  hurry(o: number): number { return 1 - 0.6 * this.pull[o]! }

  /** 溶ける前の点を、いまの液膜の中へ移す。光の計算の粒と気泡に使う */
  carry(x: number, y: number, z: number, out: number[]): void {
    const o = this.at(this.index(Math.min(WIDE, Math.max(0, x))), this.index(Math.min(WIDE, Math.max(0, z)))), v = Math.min(1, Math.max(0, (y - this.y0) / this.tall)), h = this.top[o]! - this.bot[o]!
    this.fold(o, v, FOLD)
    out[0] = x + this.sideX(o, FOLD); out[1] = this.y0 + this.bot[o]! + FOLD[0]! * h; out[2] = z + this.sideZ(o, FOLD)
    out[3] = this.wet[o]! > 0 ? h / this.tall : 0
  }
}
const FOLD = new Float64Array(COLS)
/** 高さごとの、角と溝のほどけ具合。[早い所, 壁ぎわ, 揺れの収まり] を断片の頂点へ配る */
const EASED = new Float64Array((BINS + 1) * 3)
const nearWall = (v: number): number => 1 - ease(0, 0.6, Math.min(v, WIDE - v))
/** 両側の壁から内へ向かう向き。角の丸みは形のまま寄せ、そこから中ほどへ滑らかに0になる。面は折り重ならない */
const inward = (v: number): number => (1 - ease(0.3, 1.7, v)) - (1 - ease(0.3, 1.7, WIDE - v))
/** 液膜が渦に沿って動く道のりの割合 */
const churn = (t: number): number => ease(3, FILM_END + 4, t)
/** 乾き始めを遅らせる濃さの下駄。渡す時刻に0になる */
export const drying = (t: number): number => 0.75 * (1 - ease(MELT.gather[0], FILM_END - 0.5, t))
/** 色を、断片ごとの色から粒の作る地図へ移す割合。形より先に境目を溶かす */
export const staining = (t: number): number => ease(MELT.gather[0] - 2, MELT.gather[1] + 3, t)
/** 縁の丸みを効かせる割合。膜が面いっぱいにある間は効かせない */
export const softness = (t: number): number => Math.max(0.02, ease(MELT.gather[0] - 2, MELT.gather[0] + 5, t))

/** 壁を通り抜けない流れ。流れ関数の回転なので、寄り集まりも湧き出しもせず、色の境目を裂かずに曲げる */
class Swirl {
  private waves: { kx: number; kz: number; a: number }[]
  constructor(seed: number) {
    this.waves = ([[2, 2, 0.75, 4], [3, 2, 0.5, 5], [2, 4, 0.4, 6], [5, 3, 0.25, 7]] as const).map(([i, j, a, f]) => {
      const kx = (i * Math.PI) / WIDE, kz = (j * Math.PI) / WIDE
      return { kx, kz, a: (Math.cos(seed * 2.399 + f * 1.71) >= 0 ? a : -a) / Math.max(kx, kz) }
    })
  }
  at(x: number, z: number, out: number[]): void {
    let u = 0, w = 0
    for (const { kx, kz, a } of this.waves) { u += a * kz * Math.sin(kx * x) * Math.cos(kz * z); w -= a * kx * Math.cos(kx * x) * Math.sin(kz * z) }
    out[0] = u; out[1] = w
  }
  /** 道のり 0..MELT.bulge の間の移動を、2次式の係数で返す */
  path(x: number, z: number, out: number[]): void {
    const v = [0, 0], N = 8, h = MELT.bulge / N
    let p = x, q = z, p1 = 0, q1 = 0
    for (let i = 0; i < N; i++) {
      this.at(p, q, v); this.at(p + v[0]! * h * 0.5, q + v[1]! * h * 0.5, v)
      p += v[0]! * h; q += v[1]! * h
      if (i === N / 2 - 1) { p1 = p - x; q1 = q - z }
    }
    const T = MELT.bulge, a = p - x, b = q - z
    out[2] = (2 * (a - 2 * p1)) / (T * T); out[3] = (2 * (b - 2 * q1)) / (T * T)
    out[0] = a / T - out[2] * T; out[1] = b / T - out[3] * T
  }
}

type Start = {
  /** 高さごと・マスごとの断片の番号と、その色 */
  who: Int16Array; color: readonly number[]
  free: Uint8Array; seed: number; grains: number
  swirl: Swirl; strands: readonly Strand[]; drips: readonly Drip[]
}
/** 溶けている間の液の粒。渡すまでは盤面だけで決まるので、刻みごとの位置を先に並べておく */
export class Gather {
  readonly n: number
  readonly col: Uint8Array; readonly size: Float32Array
  /** 一緒に落ちる雫の番号。なければ -1 */
  readonly cargo: Int8Array
  /** [刻み × 粒] の位置と濃さ */
  readonly x: Float32Array; readonly z: Float32Array; readonly a: Float32Array
  readonly last = FILM_END + 8
  private done = 0
  private readonly walk: (t: number) => void

  constructor({ who, color, free, seed, grains, swirl, strands, drips }: Start) {
    const s = new Swarm(), side = grains > 9 ? 4 : 3, rows = Math.max(1, Math.round(grains / side)), floors = who.length / CELLS
    const ox: number[] = [], oz: number[] = [], D: number[][] = [], cargo: number[] = [], taken = drips.map(() => 0)
    for (let c = 0; c < CELLS; c++) for (let i = 0; i < side * rows; i++) {
      const k = c * 31 + i, u = (i % side + 0.5 + (jitter(k, seed) - 0.5) * 0.8) / side, v = ((i / side | 0) + 0.5 + (jitter(k + 500, seed) - 0.5) * 0.8) / rows
      const x = colOf(c) + u, z = rowOf(c) + v
      // 二層が重なる所では、上の色をいくらか多く残す
      let y = floors - 1
      while (y > 0 && jitter(k + 900, seed + y) < 0.42) y--
      const id = who[y * CELLS + c]!, j = s.add(x, z, 0, color[id < 0 ? 0 : id]!, mix(RESIDUE.grain[0], RESIDUE.grain[1], jitter(k + 1300, seed)), 1, 0)
      if (j < 0) break
      ox.push(x); oz.push(z)
      const d = [0, 0, 0, 0]; swirl.path(x, z, d); D.push(d)
      let best = -1, near = 0.62
      if (!free[c]) drips.forEach((p, q) => { const l = Math.hypot(p.x - x, p.z - z); if (l < near && taken[q]! < 7) { near = l; best = q } })
      if (best >= 0) taken[best]!++
      cargo.push(best)
    }
    const n = (this.n = s.n), T = this.last + 1
    this.col = s.col.slice(0, n); this.size = s.size.slice(0, n); this.cargo = Int8Array.from(cargo)
    this.x = new Float32Array(T * n); this.z = new Float32Array(T * n); this.a = new Float32Array(T * n)

    // 寄り集まる先。糸が戻る所には必ず置き、残りは間隔も大きさもばらつかせる
    const many = Math.round((7 * CELLS) / 16), span = WIDE - 0.9
    const wells: { x: number; z: number; r: number }[] = strands.filter(q => free[cellOf(q.x, q.z)]).map(q => ({ x: q.x, z: q.z, r: 0.95 }))
    for (let k = 0; k < (60 * CELLS) / 16 && wells.length < many; k++) {
      const x = 0.45 + span * jitter(k, seed + 3), z = 0.45 + span * jitter(k + 70, seed + 5), r = 0.55 + 0.6 * jitter(k + 140, seed)
      if (free[cellOf(x, z)] && wells.every(q => Math.hypot(q.x - x, q.z - z) > (q.r + r) * 0.62)) wells.push({ x, z, r })
    }
    const solid = [...free.keys()].filter(c => free[c]).map(c => [colOf(c), rowOf(c)] as const)
    const g: Ground = { firm: free, solid: new Float32Array(CELLS), exit: new Int8Array(CELLS).fill(-1), link: new Float32Array(CELLS * CELLS).fill(1) }
    const mood = { ...RESIDUE.mood }
    this.walk = t => {
      this.x.set(s.x.subarray(0, n), t * n); this.z.set(s.z.subarray(0, n), t * n); this.a.set(s.amp.subarray(0, n), t * n)
      const on = ease(MELT.gather[0] - 6, MELT.gather[0] + 2, t), pull = MELT.draw * on * (1 - ease(FILM_END - 5, FILM_END + 4, t)), r0 = MELT.bulge * churn(t), r1 = MELT.bulge * churn(t + 1)
      const quick = mix(1, MELT.hurry, on * (1 - ease(FILM_END - 4, FILM_END + 6, t)))
      mood.pull = RESIDUE.mood.pull * quick * on; mood.push = RESIDUE.mood.push * quick * on; mood.near = RESIDUE.mood.near * quick * on
      for (let i = 0; i < n; i++) {
        const d = D[i]!
        s.x[i]! += (d[0]! + d[2]! * r1) * r1 - (d[0]! + d[2]! * r0) * r0; s.z[i]! += (d[1]! + d[3]! * r1) * r1 - (d[1]! + d[3]! * r0) * r0
        const q = cargo[i]!, x = s.x[i]!, z = s.z[i]!
        if (q >= 0) {
          // 雫になる分は、垂れの先へ吸い込まれる
          const p = drips[q]!, k = ease(p.start - 9, p.start, t)
          s.x[i] = mix(x, p.x, k * 0.2); s.z[i] = mix(z, p.z, k * 0.2); s.amp[i] = 1 - ease(p.start - 6, p.start + 1, t)
          s.vx[i] = s.vz[i] = 0
          continue
        }
        let fx = 0, fz = 0
        if (!free[cellOf(x, z)]) {
          // 支えのない所の液は、いちばん近い縁へ引き戻される
          let far = 9, hx = 0, hz = 0
          for (const [cx, cz] of solid) {
            const px = Math.min(cx + 0.88, Math.max(cx + 0.12, x)), pz = Math.min(cz + 0.88, Math.max(cz + 0.12, z)), l = Math.hypot(px - x, pz - z)
            if (l < far) { far = l; hx = px - x; hz = pz - z }
          }
          const k = far < 9 ? 26 * on : 0; fx += hx * k; fz += hz * k
          s.aim[i] = far < 0.55 || t < MELT.gather[0] ? 1 : 0
        } else s.aim[i] = 1
        let near = 9, hx = 0, hz = 0
        for (const w of wells) { const l = Math.hypot(w.x - x, w.z - z) / w.r; if (l < near) { near = l; hx = w.x - x; hz = w.z - z } }
        const k = near < 9 ? (pull * ease(0.25, 0.9, near)) / Math.max(0.3, Math.hypot(hx, hz)) : 0
        s.vx[i]! += (fx + hx * k) / RULES.tickHz; s.vz[i]! += (fz + hz * k) / RULES.tickHz
        s.amp[i]! += (s.aim[i]! - s.amp[i]!) * 0.18
      }
      s.step(1 / RULES.tickHz, () => g, mood)
    }
  }
  /** はじめから割合 k までの刻みを埋める */
  run(k: number): void { for (const to = Math.ceil((this.last + 1) * k); this.done < to; this.done++) this.walk(this.done) }
  /** t の粒を、一つずつ渡す */
  each(t: number, f: (x: number, z: number, r: number, a: number, i: number) => void): void {
    const { n, x, z, a, size } = this, v = Math.min(this.last - 0.001, Math.max(0, t)), k = Math.floor(v), u = v - k, p = k * n
    for (let i = 0; i < n; i++) {
      const q = mix(a[p + i]!, a[p + n + i]!, u)
      if (q > 0.01) f(mix(x[p + i]!, x[p + n + i]!, u), mix(z[p + i]!, z[p + n + i]!, u), size[i]!, q, i)
    }
  }
}

/** 一つの色の、閉じた液膜の面と、そこから出る糸としずく */
export type MeltMesh = {
  body: SoftBody
  pos: Float32Array; nor: Float32Array; rest: Float32Array; index: Uint32Array
  /** 消えた瞬間に融け合っていた面の、丸める前の位置と見えなさ */
  raw?: Float32Array; seam?: Float32Array
  /** 液の縁を画素ごとに切るための [厚み。底だけが負, 高さ, 位置xz]。回転体にはない */
  lay?: Float32Array
  /** 三角形のうち、隣の断片との間の壁を除いた数。溶け合ったあとはここまでを描く */
  outer: number
  /** 液膜を残液へ渡したら描かない */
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
  /** 糸。液膜とは別の塊として描き、細くても色が残る濃さにする */
  drops: MeltMesh | null
  /** 接触時の位置、丸い静止形状への差、マスの境目への差、動きの勢い */
  P: Float32Array; N: Float32Array; relax: Float32Array; fill: Float32Array; snug: Float32Array; drift: Float32Array
  /** 隣とくっついていた分の張り出し。溶けて溝が埋まるにつれて抜ける */
  weld: Float32Array | null
  /** 溶ける前の、マスの中での高さ。底0..上1 */
  up: Float32Array
  node: Int32Array; top: Float32Array
  strands: Strand[]
}
/** 断片の表面と、その動かし方。weld は隣とくっついた形を着せ、着せる隣がなければ null を返す */
export type Dress = { surf: Surface; skin: Skin; weld?: (pos: Float32Array, nor: Float32Array) => { pos: Float32Array; nor: Float32Array; seam: Float32Array } | null }

/** 回転体 n 個ぶんの、静止形状と三角形 */
export function lathe(n: number): [Float32Array, Uint32Array] {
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
/** 一つの断片の、接触時の揺れによらない部分。still は揺れのない丸い形、fill はそこからマスの境目への差、snug は早くから境目へ寄る割合 */
type Still = { sheet: Sheet; fine: Fine | null; node: Int32Array; top: Float32Array; up: Float32Array; still: Float32Array; fill: Float32Array; snug: Float32Array; index: Uint32Array; outer: number; rest: Float32Array; pose: number[] }

/** 盤面のセルだけで決まる下ごしらえ。着地してから消えるまでの間に、少しずつ済ませておける */
export class Draft {
  readonly key: string
  readonly sheets: Sheet[] = []
  private stills = new Map<number, Still>()

  constructor(readonly plan: Plan, params: readonly number[], readonly fine: boolean, private readonly eye: readonly [number, number], few: Few) {
    this.key = draftKey(plan, params, fine)
    const ys = [...new Set(plan.gone.flatMap(g => g.cells.map(c => c[1])))].sort((a, b) => a - b)
    const seed = plan.gone.reduce((s, g) => s + g.color * 3 + g.cells.length, ys[0]! * 7)
    // 本数は波全体での上限。離れた層が同時に消えるときは分け合い、上の層が余らせた分は下へ回す
    const rest = { ...few }, grid = fine ? halves(params) : params
    let more = ys.filter((y, i) => ys[i - 1] !== y - 1).length
    for (let i = ys.length - 1; i >= 0;) {
      let j = i
      while (j > 0 && ys[j - 1] === ys[j]! - 1) j--
      const share = (n: number): number => Math.ceil(n / more), mine = { strings: share(rest.strings), drips: share(rest.drips), loose: share(rest.loose), grains: rest.grains, pool: rest.pool }
      const s = new Sheet(ys[j]!, ys[i]! + 1, grid, plan, seed + ys[j]!, eye, mine)
      more--
      rest.strings -= s.strands.length; rest.drips -= s.drips.length; rest.loose -= s.loose
      this.sheets.push(s)
      i = j - 1
    }
  }

  /** 同じ盤面・同じ細かさから作ったものか。視点は止まる間際まで少しずつ動くので、1度ほどの差は同じ向きとみなす */
  fits(plan: Plan, params: readonly number[], fine: boolean, eye: readonly [number, number]): boolean {
    return this.key === draftKey(plan, params, fine) && Math.hypot(this.eye[0] - eye[0], this.eye[1] - eye[1]) < 0.02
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
    const still = new Float32Array(len), fill = new Float32Array(len), node = new Int32Array(verts), top = new Float32Array(verts), rise = new Float32Array(verts), snug = new Float32Array(verts), s = [0, 0, 0], q = [0, 0, 0]
    const [R0, R1, R2, R3, R4, R5, R6, R7, R8, ox, oy, oz] = pose as [number, number, number, number, number, number, number, number, number, number, number, number]
    const world = (src: Float32Array, k: number, out: number[]): void => {
      const a = src[k]!, c = src[k + 1]!, d = src[k + 2]!
      out[0] = R0 * a + R1 * c + R2 * d + ox; out[1] = R3 * a + R4 * c + R5 * d + oy; out[2] = R6 * a + R7 * c + R8 * d + oz
    }
    for (let v = 0, k = 0; v < verts; v++, k += 3) {
      world(shape, k, s); world(raw, k, q)
      const x = q[0]!, z = q[2]!
      node[v] = sheet.at(sheet.index(x), sheet.index(z))
      const up = (q[1]! - sheet.y0) / sheet.tall, side = Math.min(x, z, WIDE - x, WIDE - z)
      rise[v] = up
      top[v] = up > 1 - 1e-4 ? 1 - ease(0.35, 0, side) : 0
      // 色の境目は先に溝を埋めてつなぎ、壁ぎわの上の角の丸みは液になってから壁に沿う
      snug[v] = 1 - ease(0.34, 0.04, side) * mix(0.3, 0.72, ease(0.1, 0.7, up))
      if (x < 1e-4) q[0] = -0.008; else if (x > WIDE - 1e-4) q[0] = WIDE + 0.008
      if (z < 1e-4) q[2] = -0.008; else if (z > WIDE - 1e-4) q[2] = WIDE + 0.008
      for (let a = 0; a < 3; a++) { still[k + a] = s[a]!; fill[k + a] = q[a]! - s[a]! }
    }
    const [index, outer] = split(fine?.index ?? surf.index, raw, world, sheet)
    const made: Still = { sheet, fine, node, top, up: rise, still, fill, snug, index, outer, rest: fine?.rest ?? surf.pos, pose }
    this.stills.set(i, made)
    return made
  }
}

/** 隣の断片との間の壁を、三角形の並びの後ろへ回す */
function split(index: Uint32Array, raw: Float32Array, world: (src: Float32Array, k: number, out: number[]) => void, { y0, y1 }: Sheet): [Uint32Array, number] {
  const out = new Uint32Array(index.length), P = [[0, 0, 0], [0, 0, 0], [0, 0, 0]] as [number[], number[], number[]]
  let head = 0, tail = index.length
  for (let i = 0; i < index.length; i += 3) {
    for (let k = 0; k < 3; k++) world(raw, index[i + k]! * 3, P[k]!)
    const [a, b, c] = P, inner = [0, 1, 2].some(e => {
      const v = a[e]!, lo = e === 1 ? y0 : 0, hi = e === 1 ? y1 : WIDE
      return Math.abs(b[e]! - v) < 1e-3 && Math.abs(c[e]! - v) < 1e-3 && v > lo + 0.01 && v < hi - 0.01
    })
    const at = inner ? (tail -= 3) : (head += 3) - 3
    out[at] = index[i]!; out[at + 1] = index[i + 1]!; out[at + 2] = index[i + 2]!
  }
  return [out, head]
}

/** 1回の消去で溶けるもの全部。時刻だけから形が決まり、物理・ルール・音へは何も返さない */
export class Melt {
  readonly sheets: readonly Sheet[]
  readonly films: Film[] = []
  tick = 0

  constructor(readonly pour: Pour, params: readonly number[], fine: boolean, eye: readonly [number, number], few: Few, skin: (body: SoftBody, parent?: readonly V3[]) => Dress, ready?: Draft | null) {
    const plan = planOf(pour), draft = ready?.key === draftKey(plan, params, fine) ? ready : new Draft(plan, params, fine, eye, few)
    this.sheets = draft.sheets
    for (const s of this.sheets) s.finish()
    pour.gone.forEach((g, i) => this.films.push(this.film(draft, i, g.body, skin(g.body, g.cells.length === g.parent.length ? undefined : g.parent))))
  }

  get done(): boolean { return this.pour.steps >= (MELT.end / RULES.tickHz) * 120 }

  private film(draft: Draft, i: number, b: SoftBody, { surf, skin, weld }: Dress): Film {
    const { sheet, fine, node, top, up, still, fill, snug, index, outer, rest } = draft.still(i, surf, b)
    const mine = <T extends { region: number }>(l: T[]) => l.filter(q => q.region === i)
    const strands = mine(sheet.strands), parts = strands.length, len = still.length, verts = len / 3
    const wide = (a: Float32Array): Float32Array => (fine ? spread(a, fine, new Float32Array(len)) : a)
    const [p0, p1, n1] = [0, 1, 2].map(() => new Float32Array(surf.pos.length)) as [Float32Array, Float32Array, Float32Array]
    // 前の刻みとの差を勢いとして残し、溶け始めで動きが急に止まらないようにする
    skin.update(0, 0, p0, n1); skin.update(1, 0, p1, n1)
    for (let k = 0; k < p0.length; k++) p0[k] = Math.max(-0.02, Math.min(0.02, p1[k]! - p0[k]!))
    const fused = weld?.(p1, n1) ?? null, P = wide(p1), N = wide(fused?.nor ?? n1), stuck = fused ? wide(fused.pos) : null
    if (stuck) for (let k = 0; k < len; k++) stuck[k]! -= P[k]!
    const drift = wide(p0), relax = new Float32Array(len)
    for (let k = 0; k < len; k++) relax[k] = still[k]! - P[k]!
    const blank = (n: number, rest: Float32Array, index: Uint32Array): MeltMesh => ({ body: b, pos: new Float32Array(n * 3), nor: new Float32Array(n * 3), rest, index, outer: index.length, shown: true })
    return { sheet, mesh: { ...blank(verts, rest, index), lay: new Float32Array(verts * 4), outer, ...(fused ? { raw: wide(surf.raw), seam: wide(fused.seam) } : {}) }, drops: parts ? blank(parts * PART_VERTS, ...lathe(parts)) : null, verts, P, N, relax, fill, snug, drift, weld: stuck, up, node, top, strands }
  }

  /** 描く時刻(tick)の形にする */
  update(t: number): void {
    this.tick = t
    for (const s of this.sheets) s.flow(t)
    for (const f of this.films) {
      if ((f.mesh.shown = t < FILM_END)) this.pourFilm(f, t)
      let at = 0
      for (const s of f.strands) { this.strand(f, at, s, t); at += PART_VERTS }
    }
  }

  private pourFilm(f: Film, t: number): void {
    const { sheet: s, P, N, relax, fill, snug, drift, weld, up: high, node, top, mesh, verts } = f, { pos, nor } = mesh, lay = mesh.lay!
    const fit = (1 - MELT.lip) * ease(MELT.gather[0] - 1, MELT.gather[1] + 3, t), go0 = 6 * (1 - Math.exp(-t / 3)), [c0, c1] = MELT.corner, { bot, thick, bx, bz, tx, tz, y0, tall, dx, dz, inX, inZ, nookX, nookZ, top: crown, squash, even, table: T } = s, E = EASED
    // 角と溝のほどけは、溶ける前の高さの分だけ遅らせた時計で進める。体ごとの沈みとは別に効く
    for (let i = 0; i <= BINS; i++) { const u = t - (MELT.climb * i) / BINS; E[i * 3] = ease(c0, c1, u); E[i * 3 + 1] = MELT.lip * ease(c0 + 2, c1 + 2, u) + fit; E[i * 3 + 2] = ease(0, 9, u) }
    // 頂点は数万あるので、sheet.fold と sideX などの式をここに開いて書く
    for (let v = 0, k = 0, l4 = 0; v < verts; v++, k += 3, l4 += 4) {
      const o = node[v]!, u = Math.min(1, Math.max(0, high[v]! * s.hurry(o))) * BINS, i = Math.min(BINS - 1, u | 0), e = u - i, a0 = i * 3
      const full = mix(E[a0 + 1]! + (E[a0 + 4]! - E[a0 + 1]!) * e, E[a0]! + (E[a0 + 3]! - E[a0]!) * e, snug[v]!), rel = E[a0 + 2]! + (E[a0 + 5]! - E[a0 + 2]!) * e, go = go0 * (1 - rel)
      let x = P[k]! + drift[k]! * go + relax[k]! * rel + fill[k]! * full, y = P[k + 1]! + drift[k + 1]! * go + relax[k + 1]! * rel + fill[k + 1]! * full, z = P[k + 2]! + drift[k + 2]! * go + relax[k + 2]! * rel + fill[k + 2]! * full
      if (weld) { const g = 1 - full; if (g) { x += weld[k]! * g; y += weld[k + 1]! * g; z += weld[k + 2]! * g } }
      const h = (y - y0) / tall
      // fold: 溶ける前の高さ h が、いまの厚みの中のどこに来るか
      const w = h <= 0 ? 0 : h >= 1 ? BINS : h * BINS, b = w >= BINS ? BINS - 1 : w | 0, q1 = w - b, q0 = 1 - q1, p = b * COLS, q = p + COLS
      let g0 = h, m1 = 1
      if (!(h < 0 || h > 1)) { const a = squash[o]!, all = even[o]!; g0 = (h - a * (T[p]! * q0 + T[q]! * q1)) * all; m1 = (1 - a * (T[p + 1]! * q0 + T[q + 1]! * q1)) * all }
      const m2 = T[p + 2]! * q0 + T[q + 2]! * q1, m3 = T[p + 3]! * q0 + T[q + 3]! * q1, m4 = T[p + 4]! * q0 + T[q + 4]! * q1, m5 = T[p + 5]! * q0 + T[q + 5]! * q1, m6 = T[p + 6]! * q0 + T[q + 6]! * q1, m7 = T[p + 7]! * q0 + T[q + 7]! * q1
      const sx = dx[o]!, sz = dz[o]!, ix = inX[o]!, iz = inZ[o]!, cx = nookX[o]!, cz = nookZ[o]!, low = bot[o]!, deep = thick[o]!
      pos[k] = x + (sx * m2 + ix * m4 + cx * m6); pos[k + 2] = z + (sz * m2 + iz * m4 + cz * m6)
      pos[k + 1] = y0 + low + g0 * (crown[o]! - low)
      lay[l4] = h < 0.02 ? -1 : deep; lay[l4 + 1] = g0 * deep; lay[l4 + 2] = pos[k]!; lay[l4 + 3] = pos[k + 2]!
      // 溝が埋まった色の境目は上を向き、隣と同じ傾きになって反射がつながる
      const j = top[v]! * full, na = N[k]! * (1 - j), nb = N[k + 1]! + (1 - N[k + 1]!) * j, nc = N[k + 2]! * (1 - j)
      // その高さで縦に潰れた分と、裾へ向かって横へずれた分だけ向きを変え、底と上面の傾きに沿わせる
      const lx = sx * m3 + ix * m5 + cx * m7, lz = sz * m3 + iz * m5 + cz * m7
      const up = (nb * tall - na * lx - nc * lz) / Math.max(0.03, deep * m1)
      const nx = na - up * (bx[o]! * (1 - g0) + tx[o]! * g0), nz = nc - up * (bz[o]! * (1 - g0) + tz[o]! * g0)
      const l = 1 / Math.sqrt(nx * nx + up * up + nz * nz || 1)
      nor[k] = nx * l; nor[k + 1] = up * l; nor[k + 2] = nz * l
    }
  }

  /** 糸: 太い首が伸びて細り、上端から切れて液面へ引き戻される */
  private strand(f: Film, at: number, s: Strand, t: number): void {
    const o = f.sheet.at(s.ix, s.iz), S = f.sheet, end = s.snap + MELT.recoil, m = f.drops!
    const film = S.y0 + S.top[o]!, tip0 = S.y1, thick = S.top[o]! - S.bot[o]!
    const base = s.hang ? mix(film, hanging(S.y0, s.hang, t) + s.hang.r * 1.4, 1 - ease(0, 0.4, S.wet[o]!)) : film
    if (t < 1.5 || t >= end || tip0 - base < 0.004) { conceal(m, at); return }
    const cut = t < s.snap ? 0 : ((t - s.snap) / MELT.recoil), back = 1 - (1 - cut) ** 2.2
    const foot = base - Math.min(0.03, thick * 0.5), tip = mix(tip0 + 0.012, foot + 0.02, back), tall = tip0 - base
    // 太いうちは塊の底の中央で支え、細るにつれて見える縁へ寄る。付け根は底からはみ出さない
    const mid = neck(t) * (1 - 0.3 * back), lean = 1 - Math.min(1, Math.max(0, (mid - 0.04) / 0.22)), sx = s.x - s.ox * (1 - lean), sz = s.z - s.oz * (1 - lean)
    const flare = Math.min(0.2, tall * 0.7, Math.max(0.01, 0.35 - Math.hypot(s.ox, s.oz) * lean - mid)) * (1 - ease(20, s.snap, t) * 0.35)
    // 切れる間際に上寄りがくびれ、上の付け根も細って離れる
    const pinch = ease(s.snap - 5, s.snap, t), head = flare * (1 - pinch) ** 1.3
    S.fold(o, 1, FOLD)
    // 根元は、引っ込んだ上面の縁からはみ出さないよう、一緒に内へ寄る
    const go = 1 - ease(14, FILM_END, t), bx = sx + S.dx[o]! * go + S.inX[o]! * FOLD[4]!, bz = sz + S.dz[o]! * go + S.inZ[o]! * FOLD[4]!, sway = 0.03 * ease(10, 22, t) * (1 - back)
    const drop = cut > 0 ? 0.034 * (1 - cut * 0.4) : 0
    revolve(m, at,
      k => mix(bx, sx, k) + sway * Math.sin(Math.PI * k), k => mix(bz, sz, k) - sway * 0.6 * Math.sin(Math.PI * k),
      k => {
        const thin = mid * (1 - 0.72 * pinch * Math.exp(-(((k - 0.8) / 0.22) ** 2)))
        const body = cut > 0 ? mid * (1 - 0.55 * k) * Math.sqrt(Math.min(1, (1 - k) * 9)) : thin
        return body + flare * (1 - back * 0.4) * (1 - k) ** 5 + head * k ** 6 + drop * Math.exp(-(((k - 0.9) / 0.07) ** 2))
      },
      k => mix(foot, tip, k))
  }
}

/** 軸に沿った断面(半径と高さ)から、閉じた回転体を作る */
export function revolve({ pos, nor }: { pos: Float32Array; nor: Float32Array }, at: number, x: (k: number) => number, z: (k: number) => number, r: (k: number) => number, y: (k: number) => number): void {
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
const conceal = ({ pos }: { pos: Float32Array }, at: number): void => { pos.fill(0, at * 3, (at + PART_VERTS) * 3) }

/** 雫の下端の高さ。垂れの先で膨らみ、離れたあとは自由落下 */
export function hanging(y0: number, d: Pick<Drip, 'start' | 'y'>, t: number): number {
  const out = ease(d.start - 5, d.start + 1, t)
  return Math.max(d.y, y0 - (MELT.droop * 0.75 + 0.06) * out - 0.5 * RULES.gravity * Math.max(0, (t - d.start) / RULES.tickHz) ** 2)
}
/** 上へ細い尾を引く雫。尾は離れたあと縮む。since は離れてからの tick */
export function teardrop(m: { pos: Float32Array; nor: Float32Array }, x: number, z: number, low: number, r: number, since: number): void {
  const tail = r * (2.1 + 2.6 * ease(-2, 4, since) * (1 - ease(5, 13, since)))
  revolve(m, 0, () => x, () => z, k => (k < 0.45 ? r * Math.sin((k / 0.45) * Math.PI * 0.5) ** 0.75 : r * (1 - (k - 0.45) / 0.55) ** 1.35), k => low + tail * k * (0.55 + 0.45 * k))
}
