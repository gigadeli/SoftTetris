import { CELLS, colOf, rowOf, WIDE, type V3 } from '../game/types'
import type { SoftBody } from '../physics/body'
import { JELLIES, MELT, PHYS, RESIDUE, RULES, type Quality } from '../tuning'
import { Bed, cellOf, depthOf, ease, Field, FLOAT, jitter, mix, SHORE, SKIRT, Swarm, type Ground } from './liquid'
import { FILM_END, hanging, sunken, teardrop, type Drip, type Gather, type Melt } from './melt'

/** 液が載りうる高さの数。床が0、いちばん上の塊の上が6 */
export const LEVELS = 7
const S = PHYS.sub, SPAN = S + 1, TICK = 1 / RULES.tickHz
/** 放してから数えた刻みを、消去の開始から数えた刻みに直す */
const END = RULES.squeezeTicks + RESIDUE.life

/** 1回の消去で生まれた液。寿命は波ごとに独立し、次の波で延びも縮みもしない */
type Wave = {
  id: number; melt: Melt; t: number; ranked: number
  /** 膜のうちに支えごと落ち始めた所の、下がる段数。[高さ×一段のマス数 + マス] */
  moved: Map<number, number>
}
type Cargo = { col: number; size: number; die: number; wave: number }
/** 支えのない所へ落ちる雫。plan は、溶けている間に決めてあったもの */
type Drop = {
  x: number; z: number; y0: number; y: number; py: number; vy: number; r: number; pr: number
  /** 離れてからの tick。負なら、まだぶら下がっている */
  since: number; plan: { drip: Drip; wave: Wave } | null; cargo: Cargo[]
}
/** 着地で縁へ伝わる一度きりの波 */
type Ring = { lv: number; cells: number[]; age: number; force: number; far?: { n: number; d: Float64Array } }

/** 高さごとの場と、そこに描く面 */
class Level {
  readonly ground: Ground = { firm: new Uint8Array(CELLS), solid: new Float32Array(CELLS), exit: new Int8Array(CELLS).fill(-1), link: new Float32Array(CELLS * CELLS) }
  /** 支えの塊と、上面の粒子の番号。床と空きは null */
  readonly under: (SoftBody | null)[] = Array.from({ length: CELLS }, () => null)
  readonly top: (Int32Array | null)[] = Array.from({ length: CELLS }, () => null)
  /** ここへ載ってくる塊 */
  readonly over: (SoftBody | null)[] = Array.from({ length: CELLS }, () => null)
  /** 溶けている層の上に載っているとき、上面が下がった分 */
  readonly sunk = new Float32Array(CELLS)
  /** 支えの上面の、静止した位置からのずれ [xyz × 4×4 × マス] */
  readonly lift = new Float32Array(CELLS * SPAN * SPAN * 3)
  /** 液が載る面の形。重いので、液が載ってから beds をもとに作る */
  bed: Bed | null = null
  beds: readonly (readonly V3[])[] | null = null
  bedKey = ''
  maskKey = ''
  live = 0
  mesh: PoolMesh | null = null
}

/** 残液の面。上面と底を縁で閉じた一つの立体で、三角形は縁の線の少し外で切ってある */
export class PoolMesh {
  readonly n: number
  readonly pos: Float32Array; readonly nor: Float32Array; readonly lay: Float32Array
  readonly index: Uint32Array
  verts = 0
  count = 0
  bed: Bed | null = null
  readonly field: Field
  /** 縁の丸みと厚みの起伏を除いた上面と、厚み */
  readonly crest: Float32Array; readonly thick: Float32Array
  /** 色。[吸収 rgb, 散乱 rgb, 重み] */
  readonly tint: Float32Array
  /** 格子の点ごとの水っぽさ。tint と同じ重みで積もる */
  readonly thin: Float32Array
  readonly node: Int32Array; readonly edge: Int32Array

  constructor(readonly res: number) {
    const n = (this.n = res * WIDE + 1), a = n * n, cap = a * 2 + 6000, f = () => new Float32Array(a)
    this.field = new Field(res)
    this.crest = f(); this.thick = f()
    this.thin = f(); this.tint = new Float32Array(a * 7); this.node = new Int32Array(a); this.edge = new Int32Array(a * 3)
    this.pos = new Float32Array(cap * 3); this.nor = new Float32Array(cap * 3); this.lay = new Float32Array(cap * 4)
    this.index = new Uint32Array((n - 1) * (n - 1) * 42)
  }
}

/**
 * 消えた層の残り。粗い粒の動きから、高さごとに一枚の面を作る。
 * 柔体は読むだけで、盤面・衝突・くぼみ・音・入力へは何も返さない。
 */
export class Residue {
  readonly swarm = new Swarm()
  readonly levels = Array.from({ length: LEVELS }, () => new Level())
  private readonly grains: number[] = []
  readonly waves: Wave[] = []
  readonly drops: Drop[] = []
  private rings: Ring[] = []
  private bodies: readonly SoftBody[] = []
  private layout = ''
  private falling = new Set<SoftBody>()
  /** 落ちている間も液を載せている所。[着く高さ×一段のマス数 + マス] */
  private riding = new Set<number>()
  private serial = 1
  /** ルールの1刻みのうち、物理の何刻み目か */
  private half = 0
  res = 14
  maxDrops = 6

  constructor(quality: Pick<Quality, 'pool' | 'drips'>) { this.setQuality(quality) }
  setQuality(q: Pick<Quality, 'pool' | 'drips'>): void {
    const other = q.pool !== this.res
    this.res = q.pool; this.maxDrops = q.drips * 2
    if (!other) return
    // 細かさの違う地図を混ぜて読まないよう、支えの形もその場で作り直す。止まっている間に替えても、次の描画から正しい
    for (const l of this.levels) { l.mesh = null; l.bed = l.beds = null; l.bedKey = l.maskKey = '' }
    this.layout = ''
    if (this.busy) this.survey()
  }

