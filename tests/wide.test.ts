import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { guideMarks, occluders, Stage } from '../src/app/stage'
import { placements } from '../src/game/board'
import { Game } from '../src/game/game'
import { SHAPES, type ShapeName } from '../src/game/shapes'
import { CELLS, colOf, rowOf, setWide, SIZE, WIDE, type V3, type Wide } from '../src/game/types'
import { Dents, limit, sinkAt } from '../src/render/dents'
import { cellOf, Swarm } from '../src/render/liquid'
import { FILM_END } from '../src/render/melt'
import type { JellyRenderer } from '../src/render/renderer'
import { CAMERA, MELT, QUALITY, RESIDUE, RULES } from '../src/tuning'
import { board, play, type Case, type Play } from './scene'

/** 5×5 の固定例。どれも、奥の壁(x=5, z=5)に接する塊と、壁ぎわの段差を含む */
const LAST: Case = {
  id: '五・最後の一列', shape: 'bar', local: [[0, 0, 0], [0, 1, 0]], originXZ: [4, 4],
  layers: [['#####', '#####', '#####', '#####', '####.'], ['##...', '#....', '.....', '...##', '.....']],
  expected: { landingY: 0, clearWaves: [[0]], remaining: [] },
}
/** 二段目がそろう。足元には、角と縁に空きがある */
const HOLLOW = { id: '五・下が空いた', layers: [['.####', '#####', '##.##', '#####', '####.'], ['#####', '#####', '#####', '#####', '#####'], ['....#', '.....', '.##..', '.....', '#....']] }
/** 離れた二つの段が同時にそろう */
const PAIR = { id: '五・二段', layers: [['#####', '#####', '#####', '#####', '#####'], ['#.#.#', '.....', '#...#', '.....', '#.#.#'], ['#####', '#####', '#####', '#####', '#####']] }
/** 二段が同時に消え、上の一つが床の角へ落ちて、もう一段そろう */
const CHAIN: Case = {
  id: '五・れんさ', shape: 'bar', local: [[0, 0, 0], [0, 1, 0]], originXZ: [4, 4],
  layers: [['.####', '#####', '#####', '#####', '#####'], ['#####', '#####', '#####', '#####', '####.'], ['#####', '#####', '#####', '#####', '####.'], ['#....', '.....', '.....', '.....', '.....']],
  expected: { landingY: 1, clearWaves: [[1, 2], [0]], remaining: [] },
}

/** n×n で、奥の角の一列に棒を立てて一段をそろえる。上の段にも、壁に接する塊が残る */
const lastOf = (n: Wide): Case => {
  const row = (f: (x: number) => boolean): string => Array.from({ length: n }, (_, x) => (f(x) ? '#' : '.')).join('')
  return { id: `${n}×${n}・最後の一列`, shape: 'bar', local: [[0, 0, 0], [0, 1, 0]], originXZ: [n - 1, n - 1], layers: [Array.from({ length: n }, (_, z) => row(x => x < n - 1 || z < n - 1)), Array.from({ length: n }, (_, z) => row(x => (z === 0 ? x < 2 : z === n - 2 && x >= n - 2)))],
    expected: { landingY: 0, clearWaves: [[0]], remaining: [] } }
}

beforeEach(() => setWide(5))
afterEach(() => setWide(4))

