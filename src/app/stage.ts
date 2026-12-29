import type { Game, GameEvent, Piece, Plate } from '../game/game'
import { SHAPES } from '../game/shapes'
import type { Blob } from '../game/board'
import { CELLS, cellKey, setWide, SIZE, WIDE, type BlobId, type V3, type Wide } from '../game/types'
import { SoftBody, matToQuat } from '../physics/body'
import { blended, Bonds, centre } from '../physics/bonds'
import type { Spot } from '../audio/idle'
import { World, type Contact } from '../physics/world'
import type { Pour } from '../render/melt'
import type { GuideCell, GuideMark, Job, JellyRenderer } from '../render/renderer'
import { BATTLE, IDLE, MELT, PHYS, RULES } from '../tuning'

const GHOST = 1_000_000   // 溶けていく断片の番号。盤面のIDとは重ならない

/** 盤面の出来事を柔体と表示へ伝える。ルールの結果には一切影響しない。 */
export class Stage {
  readonly world = new World()
  /** 触れ続けている面の経過。描画と音が同じものを読む */
  readonly bonds = new Bonds()
  /** いま溶けている層。1回の消去につき一つで、放す時刻はルールが、糸まで片付く時刻は刻みの数が決める */
  private melt: Pour | null = null
  private nextGhost = GHOST
  private held: BlobId | null = null

  constructor(private view: JellyRenderer) {
    view.bonds = this.bonds
    this.rehearse()
  }
  /** よく出る形を開始画面のうちに一つずつ用意し、出現時の引っかかりを避ける */
  private rehearse(): void {
    const { view, shapes } = this
    shapes.length = 0
    for (const s of Object.values(SHAPES)) shapes.push(() => view.prepare(s))
    shapes.push(() => { shapes.push(...(view.rehearse() ?? [])) })
  }

  /** 盤面を片付け、箱の広さを替える。前の広さで作りかけた物は残さない */
  widen(n: Wide): void {
    this.reset()
    if (n === WIDE) return
    setWide(n)
    this.view.reshape()
    this.rehearse()
  }

  reset(): void { this.warm = []; this.world.clear(); this.bonds.clear(); this.view.clear(); this.melt = null; this.held = null }

  /** 溶ける演出を片付ける。支えの体も、残っていれば外す。残液は描画の側に残り、波ごとの寿命で消える */
  private dry(): void {
    if (!this.melt) return
    this.unprop(this.melt)
    this.melt = null
    this.view.dry()
  }
  private unprop(m: Pour): void { for (const g of m.gone) this.world.remove(g.body.id) }

  place(id: BlobId, cells: readonly V3[], color: number, y = 0): SoftBody {
    const b = new SoftBody(id, cells, color)
    b.setPose([b.pivot[0], b.pivot[1] + y, b.pivot[2]], [0, 0, 0, 1])
    b.t = PHYS.settleTo
    this.world.add(b)
    this.view.add(b)
    return b
  }

  private hold(p: Piece): void {
    const b = new SoftBody(p.id, SHAPES[p.shape], p.color)
    b.setPose(p.at.p, [...p.at.q])
    b.enter('held')
    this.world.add(b)
    this.view.add(b)
    this.view.setFade(p.id, 0.02, true)
    this.view.setFade(p.id, 1)
    this.held = p.id
  }

  /** 対戦の板を落とし始める。構えずに、箱の上から何枚か続けて落ちてくる */
  private rain(plates: readonly Plate[]): void {
    for (const p of plates) {
      const b = new SoftBody(p.id, p.cells, BATTLE.color), [x, y, z] = b.pivot
      b.setPose([x + p.at[0], y + p.from, z + p.at[2]], [0, 0, 0, 1])
      this.world.add(b)
      this.view.add(b)
      this.view.setFade(p.id, 0.02, true)
      this.view.setFade(p.id, 1)
      b.drop(y + p.at[1])
    }
  }
  /** 出てくると分かっている形を、先に用意しておく */
  expect(cells: readonly V3[]): void { this.shapes.push(() => this.view.prepare(cells)) }