  /** 液面のうねりの時計。物理の刻みで数え、止めれば止まる */
  age = 0
  flowing(alpha: number): number { return (this.age - 1 + alpha) / 120 }
  /** 進んだ刻みの数。描き直しが要るかを見分ける */
  stamp = 0
  /** 残っているか。空なら、何も計算しない */
  get busy(): boolean { return this.waves.length > 0 || this.swarm.n > 0 || this.drops.length > 0 }
  get count(): number { return this.swarm.n + this.drops.length }

  clear(): void {
    this.swarm.n = 0; this.waves.length = 0; this.drops.length = 0; this.rings = []; this.falling.clear(); this.riding.clear(); this.layout = ''; this.half = this.age = 0
    for (const l of this.levels) { l.live = 0; if (l.mesh) l.mesh.count = 0 }
  }

  /** 新しい波。液膜の間は melt が描き、swap で粒を引き取る */
  pour(melt: Melt): void {
    const w: Wave = { id: this.serial++ & 0xffff, melt, t: 0, ranked: 0, moved: new Map() }
    this.waves.push(w)
    this.half = 0
    for (const s of melt.sheets) s.drips.forEach((drip, i) => {
      const g = s.gather, cargo: Cargo[] = []
      for (let k = 0; k < g.n; k++) if (g.cargo[k] === i) cargo.push({ col: g.col[k]!, size: g.size[k]!, die: 0, wave: w.id })
      this.drops.push({ x: drip.x, z: drip.z, y0: s.y0, y: s.y0, py: s.y0, vy: 0, r: 0, pr: 0, since: -99, plan: { drip, wave: w }, cargo })
    })
    this.layout = ''
  }

  /** 上の塊を放した。落ちる塊の上に載っていた液は、塊と一緒に下の高さへ移る */
  release(moved: readonly { from: readonly V3[]; drop: number }[]): void {
    const by = new Map<number, number>()
    for (const f of moved) if (f.drop > 0) for (const c of f.from) by.set((c[1] + 1) * CELLS + c[2] * WIDE + c[0], f.drop)
    const { swarm: s } = this
    for (let i = 0; i < s.n; i++) s.lv[i]! -= by.get(s.lv[i]! * CELLS + cellOf(s.x[i]!, s.z[i]!)) ?? 0
    // まだ膜でいる液も、載っている塊と一緒に下がる
    for (const w of this.waves) if (w.t <= FILM_END) for (const [k, v] of by) w.moved.set(k, v)
    // 液を載せて落ちる塊だけが、落ちている間も支えになる
    const wet = new Set<number>()
    for (let i = 0; i < s.n; i++) wet.add(s.lv[i]! * CELLS + cellOf(s.x[i]!, s.z[i]!))
    this.riding.clear()
    for (const [k, v] of by) if (wet.has(k - v * CELLS) || this.waves.some(w => w.t <= FILM_END && w.melt.sheets.some(q => q.y0 === Math.floor(k / CELLS)))) this.riding.add(k - v * CELLS)
    this.layout = ''
  }

  /** 物理の1刻みごとに呼ぶ。液は2刻みに1回、ルールと同じ60 Hzで進む */
  tick(bodies: Iterable<SoftBody>): void {
    if (!this.busy) return
    this.half ^= 1
    this.stamp++
    this.age++
    this.bodies = [...bodies]
    if (this.half) this.step()
  }

  private step(): void {
    const { swarm: s } = this
    s.px.set(s.x.subarray(0, s.n)); s.pz.set(s.z.subarray(0, s.n))
    for (let i = 0; i < s.n; i++) s.pa[i] = s.amp[i]! * this.left(i)
    for (const w of this.waves) w.t++
    this.survey()
    // 支えのずれは描く側も書き換える。粒を進める分は、描いた回数に関わらず刻みの終わりの形で決める
    for (const [y, l] of this.levels.entries()) if (l.live) this.bend(l, 1, y)
    this.land()
    this.flow()
    s.step(TICK, lv => this.levels[lv]!.ground, RESIDUE.mood)
    this.settle()
    this.fall()
    for (const w of this.waves) if (w.t === FILM_END + 1) this.adopt(w)
    for (const w of this.waves) {
      const at = w.t === RULES.squeezeTicks + 1 ? 1 : w.t === RULES.squeezeTicks + 80 ? 2 : 0
      if (at > w.ranked) { w.ranked = at; this.rank(w) }
    }
    for (let i = s.n - 1; i >= 0; i--) if (this.left(i) <= 0 || (s.aim[i] === 0 && s.amp[i]! < 0.02)) s.drop(i)
    for (let i = this.waves.length - 1; i >= 0; i--) if (this.waves[i]!.t > END) this.waves.splice(i, 1)
    for (const l of this.levels) l.live = 0
    for (let i = 0; i < s.n; i++) this.levels[s.lv[i]!]!.live++
    for (const r of this.rings) r.age++
    this.rings = this.rings.filter(r => r.age < 60)
  }
  /** 膜から替わったあと少しかけて水っぽくなり、時間がたつほど寄り集まり、ごく遅い流れに乗って形を変え続ける */
  private flow(): void {
    const { swarm: s } = this, { drift, tighten, mood, thin } = RESIDUE
    for (let i = 0; i < s.n; i++) {
      const w = this.wave(s.wave[i]!)
      if (!w) continue
      // 抵抗が変わっても、流れの速さは変わらない
      s.thin[i] = ease(0, thin.over, (w.t - FILM_END - 1) * TICK)
      const t = (w.t - RULES.squeezeTicks) * TICK, k = drift * mix(mood.drag, thin.drag, s.thin[i]!) * TICK * ease(0, 0.8, t), x = s.x[i]!, z = s.z[i]!, a = w.id * 1.7 + s.lv[i]!
      s.rest[i] = RESIDUE.dense0 * (1 + tighten * ease(0.4, 4.6, t))
      s.vx[i]! += k * Math.sin(1.9 * z + 0.5 * t + a) * Math.cos(0.8 * x - 0.3 * t); s.vz[i]! -= k * Math.sin(1.9 * x - 0.4 * t + a * 1.3) * Math.cos(0.8 * z + 0.35 * t)
    }
  }
  private wave(id: number): Wave | undefined { for (const w of this.waves) if (w.id === id) return w; return undefined }
  /** 寿命による濃さ。終わりへ向けてなだらかに0になる */
  private left(i: number): number {
    const w = this.wave(this.swarm.wave[i]!)
    return w ? wane(this.swarm.die[i]!, w.t) : 0
  }