describe('5×5 の規則', () => {
  const full = (n: number): Game => {
    const g = new Game(1)
    for (let c = 0; c < n; c++) g.board.add([[colOf(c), 0, rowOf(c)]])
    return g
  }
  it('24マスでは消えず、25マスで一段が消える', () => {
    expect([...SIZE, WIDE, CELLS]).toEqual([5, 6, 5, 5, 25])
    expect(full(16).board.fullLayers()).toEqual([]); expect(full(24).board.fullLayers()).toEqual([])
    const g = full(25); g.board.add([[4, 1, 4], [4, 2, 4]])
    expect(g.board.clear()).toMatchObject({ layers: [0], fragments: [{ drop: 1, to: [[4, 0, 4], [4, 1, 4]] }] })
    expect(() => g.board.add([[5, 0, 0]])).toThrow('盤外')
  })
  it('どの形も、四隅を含むすべてのマスを覆える。広さを戻すと四列目で止まる', () => {
    /** その形で届くマスを、縦横の組で集める。軸ごとの端だけを見ると、角の抜けに気づけない */
    const reach = (s: ShapeName): number => new Set(placements(new Game(1).board.heights(), SHAPES[s]).flatMap(p => p.cells.map(c => `${c[0] + p.at.u},${c[2] + p.at.v}`))).size
    const all = (n: number): Record<string, number> => Object.fromEntries((Object.keys(SHAPES) as ShapeName[]).map(s => [s, n]))
    const got = (): Record<string, number> => Object.fromEntries((Object.keys(SHAPES) as ShapeName[]).map(s => [s, reach(s)]))
    expect(got()).toEqual(all(25)); setWide(4); expect(got()).toEqual(all(16))
  })
  it.each([6, 7] as Wide[])('%i×の箱は、すべてのマスが埋まったときだけ一段が消え、どの形も隅まで届く', n => {
    setWide(n)
    expect(full(n * n - 1).board.fullLayers()).toEqual([]); expect(full(n * n).board.fullLayers()).toEqual([0]); expect(() => full(0).board.add([[n, 0, 0]])).toThrow('盤外')
    for (const s of Object.keys(SHAPES) as ShapeName[]) expect(new Set(placements(new Game(1).board.heights(), SHAPES[s]).flatMap(p => p.cells.map(c => `${c[0] + p.at.u},${c[2] + p.at.v}`))).size, s).toBe(n * n)
    const g = new Game(1); g.hold('square', 0); for (let i = 0; i < 12; i++) { g.move(1, 0); g.move(0, 1); for (let k = 0; k < 20; k++) g.tick() }
    const at = g.target()!.cells; expect([Math.max(...at.map(c => c[0])), Math.max(...at.map(c => c[2]))]).toEqual([n - 1, n - 1])
  })
  it('構えは箱の中央から始まり、壁へ押し続けても五列目で止まる', () => {
    const g = new Game(1), p = g.hold('square', 0)
    expect([p.x, p.z].every(v => v === 1 || v === 2)).toBe(true)
    for (let i = 0; i < 9; i++) { g.move(1, 0); g.move(0, 1); for (let k = 0; k < 20; k++) g.tick() }
    const at = g.target()!.cells
    expect([Math.max(...at.map(c => c[0])), Math.max(...at.map(c => c[2]))]).toEqual([4, 4])
  })
  it('着地の印は、箱の外の四辺すべてと、奥の二面に出る', () => {
    const out = guideMarks([[4, 0, 4]], 0, true).map(m => [m.pos[0], m.pos[2]].map(v => +v.toFixed(2)).join())
    expect(out.sort()).toEqual(['-0.24,4.06', '4.06,-0.24', '4.06,5.12', '5.12,4.06'])
    const back = (a: number): (number | string)[][] => guideMarks([[4, 0, 4]], a, false).map(m => [m.kind, +m.pos[m.kind === 2 ? 2 : 0]!.toFixed(2)])
    expect(back(0.5)).toEqual([[2, 0.03], [3, 0.03]]); expect(back(Math.PI + 0.5)).toEqual([[2, 4.97], [3, 4.97]])
  })
  it('粒とくぼみの上限は、広さに見合う', () => {
    const at = (n: Wide): number[] => { setWide(n); return [new Swarm().most, limit(CELLS)] }
    expect([at(4), at(5)]).toEqual([[1400, 24], [2187, 38]])
    for (const n of [6, 7] as Wide[]) { const [most, dents] = at(n); expect(most! / (n * n)).toBeCloseTo(87.5, -1); expect(dents! / (n * n)).toBeCloseTo(1.5, 1) }
  })
  it('着地点を隠す塊は、箱を出るまで探す', () => {
    const el = (CAMERA.elevation * Math.PI) / 180
    let far = 0
    for (const n of [4, 5, 6, 7]) for (let q = 0; q < 4; q++) {
      setWide(n as Wide)
      const az = (CAMERA.azimuth * Math.PI) / 180 + (q * Math.PI) / 2, d = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)]
      const from: V3 = [d[0]! > 0 ? 0 : n - 1, 0, d[2]! > 0 ? 0 : n - 1], g = new Game(1), id = new Map<string, number>(), want = new Set<number>()
      for (let x = 0; x < n; x++) for (let y = 0; y < 6; y++) for (let z = 0; z < n; z++) if (x !== from[0] || y || z !== from[2]) id.set([x, y, z].join(), g.board.add([[x, y, z]]).id)
      // 箱の対角より長く進み、通ったマスをすべて集める
      for (let k = 2; k < 60; k++) { const got = id.get(from.map((v, i) => Math.floor(v + 0.5 + d[i]! * k * 0.2)).join()); if (got !== undefined) { want.add(got); far = Math.max(far, k * 0.2) } }
      expect([...occluders(g, [from], az, el)].sort(), `${n} 向き${q}`).toEqual([...want].sort())
      expect(occluders(g, [[from[0], 4, from[2]]], az, 1.5).size).toBe(2)   // 埋めた自分のマスと、その上
    }
    expect(far).toBeGreaterThan(7.5)   // 6×6では、以前の打ち切り(7)より先にもある
  })
})