  /** 構え中のピースの姿勢を、ルールの刻み(60 Hz)ごとに渡す */
  follow(p: Piece | null): void {
    if (!p || this.held !== p.id) return
    const b = this.world.bodies.get(p.id)
    if (!b || b.mode !== 'held') return
    b.carry(p.at.p, p.at.q)
  }

  private warm: Job[] = []
  /** 起動時に用意する形。場面を切り替えても捨てない */
  private readonly shapes: Job[] = []

  /**
   * 次に溶ける形は、離した時点で決まる。落ちて溶け始めるまでの間に少しずつ用意する。
   * coming は落ちている塊。向きがまだ直りきらないので、その塊の形だけは着地してから作る
   */
  private foresee(game: Game, coming?: Blob): void {
    const wave = game.board.peek(coming)
    // 前に頼んだ分の残りは、同じものを頼み直すので要らない
    this.warm = []
    if (!wave) return
    const jobs = [...wave.removed.map(r => ({ parent: r.parent, cells: r.cells })), ...wave.fragments.filter(f => f.parent !== f.id).map(f => ({ parent: f.parent, cells: f.from }))]
    for (const j of jobs) if (j.parent !== coming?.id) this.warm.push(() => {
      const p = this.world.bodies.get(j.parent)
      if (p && p.cells.length !== j.cells.length) this.view.prepare(localCells(p, j.cells), p.cells)
    })
    // 溶ける形のうち、揺れによらない部分も先に作る
    const gone = wave.removed.map(r => ({ r, p: this.world.bodies.get(r.parent) }))
    if (gone.some(g => !g.p)) return
    const plan = { gone: gone.map(({ r, p }) => ({ cells: r.cells, color: p!.color })), left: wave.fragments.map(f => ({ cells: f.from })) }
    this.warm.push(...(this.view.foresee(plan, gone.map(({ r, p }) => r.parent === coming?.id ? null : { body: { R: p!.R, pos: p!.aimPos, pivot: p!.pivot }, cells: localCells(p!, r.cells), parent: r.cells.length === p!.cells.length ? undefined : p!.cells })) ?? []))
  }
  /** 構えているピースが、いまの狙いに落ちたときの下ごしらえ。ほかの下ごしらえの途中なら何もしない */
  aim(game: Game, coming: Blob): void { if (!this.warm.length) this.foresee(game, coming) }
  /** 描画フレームごとに1回呼ぶ。軽い仕事が続くときは、4×4で3 ms を超えるまでまとめて進める。仕事の量は箱の広さに比例するので、同じコマ数で終わるよう時間も合わせる。コマの間隔(秒)が長い端末では、その3割まで使う */
  prewarm(frameSec = 0): void {
    const from = performance.now(), most = this.warm.length ? Math.max((3 * CELLS) / 16, frameSec > 1 / 40 ? frameSec * 300 : 0) : 3
    do {
      const list = this.warm.length ? this.warm : this.shapes, job = list.shift()
      if (!job) return
      if (job()) list.unshift(job)
    } while (performance.now() - from < most)
  }