  /** 支えと塞がりを調べる。塊の並びが変わったときだけ組み直し、落ちてくる塊の近さは毎回見る */
  private survey(): void {
    let layout = ''
    for (const b of this.bodies) if (b.mode !== 'held') layout += `${b.id}${b.mode[0]}${b.aimPos.join()};`
    const early = this.waves.filter(w => w.t <= FILM_END).length
    layout += early
    if (layout !== this.layout) { this.layout = layout; this.map() }
    for (const l of this.levels) {
      let mask = ''
      for (let c = 0; c < CELLS; c++) {
        const o = l.over[c]
        let v = 0
        if (o) v = o.mode === 'fall' ? ease(0.34, 0.03, o.pos[1] - o.aimPos[1]) : 1
        l.ground.solid[c] = v
        mask += Math.round(v * 60) + (l.ground.firm[c] ? '' : 'x') + ','
      }
      if (l.maskKey !== mask) { l.maskKey = mask; if (l.mesh) this.cover(l) }
    }
  }
  private cover({ mesh: m, ground: g }: Level): void {
    m?.field.bound(Float32Array.from({ length: CELLS }, (_, c) => (g.firm[c] ? 1 - g.solid[c]! : 0)))
  }

  private map(): void {
    for (const [y, l] of this.levels.entries()) { l.under.fill(null); l.top.fill(null); l.over.fill(null); l.sunk.fill(0); l.ground.firm.fill(y ? 0 : 1) }
    const beds = this.levels.map(() => new Map<SoftBody, V3[]>())
    for (const b of this.bodies) {
      // 溶けている層は、残液へ替わるまでの間だけ支えになる
      if (b.mode === 'held' || (b.mode === 'squeeze' && !this.waves.some(w => w.t <= FILM_END && w.melt.pour.gone.some(g => g.body === b)))) continue
      for (const c of b.restCells()) {
        const at = c[2] * WIDE + c[0], l = this.levels[c[1]], u = this.levels[c[1] + 1]
        if (!l || !u || at < 0 || at >= CELLS) continue
        l.over[at] = b
        // 通り過ぎるだけの塊の上面は、着くまでは支えに数えない
        if (b.mode === 'fall' && !this.riding.has((c[1] + 1) * CELLS + at)) continue
        u.under[at] = b; u.ground.firm[at] = 1; u.top[at] = crown(b, c)
        const list = beds[c[1] + 1]!
        list.set(b, [...(list.get(b) ?? []), c])
      }
    }
    for (const [y, l] of this.levels.entries()) {
      const key = y ? [...beds[y]!.values()].map(b => b.join(';')).join('|') : 'floor'
      if (key !== l.bedKey) { l.bedKey = key; l.bed = null; l.beds = y ? [...beds[y]!.values()] : null }
      // 塞がれた所から、空いた所へ出る道。支えのある所を先に選ぶ
      const { exit, firm } = l.ground, d = new Int8Array(CELLS).fill(99), list: number[] = []
      exit.fill(-1)
      for (let c = 0; c < CELLS; c++) if (!l.over[c]) { d[c] = 0; if (firm[c]) list.push(c) }
      for (let c = 0; c < CELLS; c++) if (!l.over[c] && !firm[c]) list.push(c)
      for (let q = 0; q < list.length; q++) for (const n of around(list[q]!)) if (d[n]! === 99) { d[n] = d[list[q]!]! + 1; exit[n] = list[q]!; list.push(n) }
    }
  }

  /** 支えの揺れを写し取り、ずれの大きく違うマスどうしは切り離す */
  private bend(l: Level, u: number, y: number): void {
    const mean = new Float32Array(CELLS), { lift, ground: { firm, link } } = l
    lift.fill(0)
    for (let c = 0; c < CELLS; c++) {
      const b = l.under[c], top = l.top[c]
      if (!b || !top) continue
      if (b.mode === 'squeeze') {
        // 溶けている層の上の液は、液面と一緒に沈んでいく
        const w = this.waves.find(w => w.melt.pour.gone.some(g => g.body === b)), s = w?.melt.sheets.find(s => s.y1 === y)
        const down = w && s ? sunken(w.t - 1 + u, s.tall) : 0
        for (let k = 0; k < SPAN * SPAN; k++) lift[(c * SPAN * SPAN + k) * 3 + 1] = down
        mean[c] = down
        continue
      }
      // 柔体は2刻みぶん進むので、液と同じ時刻を選ぶ
      const v = b.asleep ? 1 : this.half ? u * 2 : u * 2 - 1, cx = colOf(c), cz = rowOf(c)
      for (let k = 0; k < SPAN * SPAN; k++) {
        const p = top[k]! * 3, o = (c * SPAN * SPAN + k) * 3
        for (let a = 0; a < 3; a++) lift[o + a] = b.tick0[p + a]! + (b.x[p + a]! - b.tick0[p + a]!) * v - (a === 0 ? cx + (k % SPAN) / S : a === 1 ? y : cz + ((k / SPAN) | 0) / S)
        mean[c]! += lift[o + 1]! / (SPAN * SPAN)
      }
    }
    for (let a = 0, all = CELLS; a < all; a++) for (let b = 0; b < all; b++) link[a * all + b] = a === b ? 1 : firm[a] && firm[b] ? 1 - ease(0.12, 0.36, Math.abs(mean[a]! - mean[b]!)) : firm[a] || firm[b] ? 1 : 0
  }