it('広さを替えると、舞台を片付けて描画を作り直す。同じ広さなら作り直さない', () => {
  const calls: string[] = [], s = new Stage(new Proxy({}, { get: (_, n: string) => () => { calls.push(n) } }) as unknown as JellyRenderer)
  s.widen(5); expect(calls).toEqual(['clear'])
  s.place(1, [[4, 0, 4]], 0); s.widen(4)
  expect(calls.slice(1)).toEqual(['add', 'clear', 'reshape']); expect(s.world.bodies.size).toBe(0); expect(WIDE).toBe(4)
})

describe('広い箱の物理と溶ける演出', () => {
  const EDGES = ['x0', 'x9', 'z0', 'z9'], NOOKS = ['00', '09', '90', '99']   // 9 は奥の壁
  /** どの辺・どの角の近くにあるか。縦横をまとめて見ると、片側だけの欠けに気づけない */
  const near = (x: number, z: number, d: number, to: Set<string>): void => {
    const a = x < d ? '0' : x > WIDE - d ? '9' : '', b = z < d ? '0' : z > WIDE - d ? '9' : ''
    if (a) to.add('x' + a); if (b) to.add('z' + b); if (a && b) to.add(a + b)
  }
  /** 描く面の点が、箱の中にあって数として正しいことを確かめる */
  const inside = (pos: Float32Array, n: number, over = 0.03): void => {
    for (let k = 0; k < n * 3; k += 3) for (const v of [pos[k]!, pos[k + 2]!]) if (!(v > -over && v < WIDE + over)) throw new Error(`箱の外 ${v}`)
  }
  /** 膜を頭から終わりまで描き、溶け始めに触れている辺と角、染まり方のいちばん薄い所と調べた点の数を返す */
  const film = (t: Play): { at: Set<string>[]; stains: number; dyed: number } => {
    let stains = 1, dyed = 0
    const at = t.melts.flatMap(m => m.sheets.map(() => new Set<string>())), all = t.melts.flatMap(m => m.sheets)
    for (const m of t.melts) for (let k = 0; k < FILM_END; k++) {
      m.update(k)
      for (const f of m.films) {
        const { pos } = f.mesh, to = at[all.indexOf(f.sheet)]!
        inside(pos, pos.length / 3)
        if (k < 8) for (let v = 0; v < pos.length; v += 3) near(pos[v]!, pos[v + 2]!, 0.2, to)
        for (const v of f.mesh.nor) if (!Number.isFinite(v)) throw new Error('向きが壊れた')
      }
      if (k >= MELT.gather[0] - 2) for (const s of m.sheets) { const { tint } = t.residue.dye(s.gather, s.y0, k); for (let o = 6; o < tint.length; o += 7) { stains = Math.min(stains, tint[o]!); dyed++ } }
    }
    return { at, stains, dyed }
  }
  for (const [of, waves, wide] of [[LAST, 1, 5], [HOLLOW, 1, 5], [PAIR, 1, 5], [CHAIN, 2, 5], [lastOf(6), 1, 6], [lastOf(7), 1, 7]] as const) for (const quality of ['high', 'low'] as const)
    it(`${of.id}(${quality}): 膜も残液も箱いっぱいに広がり、漏れず、最後は残らない`, () => {
      setWide(wide)
      const t = 'shape' in of ? play(of, quality) : board(of, quality), r = t.residue
      const reached = new Set<string>(), add = r.swarm.add
      let refused = 0, checked = 0, most = 0
      r.swarm.add = function (...a) { const i = add.apply(this, a); if (i < 0) refused++; return i }
      t.until(() => t.clears.length === waves, 900)
      const seen = film(t)
      for (const s of seen.at) expect([...s].sort()).toEqual([...EDGES, ...NOOKS].sort())
      expect(seen.dyed).toBeGreaterThan(1000); expect(seen.stains).toBeGreaterThan(1e-6)
      for (const m of t.melts) for (const s of m.sheets) {
        const cells = new Set<number>(); s.gather.each(6, (x, z) => { cells.add(cellOf(x, z)) })
        expect([s.gather.n, cells.size]).toEqual([CELLS * QUALITY[quality].grains, CELLS])
      }
      while (r.busy) {
        t.tick()
        const { swarm: s } = r, held = new Map<number, number>()
        most = Math.max(most, s.n)
        for (let i = 0; i < s.n; i++) {
          if (Math.min(s.x[i]!, s.z[i]!) < RESIDUE.wall - 1e-4 || Math.max(s.x[i]!, s.z[i]!) > WIDE - RESIDUE.wall + 1e-4) throw new Error('壁の外')
          near(s.x[i]!, s.z[i]!, 0.7, reached)
          if (!r.levels[s.lv[i]!]!.ground.firm[cellOf(s.x[i]!, s.z[i]!)]) held.set(s.lv[i]!, (held.get(s.lv[i]!) ?? 0) + s.amp[i]!)
        }
        if (!r.waves.some(w => w.t > FILM_END && w.t < FILM_END + 3)) for (const v of held.values()) expect(v).toBeLessThan(0.6)
        if (t.g.tickCount % 3 === 0) for (const y of r.shape(1)) { const m = r.levels[y]!.mesh!; inside(m.pos, m.verts); for (let v = 0; v < m.verts; v++) if (!Number.isFinite(m.nor[v * 3]! + m.pos[v * 3 + 1]! + m.lay[v * 4]!)) throw new Error('数値が壊れた'); checked++ }
        for (const b of t.s.world.bodies.values()) if (b.mode !== 'held') inside(b.x as unknown as Float32Array, b.n, 0.12)
      }
      // 角の液は、寄り集まるうちに離れることがある。四辺にはどれも届く
      expect(EDGES.filter(q => !reached.has(q))).toEqual([]); expect(refused).toBe(0); expect(checked).toBeGreaterThan(60); expect(most).toBeLessThanOrEqual(r.swarm.most)
      expect(t.clears.length).toBe(waves); expect(r.count).toBe(0)
    }, 30000)

  it('壁と四隅まで寄せても、残液の面は閉じている', () => {
    const t = play(LAST, 'high'), touched = new Set<string>()
    t.until(() => t.residue.swarm.n > 0, 900)
    const { swarm: s } = t.residue, R = RESIDUE.wall, die = RULES.squeezeTicks + RESIDUE.life
    for (const x of [R, 5 - R]) for (const z of [R, 5 - R]) for (let q = 0; q < 30; q++) s.add(x, z, 0, q % 6, 0.5, 1, die, t.residue.waves[0]!.id)
    for (let i = 0; i < 20; i++) for (const [x, z] of [[R, i / 4 + 0.1], [5 - R, i / 4 + 0.1], [i / 4 + 0.1, R], [i / 4 + 0.1, 5 - R]] as const) for (let q = 0; q < 2; q++) s.add(x, z, 0, i % 6, 0.5, 1, die, t.residue.waves[0]!.id)
    for (let k = 0; k < 40; k += 10) {
      for (const y of t.residue.shape(1)) {
        const m = t.residue.levels[y]!.mesh!, open = new Map<string, [number, number]>(), at = (v: number) => [0, 1, 2].map(q => m.pos[v * 3 + q]!.toFixed(4)).join()
        for (let i = 0; i < m.count; i += 3) {
          const c = [0, 1, 2].map(e => at(m.index[i + e]!))
          if (new Set(c).size < 3) continue
          for (let e = 0; e < 3; e++) { const a = c[e]!, b = c[(e + 1) % 3]!, q = a < b ? `${a}|${b}` : `${b}|${a}`, n = open.get(q) ?? [0, 0]; n[a < b ? 0 : 1]++; open.set(q, n) }
        }
        for (const [q, n] of open) if (n[0] !== 1 || n[1] !== 1) throw new Error(`${k} tick 高さ${y}: ${q} を ${n} 回使っている`)
        for (let v = 0; v < m.verts * 4; v += 4) if (m.lay[v + 1] === 0) { const x = m.lay[v + 2]!, z = m.lay[v + 3]!; if ((x === 0 || x === 5) && (z === 0 || z === 5)) touched.add(`${x}${z}`) }
      }
      for (let i = 0; i < 10; i++) t.tick()
    }
    expect([...touched].sort()).toEqual(['00', '05', '50', '55'])
  }, 20000)

  it('五列目の塊の沈みも、箱の壁を越えて張り出さない', () => {
    const t = board({ id: '五・角の沈み', layers: [['...##', '....#', '.....', '.....', '.....'], ['....#', '....#', '.....', '.....', '.....']] }), d = new Dents()
    for (let i = 0; i < 60; i++) d.update(1 / 60, t.s.world.bodies.values())
    expect(d.count).toBeGreaterThan(0)
    for (const y of [0.8, 0.95, 1, 1.05, 1.2]) for (let z = 0; z <= 2; z += 0.1) expect(sinkAt(d, [5, y, z])[0]).toBeCloseTo(5, 6)
  })
})