  handle(e: GameEvent, game?: Game): void {
    const { world, view } = this
    switch (e.type) {
      case 'land': case 'junked': if (game) this.foresee(game); return
      case 'junk': this.rain(e.plates); return
      case 'spawn': this.hold(e.piece); return
      case 'release': {
        const b = world.bodies.get(e.piece.id)!
        b.aimPos = [e.piece.x + 0.5, e.pivotY + 0.5, e.piece.z + 0.5]
        b.aimQ = matToQuat(e.piece.mat)
        view.setFade(e.piece.id, 1, true)
        b.drop(e.pivotY + 0.5)
        this.held = null
        if (game) this.foresee(game, { id: e.piece.id, color: e.piece.color, cells: [...e.plan.cells] })
        return
      }
      case 'clear': {
        const cut = new Map<BlobId, SoftBody>()
        const parentOf = (id: BlobId): SoftBody => {
          let p = cut.get(id)
          if (!p) { p = world.bodies.get(id)!; cut.set(id, p) }
          return p
        }
        this.dry()
        // 溶ける断片は、放すまで上を支える仮の体として残す。形は接触したときのまま縮めない
        const gone = e.wave.removed.map(r => {
          const p = parentOf(r.parent), body = SoftBody.cutFrom(p, this.nextGhost++, localCells(p, r.cells))
          body.enter('squeeze'); body.t = 0.3
          return { body, parent: p.cells, cells: r.cells }
        })
        const made: [SoftBody, readonly V3[]][] = [], left: { body: SoftBody; cells: readonly V3[] }[] = []
        for (const f of e.wave.fragments) {
          let b = world.bodies.get(f.id)
          if (f.parent !== f.id || !b) {
            const p = parentOf(f.parent)
            b = SoftBody.cutFrom(p, f.id, localCells(p, f.from))
            b.t = 0.3
            made.push([b, p.cells])
          }
          left.push({ body: b, cells: f.from })
        }
        this.bonds.cut(gone, left)
        for (const id of cut.keys()) { world.remove(id); view.drop(id) }
        for (const g of gone) world.add(g.body)
        for (const [b, parent] of made) { world.add(b); view.add(b, b.cells.length === parent.length ? undefined : parent) }
        this.melt = { gone, left, steps: 0 }
        view.pour(this.melt)
        // 溶けている間は支えの形が変わらない。広い箱では、切られていない塊を眠らせたままにして計算を減らす。落とすときには全部を起こす
        if (WIDE < 6) world.wakeAll()
        return
      }
      case 'refall':
        // 支えを外すのと落とし始めるのは同じ刻み
        if (this.melt) this.unprop(this.melt)
        view.loosen(e.wave.fragments)
        world.wakeAll()
        for (const f of e.wave.fragments) {
          const b = world.bodies.get(f.id)
          if (b && f.drop > 0) { b.drop(b.aimPos[1] - f.drop); b.again = true }
          else if (b) b.t = Math.min(b.t, 0.3)
        }
        // 連鎖するなら、落ちている間に次の下ごしらえを始める
        if (game) this.foresee(game)
        return
      default:
    }
  }

  /** 箱に置かれている塊と、触れ続けている面。置いたばかりのものと、融け合いの途中の面を少し選ばれやすくする */
  spots(game: Game): Spot[] {
    const out: Spot[] = [], { blobs } = game.board, rests = [...blobs.keys()].filter(id => this.world.bodies.get(id)?.mode === 'rest'), newest = Math.max(...rests)
    for (const id of rests) out.push({ key: `${id}`, pair: [id], point: [...this.world.bodies.get(id)!.pos] as [number, number, number], weight: 1 + (id === newest ? IDLE.fresh : 0), face: false })
    // 面は一組につき一つにまとめ、広く触れているだけで選ばれやすくならないようにする
    const pairs = new Map<string, Spot>()
    for (const b of this.bonds.all) if (b.state === 'on' && blobs.has(b.a.id) && blobs.has(b.b.id)) {
      const key = `${Math.min(b.a.id, b.b.id)}-${Math.max(b.a.id, b.b.id)}`, k = blended(b.age), weight = 1 + 4 * k * (1 - k) * IDLE.fusing + (b.a.id === newest || b.b.id === newest ? IDLE.fresh : 0), old = pairs.get(key)
      if (!old || weight > old.weight) pairs.set(key, { key, pair: [b.a.id, b.b.id], point: centre(b), weight, face: true })
    }
    return [...out, ...pairs.values()]
  }

  /** 柔体を120 Hzの1刻みだけ進め、起きた接触を返す */
  step(): Contact[] {
    this.world.step()
    this.bonds.step(this.world.bodies.values(), this.world.time)
    if (this.melt && ++this.melt.steps >= (MELT.end * PHYS.hz) / RULES.tickHz) this.dry()
    this.view.ooze(this.world.bodies.values())
    const c = this.world.drain()
    this.view.feel(c)
    return c
  }
}