  /** 溶けきった層の粒を引き取る。位置も濃さも、液膜の最後の形そのまま */
  private adopt(w: Wave): void {
    const { swarm: s } = this
    this.layout = ''
    this.survey()
    // 消えた層の上に載っていた古い液は、新しい液へなじむ。先に落ちた塊に載っている分はそのまま
    for (let i = 0; i < s.n; i++) {
      const lv = s.lv[i]!, q = w.melt.sheets.find(q => lv > q.y0 && lv <= q.y1)
      if (q && !this.levels[lv]!.ground.firm[cellOf(s.x[i]!, s.z[i]!)]) s.lv[i] = q.y0
    }
    for (const q of w.melt.sheets) this.take(w, q.gather, q.y0)
  }
  private take(w: Wave, g: Gather, y0: number): void {
    const { swarm: s } = this, now = FILM_END + 1, p = now * g.n, b = p - g.n
    // 混み合うときは、間引いて太らせる
    const skip = s.n + g.n > s.most ? 2 : 1, sunk = Array.from({ length: CELLS }, (_, c) => this.sunken(w, y0, c))
    for (let i = 0; i < g.n; i += skip) {
      if (g.cargo[i]! >= 0 || g.a[p + i]! < 0.03) continue
      const x = g.x[p + i]!, z = g.z[p + i]!
      const k = s.add(x, z, y0 - sunk[cellOf(x, z)]!, g.col[i]!, g.size[i]! * (skip > 1 ? 1.2 : 1), g.a[p + i]!, END, w.id)
      if (k < 0) return
      s.px[k] = g.x[b + i]!; s.pz[k] = g.z[b + i]!; s.pa[k] = g.a[b + i]!
      s.vx[k] = (s.x[k]! - s.px[k]!) * RULES.tickHz * 0.6; s.vz[k] = (s.z[k]! - s.pz[k]!) * RULES.tickHz * 0.6
    }
  }

  /** 膜のうちに、足元が何段下がったか。すき間の上の液は、つながっている隣と同じ高さに付いていく */
  private sunken(w: Wave, y0: number, c: number): number {
    const own = w.moved.get(y0 * CELLS + c), b = this.levels[y0]!.under[c]
    if (own !== undefined || y0 === 0 || b) return own ?? 0
    let best = 0, d = 9
    for (let n = 0; n < CELLS; n++) { const v = w.moved.get(y0 * CELLS + n), l = Math.hypot(colOf(n) - colOf(c), rowOf(n) - rowOf(c)); if (v !== undefined && l < d) { d = l; best = v } }
    return best
  }

  /** 粒ごとに消える時刻を決める。まばらな縁から先に痩せ、液だまりの芯が最後の一滴になる */
  private rank(w: Wave): void {
    const { swarm: s } = this, list: { i: number; v: number }[] = []
    for (let i = 0; i < s.n; i++) {
      if (s.wave[i] !== w.id) continue
      const g = this.levels[s.lv[i]!]!.ground, c = cellOf(s.x[i]!, s.z[i]!), hid = g.solid[c]! > 0.5
      list.push({ i, v: s.rho[i]! + 0.9 * jitter(i, w.id) - (hid ? 9 : 0) })
    }
    list.sort((a, b) => b.v - a.v)
    // 芯の数は、液の広がる面の広さに合わせる
    const cores: number[] = [], rest: number[] = [], cored = Math.round((5 * CELLS) / 16)
    for (const { i } of list) (cores.length < cored && cores.every(k => s.lv[k] !== s.lv[i] || Math.hypot(s.x[k]! - s.x[i]!, s.z[k]! - s.z[i]!) > 0.95) ? cores : rest).push(i)
    const at = (sec: number): number => RULES.squeezeTicks + sec * RULES.tickHz
    // 芯のまわりは、芯に近いほど長く残る
    const far = (i: number): number => Math.min(9, ...cores.filter(k => s.lv[k] === s.lv[i]).map(k => Math.hypot(s.x[k]! - s.x[i]!, s.z[k]! - s.z[i]!)))
    const near = rest.map(i => ({ i, d: far(i) + 0.25 * jitter(i, w.id + 7) })).sort((a, b) => a.d - b.d)
    const set = (i: number, sec: number): void => { const die = Math.min(END, at(sec)); s.die[i] = w.ranked > 1 ? Math.max(w.t + 20, die) : die }
    cores.forEach((i, k) => set(i, 6 - 0.15 * k))
    near.forEach(({ i }, k) => { const q = k / Math.max(1, near.length); set(i, q < 0.1 ? mix(5.97, 5.5, q / 0.1) : mix(5.5, 1.9, ((q - 0.1) / 0.9) ** 0.8)) })
  }

  /** 塊が着いたとき、足元の液を外へ押し、低い波を一度だけ起こす */
  private land(): void {
    const { swarm: s } = this
    for (const b of this.bodies) {
      if (b.mode === 'fall') { this.falling.add(b); continue }
      if (!this.falling.delete(b) || b.mode !== 'rest') continue
      const force = Math.min(1, Math.sqrt(Math.max(0, b.fallFrom - b.fallTo)) / 1.1), by = new Map<number, number[]>()
      for (const c of b.restCells()) by.set(c[1], [...(by.get(c[1]) ?? []), c[2] * WIDE + c[0]])
      for (const [lv, cells] of by) {
        if (!this.levels[lv]?.live) continue
        this.rings.push({ lv, cells, age: 0, force })
        for (let i = 0; i < s.n; i++) if (s.lv[i] === lv) {
          const [d, dx, dz] = away(cells, s.x[i]!, s.z[i]!), k = RESIDUE.splash * force * ease(0.75, 0.05, d)
          s.vx[i]! += dx * k; s.vz[i]! += dz * k
        }
      }
    }
    for (const b of this.falling) if (!this.bodies.includes(b)) this.falling.delete(b)
  }

  /** 覆われた液を隠し、支えの端を越えた液を雫にする */
  private settle(): void {
    const { swarm: s } = this
    for (let i = s.n - 1; i >= 0; i--) {
      const lv = s.lv[i]!, l = this.levels[lv]!, g = l.ground, from = cellOf(s.px[i]!, s.pz[i]!)
      let c = cellOf(s.x[i]!, s.z[i]!)
      // 同じ高さの番号でも、いま段差のある隣の面へは渡らない。落ちてくる塊の上へ乗り移らないため
      if (c !== from && g.firm[from] && g.link[from * CELLS + c]! < 0.5) { s.x[i] = s.px[i]!; s.z[i] = s.pz[i]!; s.vx[i]! *= -0.2; s.vz[i]! *= -0.2; c = from }
      s.aim[i] = g.solid[c]! > 0.9 && g.exit[c]! < 0 ? 0 : 1
      s.amp[i]! += (s.aim[i]! - s.amp[i]!) * (s.aim[i] ? 0.12 : 0.3)
      if (lv === 0 || g.firm[c] || g.solid[c]! > 0.05) continue
      const w = this.wave(s.wave[i]!)
      if (!w) continue
      if (!g.firm[cellOf(s.px[i]!, s.pz[i]!)]) { s.lv[i] = this.below(lv, c); continue }
      let d = this.drops.find(d => !d.plan && d.y0 === lv && d.since < 0 && Math.hypot(d.x - s.x[i]!, d.z - s.z[i]!) < 0.42)
      if (!d && this.drops.length < this.maxDrops && s.die[i]! - w.t > 90) {
        const x = Math.min(WIDE - 0.14, Math.max(0.14, s.x[i]!)), z = Math.min(WIDE - 0.14, Math.max(0.14, s.z[i]!))
        this.drops.push((d = { x, z, y0: lv, y: lv, py: lv, vy: 0, r: 0, pr: 0, since: -16, plan: null, cargo: [] }))
      }
      if (d && d.cargo.length < 6) { d.cargo.push({ col: s.col[i]!, size: s.size[i]!, die: s.die[i]!, wave: s.wave[i]! }); s.drop(i); continue }
      // 雫にならない分は、縁に粘りつく
      s.x[i] = s.px[i]!; s.z[i] = s.pz[i]!; s.vx[i]! *= -0.2; s.vz[i]! *= -0.2
      if (!g.firm[cellOf(s.x[i]!, s.z[i]!)]) s.aim[i] = 0
    }
  }