/** 盤面のセルを、元の塊の並び順を保ったローカル座標にする(同じ形の下ごしらえを使い回すため) */
function localCells(p: SoftBody, cells: readonly V3[]): V3[] {
  const want = new Set(cells.map(c => cellKey(p.toLocalCell(c))))
  return p.cells.filter(c => want.has(cellKey(c)))
}

/** 着地面の輪郭。足元が自分自身でないセルだけを描き、隣り合う辺は消す。 */
export function guideCells(cells: readonly V3[]): GuideCell[] {
  const has = new Set(cells.map(cellKey))
  return cells.filter(c => !has.has(cellKey([c[0], c[1] - 1, c[2]]))).map(c => {
    const open = (dx: number, dz: number) => (has.has(cellKey([c[0] + dx, c[1], c[2] + dz])) && !has.has(cellKey([c[0] + dx, c[1] - 1, c[2] + dz])) ? 0 : 1)
    return { pos: c, edges: [open(-1, 0), open(1, 0), open(0, -1), open(0, 1)] }
  })
}

/**
 * 指で隠れる着地点を、指の外にも写す。斜めからは奥の2枚の壁に影絵を、真上からは枠の外の四辺に印を置く。
 * azimuth は視点のある方位
 */
export function guideMarks(cells: readonly V3[], azimuth: number, top: boolean): GuideMark[] {
  const out: GuideMark[] = [], uniq = (f: (c: V3) => readonly number[]) => [...new Map(cells.map(c => [f(c).join(), f(c)])).values()]
  if (top) {
    for (const [x] of uniq(c => [c[0]])) for (const z of [-0.24, WIDE + 0.12]) out.push({ kind: 4, pos: [x! + 0.06, 0.02, z], edges: [0, 0, 0, 0], size: [0.88, 0.12] })
    for (const [z] of uniq(c => [c[2]])) for (const x of [-0.24, WIDE + 0.12]) out.push({ kind: 4, pos: [x, 0.02, z! + 0.06], edges: [0, 0, 0, 0], size: [0.12, 0.88] })
    return out
  }
  const wall = (i: 0 | 2, at: number): void => {
    const q = uniq(c => [c[i], c[1]]), has = new Set(q.map(v => v.join())), open = (u: number, y: number) => (has.has([u, y].join()) ? 0 : 1)
    for (const [u, y] of q as [number, number][]) out.push({ kind: i ? 3 : 2, pos: i ? [at, y, u] : [u, y, at], edges: [open(u - 1, y), open(u + 1, y), open(u, y - 1), open(u, y + 1)], size: [1, 1] })
  }
  wall(0, Math.cos(azimuth) > 0 ? 0.03 : WIDE - 0.03)
  wall(2, Math.sin(azimuth) > 0 ? 0.03 : WIDE - 0.03)
  return out
}

/** 視点と着地点の間にある塊 */
export function occluders(game: Game, cells: readonly V3[], azimuth: number, elevation: number): Set<BlobId> {
  const d = [Math.sin(azimuth) * Math.cos(elevation), Math.sin(elevation), Math.cos(azimuth) * Math.cos(elevation)] as const
  const grid = game.board.grid(), out = new Set<BlobId>()
  // 箱を出るまで進める。広い箱では、対角の端までが長い
  for (const c of cells) for (let s = 0.4; ; s += 0.2) {
    const at = [Math.floor(c[0] + 0.5 + d[0] * s), Math.floor(c[1] + 0.5 + d[1] * s), Math.floor(c[2] + 0.5 + d[2] * s)] as const
    if (at.some((v, i) => v < 0 || v >= SIZE[i]!)) break
    const id = grid.get(cellKey(at))
    if (id !== undefined) out.add(id)
  }
  return out
}