  private fall(): void {
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i]!
      d.py = d.y; d.pr = d.r
      if (d.plan) {
        const { drip, wave: w } = d.plan
        d.since = w.t - drip.start
        d.y = hanging(d.y0, { start: drip.start, y: -9 }, w.t); d.r = drip.r * ease(-5, 1, d.since)
        if (d.since < -5.5) { d.py = d.y; continue }
      } else {
        d.since++
        const out = ease(-16, 0, d.since), size = MELT.drip * Math.min(1.2, 0.62 + 0.12 * d.cargo.length)
        d.r += (size * out - d.r) * 0.3
        d.y = d.y0 - (MELT.droop * 0.7 + 0.05) * out - 0.5 * RULES.gravity * Math.max(0, d.since * TICK) ** 2
      }
      if (d.since < 0) continue
      // 真下の、いまある最初の面で止まる
      const lv = this.below(d.y0, cellOf(d.x, d.z)), l = this.levels[lv]!, face = lv + this.height(l, d.x, d.z)
      if (d.y > face) continue
      this.drops.splice(i, 1)
      const w = d.plan?.wave ?? this.wave(d.cargo[0]?.wave ?? -1)
      if (!w || !d.cargo.length) continue
      d.cargo.forEach((q, k) => {
        const a = k * 2.4 + d.x * 9, r = k ? 0.06 + 0.02 * k : 0, j = this.swarm.add(clampIn(d.x + Math.cos(a) * r), clampIn(d.z + Math.sin(a) * r), lv, q.col, q.size, 0.5, q.die || END, q.wave)
        if (j < 0) return
        this.swarm.vx[j] = Math.cos(a) * (k ? 1.1 : 0); this.swarm.vz[j] = Math.sin(a) * (k ? 1.1 : 0)
      })
      this.rings.push({ lv, cells: [], age: 0, force: 0 })
    }
  }

  /** lv より下で、最初に液を受け止める高さ */
  private below(lv: number, c: number): number {
    do lv--; while (lv > 0 && !(this.levels[lv]!.ground.firm[c] && !this.levels[lv]!.over[c]))
    return Math.max(0, lv)
  }
  private height(l: Level, x: number, z: number): number {
    const c = cellOf(x, z), top = l.top[c], b = l.under[c]
    if (!top || !b) return 0
    const k = Math.round((z - rowOf(c)) * S) * SPAN + Math.round((x - colOf(c)) * S)
    return b.x[top[Math.min(SPAN * SPAN - 1, Math.max(0, k))]! * 3 + 1]! - this.levels.indexOf(l)
  }

  /** 描く時刻の形にする。alpha は物理の刻みの間の割合。描くべき高さだけを返す */
  shape(alpha: number): number[] {
    const u = this.half ? alpha * 0.5 : 0.5 + alpha * 0.5, out: number[] = []
    for (const [y, l] of this.levels.entries()) {
      if (!l.live) { if (l.mesh) l.mesh.count = 0; continue }
      const m = (l.mesh ??= new PoolMesh(this.res)), bed = (l.bed ??= new Bed(this.res, l.beds))
      if (m.bed !== bed) { m.bed = bed; this.cover(l) }
      this.bend(l, u, y)
      this.surface(l, y, u)
      if (l.mesh.count) out.push(y)
    }
    return out
  }

  private surface(l: Level, y: number, u: number): void {
    const { swarm: s } = this, m = l.mesh!, { n, field, thick, crest, tint, thin, res } = m, cut = 1 - RESIDUE.thin.rim / RESIDUE.rim, { base, fill } = m.bed!, { phi, X } = field, { link } = l.ground
    field.clear(); tint.fill(0); thin.fill(0)
    for (let i = 0; i < s.n; i++) {
      if (s.lv[i] !== y) continue
      const w = this.wave(s.wave[i]!)
      if (!w) continue
      const x = mix(s.px[i]!, s.x[i]!, u), z = mix(s.pz[i]!, s.z[i]!, u), a = mix(s.pa[i]!, s.amp[i]! * wane(s.die[i]!, w.t), u)
      if (a <= 0.004) continue
      const from = cellOf(x, z) * CELLS
      field.splat(x, z, s.size[i]!, a, link, from)
      stain(m, x, z, a, s.col[i]!, link, from, s.thin[i]!)
    }
    field.settle()
    const rings = this.rings.filter(r => r.lv === y && r.cells.length)
    // 縁までの距離は、波が広がる間も変わらない
    for (const r of rings) if (r.far?.n !== n) {
      const d = new Float64Array(n * n)
      for (let o = 0; o < d.length; o++) d[o] = away(r.cells, X[o % n]!, X[(o / n) | 0]!)[0]
      r.far = { n, d }
    }
    for (let iz = 0, o = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++, o++) {
      let T = fill[o]!
      for (const r of rings) {
        const t = (r.age - 1 + u) * TICK, d = r.far!.d[o]! - RESIDUE.rippleSpeed * t, e = -((d / 0.13) ** 2) - t * 3.4
        if (e > -60) T += RESIDUE.ripple * r.force * Math.exp(e)   // これより小さい分は、足しても値が変わらない
      }
      const w = tint[o * 7 + 6]!
      thick[o] = T + depthOf(phi[o]!) * (w > 1e-9 ? 1 - cut * (thin[o]! / w) : 1); crest[o] = base[o]! + T
    }
    this.weave(l, y, res)
  }

  /** 縁の線の少し外で三角形を切り、上面と底を閉じる */
  private weave(l: Level, y: number, res: number): void {
    const m = l.mesh!, { n, thick, crest, node, edge, pos, nor, lay, index } = m, { base } = m.bed!, { phi } = m.field
    node.fill(-1); edge.fill(-1)
    m.verts = m.count = 0
    const cap = pos.length / 3 - 2, L = [0, 0, 0], LINE = SHORE - SKIRT
    /** 箱の壁に接する点か */
    const rim = (a: number): boolean => a < n || a >= n * (n - 1) || a % n === 0 || a % n === n - 1
    /** a と b の間を割合 k で補った点を、上面と底の組で足す。縁の点には、その間をふさぐ壁の裾も足す */
    const put = (a: number, b: number, k: number): number => {
      if (m.verts >= cap) return -1
      const wall = a !== b || rim(a), i = m.verts, g = (q: Float32Array, w = 1, e = 0): number => mix(q[a * w + e]!, q[b * w + e]!, k)
      m.verts += wall ? 3 : 2
      const x = mix(a % n, b % n, k) / res, z = mix((a / n) | 0, (b / n) | 0, k) / res, low = g(base) + FLOAT, T = Math.max(0.002, g(thick))
      this.lifted(l, x, z, L)
      const p = i * 3, q = p + 3
      pos[p] = pos[q] = x + L[0]!; pos[p + 2] = pos[q + 2] = z + L[2]!
      pos[p + 1] = y + L[1]! + low + T; pos[q + 1] = y + L[1]! + low - 0.01
      // 上面の傾き。縁の丸みは画素ごとに足す
      const sx = slope(crest, a, b, k, n, res, 1), sz = slope(crest, a, b, k, n, res, n), t = 1 / Math.hypot(sx, 1, sz)
      nor[p] = -sx * t; nor[p + 1] = t; nor[p + 2] = -sz * t
      const bx = slope(base, a, b, k, n, res, 1), bz = slope(base, a, b, k, n, res, n), v = 1 / Math.hypot(bx, 1, bz)
      nor[q] = bx * v; nor[q + 1] = -v; nor[q + 2] = bz * v
      const w = i * 4
      lay[w] = T; lay[w + 1] = T; lay[w + 4] = -1; lay[w + 5] = 0
      lay[w + 2] = lay[w + 6] = x; lay[w + 3] = lay[w + 7] = z
      if (wall) {
        for (let c = 0; c < 3; c++) { pos[p + 6 + c] = pos[q + c]!; nor[p + 6 + c] = nor[p + c]! }
        lay[w + 8] = T; lay[w + 9] = 0; lay[w + 10] = x; lay[w + 11] = z
      }
      return i
    }
    const at = (a: number): number => (node[a]! >= 0 ? node[a]! : (node[a] = put(a, a, 0)))
    const cross = (a: number, b: number): number => {
      const lo = Math.min(a, b), hi = Math.max(a, b), d = hi - lo, key = lo * 3 + (d === 1 ? 0 : d === n ? 1 : 2)
      if (edge[key]! >= 0) return edge[key]!
      const p = phi[lo]!, q = phi[hi]!
      return (edge[key] = put(lo, hi, Math.min(1, Math.max(0, (LINE - p) / (q - p || 1)))))
    }
    const tri = (a: number, b: number, c: number): void => {
      if (a < 0 || b < 0 || c < 0 || a === b || b === c || a === c) return
      // 底は裏返しに張る
      index[m.count++] = a; index[m.count++] = b; index[m.count++] = c
      index[m.count++] = a + 1; index[m.count++] = c + 1; index[m.count++] = b + 1
    }
    /** 縁の線に沿った壁 */
    const skirt = (a: number, b: number): void => {
      if (a < 0 || b < 0 || a === b) return
      index[m.count++] = a; index[m.count++] = a + 2; index[m.count++] = b
      index[m.count++] = b; index[m.count++] = a + 2; index[m.count++] = b + 2
    }
    const V = [0, 0, 0]
    for (let iz = 0; iz < n - 1; iz++) for (let ix = 0; ix < n - 1; ix++) {
      const p = iz * n + ix
      if (Math.max(phi[p]!, phi[p + 1]!, phi[p + n]!, phi[p + n + 1]!) <= LINE) continue
      // 右下がりの対角線で割る。上から見て左回り
      for (let h = 0; h < 2; h++) {
        V[0] = p; V[1] = h ? p + n + 1 : p + n; V[2] = h ? p + 1 : p + n + 1
        const inside = (phi[V[0]]! > LINE ? 1 : 0) + (phi[V[1]]! > LINE ? 1 : 0) + (phi[V[2]]! > LINE ? 1 : 0)
        if (!inside) continue
        // 縁が箱の壁まで届いた所は、線が閉じないので、壁に沿って側面を張る
        for (let k = 0; k < 3; k++) {
          const a = V[k]!, b = V[(k + 1) % 3]!
          if (!rim(a) || !rim(b) || !((a < n && b < n) || (a >= n * (n - 1) && b >= n * (n - 1)) || (a % n === b % n))) continue
          const i = phi[a]! > LINE, j = phi[b]! > LINE
          if (i || j) skirt(i ? at(a) : cross(a, b), j ? at(b) : cross(a, b))
        }
        if (inside === 3) { tri(at(V[0]), at(V[1]), at(V[2])); continue }
        // 1つだけ違う頂点を先頭へ回す
        let k = 0
        while ((phi[V[k]!]! > LINE) !== (inside === 1)) k++
        const a = V[k]!, b = V[(k + 1) % 3]!, c = V[(k + 2) % 3]!
        if (inside === 1) { const e = cross(a, b), g = cross(a, c); tri(at(a), e, g); skirt(e, g) }
        else { const e = cross(a, b), g = cross(a, c); tri(e, at(b), at(c)); tri(e, at(c), g); skirt(g, e) }
      }
    }
  }

  /** 支えの上面のずれを、マスの中でなめらかに読む */
  private lifted(l: Level, x: number, z: number, out: number[]): void {
    out[0] = out[1] = out[2] = 0
    let sum = 0
    // マスの境目では両側をならす
    const W = WIDE, e = 1e-4, x0 = Math.max(0, Math.floor(x - e)), x1 = Math.min(W - 1, Math.floor(x + e)), z0 = Math.max(0, Math.floor(z - e)), z1 = Math.min(W - 1, Math.floor(z + e))
    for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) {
      const c = cz * W + cx
      if (!l.ground.firm[c]) continue
      const u = Math.min(S - 1e-4, Math.max(0, (x - cx) * S)), v = Math.min(S - 1e-4, Math.max(0, (z - cz) * S)), i = Math.floor(u), j = Math.floor(v), p = (c * SPAN * SPAN + j * SPAN + i) * 3
      for (let a = 0; a < 3; a++) out[a]! += mix(mix(l.lift[p + a]!, l.lift[p + 3 + a]!, u - i), mix(l.lift[p + SPAN * 3 + a]!, l.lift[p + SPAN * 3 + 3 + a]!, u - i), v - j)
      sum++
    }
    if (sum > 1) for (let a = 0; a < 3; a++) out[a]! /= sum
    if (!sum) {
      // 端からはみ出した縁は、隣の支えに付いて動く
      const c = near(l.ground.firm, x, z)
      if (c >= 0) { const p = (c * SPAN * SPAN + 5) * 3; for (let a = 0; a < 3; a++) out[a] = l.lift[p + a]! }
    }
  }

  /** 溶けている間の色を、粒から作っておく。液膜はこの色へ寄りながら残液に替わる */
  dye(g: Gather, y: number, t: number): PoolMesh {
    const l = this.levels[y]!, m = (l.mesh ??= new PoolMesh(this.res))
    const { tint, n, field: { X } } = m, grains = this.grains
    tint.fill(0); grains.length = 0
    g.each(t, (x, z, _r, a, i) => { stain(m, x, z, a, g.col[i]!, null, 0, 0); if (a > 0.05) grains.push(x, z, g.col[i]!) })
    // 粒の届かない角や壁ぎわは、いちばん近い粒の色を延ばす
    if (grains.length) for (let k = 0, o = 0; k < n * n; k++, o += 7) {
      if (tint[o + 6]! > FAINT) continue
      const x = X[k % n]!, z = X[(k / n) | 0]!
      let best = 99, c = 0
      for (let q = 0; q < grains.length; q += 3) { const d = (grains[q]! - x) ** 2 + (grains[q + 1]! - z) ** 2; if (d < best) { best = d; c = grains[q + 2]! } }
      const j = JELLIES[c % JELLIES.length]!
      for (let e = 0; e < 3; e++) { tint[o + e] = j.absorb[e]!; tint[o + 3 + e] = j.scatter[e]! }
      tint[o + 6] = 1
    }
    return m
  }

  /** 雫の形。描くものがなければ null */
  bead(i: number, alpha: number, m: { pos: Float32Array; nor: Float32Array }): Drop | null {
    const d = this.drops[i]
    if (!d || d.r < 0.004) return null
    const u = this.half ? alpha * 0.5 : 0.5 + alpha * 0.5
    teardrop(m, d.x, d.z, mix(d.py, d.y, u), mix(d.pr, d.r, u), d.since - 1 + u)
    return d
  }

  /** 光の計算に使う、液の量と場所 */
  each(alpha: number, f: (x: number, y: number, z: number, volume: number, color: number) => void): void {
    const { swarm: s } = this, u = this.half ? alpha * 0.5 : 0.5 + alpha * 0.5
    for (let i = 0; i < s.n; i++) {
      const l = this.levels[s.lv[i]!]!, x = mix(s.px[i]!, s.x[i]!, u), z = mix(s.pz[i]!, s.z[i]!, u), c = cellOf(x, z)
      if (l.ground.solid[c]! > 0.8 || !l.ground.firm[c]) continue
      f(x, s.lv[i]! + l.lift[(c * SPAN * SPAN + 5) * 3 + 1]! + 0.05, z, 0.011 * mix(s.pa[i]!, s.amp[i]!, u) ** 2, s.col[i]!)
    }
  }
}

/** 粒の薄れ方。最後に残る滴だけは、短く消える */
const wane = (die: number, t: number): number => 1 - ease(die - mix(RESIDUE.fade, RESIDUE.last, ease(END - 60, END - 20, die)), die, t)
/** 色の重みがこれより小さい点には、粒が届いていない */
const FAINT = 1e-5
const clampIn = (v: number): number => Math.min(WIDE - RESIDUE.wall, Math.max(RESIDUE.wall, v))
const around = (c: number): number[] => [...(colOf(c) > 0 ? [c - 1] : []), ...(colOf(c) < WIDE - 1 ? [c + 1] : []), ...(c >= WIDE ? [c - WIDE] : []), ...(c < CELLS - WIDE ? [c + WIDE] : [])]
/** マスの集まりまでの距離と、離れる向き */
function away(cells: readonly number[], x: number, z: number): [number, number, number] {
  let d = 9, dx = 0, dz = 0
  const W = WIDE
  for (const c of cells) {
    const cx = c % W, cz = (c / W) | 0, a = x < cx ? x - cx : x > cx + 1 ? x - cx - 1 : 0, b = z < cz ? z - cz : z > cz + 1 ? z - cz - 1 : 0, l = a && b ? Math.hypot(a, b) : Math.abs(a + b)
    if (l < d) { d = l; dx = l ? a / l : 0; dz = l ? b / l : 0 }
  }
  return [d, dx, dz]
}
function near(firm: ArrayLike<number>, x: number, z: number): number {
  let best = -1, d = 0.3
  for (let c = 0; c < CELLS; c++) if (firm[c]) { const l = away([c], x, z)[0]; if (l < d) { d = l; best = c } }
  return best
}
function slope(q: Float32Array, a: number, b: number, k: number, n: number, res: number, step: number): number {
  const one = (o: number): number => {
    const i = step === 1 ? o % n : (o / n) | 0, l = i > 0 ? o - step : o, r = i < n - 1 ? o + step : o
    return ((q[r]! - q[l]!) * res * step) / (r - l || 1)
  }
  return a === b ? one(a) : mix(one(a), one(b), k)
}
/** 色は、いちばん近い粒のものがほとんどを占める。境目だけが少し混ざる */
function stain({ n, field: { X }, tint, thin, res }: PoolMesh, x: number, z: number, a: number, color: number, link: ArrayLike<number> | null, from: number, loose: number): void {
  const R = 0.64, i2 = 1 / (R * R), W = WIDE, last = W - 1, { absorb: [ar, ag, ab], scatter: [sr, sg, sb] } = JELLIES[color % JELLIES.length]!
  const x0 = Math.max(0, Math.ceil((x - R) * res)), x1 = Math.min(n - 1, Math.floor((x + R) * res)), z0 = Math.max(0, Math.ceil((z - R) * res)), z1 = Math.min(n - 1, Math.floor((z + R) * res))
  for (let iz = z0; iz <= z1; iz++) {
    const dz = X[iz]! - z, dz2 = dz * dz, row = from + Math.min(last, X[iz]! | 0) * W
    for (let ix = x0, p = iz * n + x0, o = p * 7; ix <= x1; ix++, p++, o += 7) {
      const dx = X[ix]! - x, t = 1 - (dx * dx + dz2) * i2
      if (t <= 0) continue
      const t2 = t * t, t4 = t2 * t2, w = t4 * t4 * a * ((link ? link[row + Math.min(last, X[ix]! | 0)]! : 1) + 1e-3)
      tint[o]! += w * ar; tint[o + 1]! += w * ag; tint[o + 2]! += w * ab
      tint[o + 3]! += w * sr; tint[o + 4]! += w * sg; tint[o + 5]! += w * sb; tint[o + 6]! += w
      thin[p]! += w * loose
    }
  }
}
/** 支えのマス c の上面に並ぶ 4×4 の粒子 */
function crown(b: SoftBody, c: V3): Int32Array {
  const R = b.R, out = new Int32Array(SPAN * SPAN)
  for (let k = 0; k < out.length; k++) {
    const d = [c[0] + (k % SPAN) / S - b.aimPos[0], c[1] + 1 - b.aimPos[1], c[2] + ((k / SPAN) | 0) / S - b.aimPos[2]] as const
    const [i, j, q] = [0, 1, 2].map(e => Math.round((R[e]! * d[0] + R[3 + e]! * d[1] + R[6 + e]! * d[2] + b.pivot[e]!) * S)) as [number, number, number]
    out[k] = Math.max(0, b.nodeAt(i, j, q))
  }
  return out
}
