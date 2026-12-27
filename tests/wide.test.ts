import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { guideMarks, Stage } from '../src/app/stage'
import { placements } from '../src/game/board'
import { Game } from '../src/game/game'
import { SHAPES, type ShapeName } from '../src/game/shapes'
import { CELLS, colOf, rowOf, setWide, SIZE, WIDE, type V3 } from '../src/game/types'
import { Dents, sinkAt } from '../src/render/dents'
import { cellOf } from '../src/render/liquid'
import { FILM_END } from '../src/render/melt'
import type { JellyRenderer } from '../src/render/renderer'
import { MELT, RESIDUE, RULES } from '../src/tuning'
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
  it('どの形も、五列目と四隅まで置ける。広さを戻すと四列目で止まる', () => {
    const reach = (): number[] => (Object.keys(SHAPES) as ShapeName[]).flatMap(s => { const all = placements(new Game(1).board.heights(), SHAPES[s]).flatMap(p => p.cells.map(c => [c[0] + p.at.u, c[2] + p.at.v])); return [Math.max(...all.map(c => c[0]!)), Math.max(...all.map(c => c[1]!)), Math.min(...all.flat())] })
    expect(new Set(reach())).toEqual(new Set([4, 0]))
    setWide(4)
    expect(new Set(reach())).toEqual(new Set([3, 0]))
  })
  it('構えは箱の中央から始まり、壁へ押し続けても五列目で止まる', () => {
    const g = new Game(1), p = g.hold('square', 0)
    expect([p.x, p.z].every(v => v === 1 || v === 2)).toBe(true)
    for (let i = 0; i < 9; i++) { g.move(1, 0); g.move(0, 1); for (let k = 0; k < 20; k++) g.tick() }
    const at = g.target()!.cells
    expect([Math.max(...at.map(c => c[0])), Math.max(...at.map(c => c[2]))]).toEqual([4, 4])
  })
  it('着地の印は、五列目の外の壁と台座に出る', () => {
    const cells: V3[] = [[4, 0, 4]]
    expect(guideMarks(cells, 0, true).flatMap(m => [m.pos[0], m.pos[2]]).some(v => v > 5 && v < 5.3)).toBe(true)
    expect(Math.max(...guideMarks(cells, Math.PI + 0.5, false).flatMap(m => m.pos))).toBeCloseTo(4.97)
  })
})

it('広さを替えると、舞台を片付けて描画を作り直す。同じ広さなら作り直さない', () => {
  const calls: string[] = [], s = new Stage(new Proxy({}, { get: (_, n: string) => () => { calls.push(n) } }) as unknown as JellyRenderer)
  s.widen(5); expect(calls).toEqual(['clear'])
  s.place(1, [[4, 0, 4]], 0); s.widen(4)
  expect(calls.slice(1)).toEqual(['add', 'clear', 'reshape']); expect(s.world.bodies.size).toBe(0); expect(WIDE).toBe(4)
})

describe('5×5 の物理と溶ける演出', () => {
  /** 描く面の点が、箱の中にあって数として正しいことを確かめ、届いた端を返す */
  const inside = (pos: Float32Array, n: number, over = 0.03): [number, number] => {
    let lo = 9, hi = -9
    for (let k = 0; k < n * 3; k += 3) for (const v of [pos[k]!, pos[k + 2]!]) { if (!(v > -over && v < 5 + over)) throw new Error(`箱の外 ${v}`); lo = Math.min(lo, v); hi = Math.max(hi, v) }
    return [lo, hi]
  }
  const film = (t: Play): { hi: number; stains: number } => {
    let hi = 0, stains = 1
    for (const m of t.melts) for (let k = 0; k < FILM_END; k++) {
      m.update(k)
      for (const f of m.films) {
        hi = Math.max(hi, inside(f.mesh.pos, f.mesh.pos.length / 3)[1])
        for (const v of f.mesh.nor) if (!Number.isFinite(v)) throw new Error('向きが壊れた')
      }
      if (k >= MELT.gather[0] - 2) for (const s of m.sheets) { const { tint } = t.residue.dye(s.gather, s.y0, k); for (let o = 6; o < tint.length; o += 7) stains = Math.min(stains, tint[o]!) }
    }
    return { hi, stains }
  }
  for (const [of, waves] of [[LAST, 1], [HOLLOW, 1], [PAIR, 1]] as const) for (const quality of ['high', 'low'] as const)
    it(`${of.id}(${quality}): 膜も残液も箱いっぱいに広がり、漏れず、最後は残らない`, () => {
      const t = of === LAST ? play(of, quality) : board(of, quality), r = t.residue
      t.until(() => t.clears.length === waves, 900)
      const seen = film(t)
      expect(seen.hi).toBeGreaterThan(4.95); expect(seen.stains).toBeGreaterThan(1e-6)
      let far = 0, checked = 0, most = 0
      while (r.busy) {
        t.tick()
        const { swarm: s } = r, held = new Map<number, number>()
        most = Math.max(most, s.n)
        for (let i = 0; i < s.n; i++) {
          if (Math.min(s.x[i]!, s.z[i]!) < RESIDUE.wall - 1e-4 || Math.max(s.x[i]!, s.z[i]!) > 5 - RESIDUE.wall + 1e-4) throw new Error('壁の外')
          far = Math.max(far, s.x[i]!, s.z[i]!)
          if (!r.levels[s.lv[i]!]!.ground.firm[cellOf(s.x[i]!, s.z[i]!)]) held.set(s.lv[i]!, (held.get(s.lv[i]!) ?? 0) + s.amp[i]!)
        }
        if (!r.waves.some(w => w.t > FILM_END && w.t < FILM_END + 3)) for (const v of held.values()) expect(v).toBeLessThan(0.6)
        if (t.g.tickCount % 3 === 0) for (const y of r.shape(1)) { const m = r.levels[y]!.mesh!; inside(m.pos, m.verts); for (let v = 0; v < m.verts; v++) if (!Number.isFinite(m.nor[v * 3]! + m.pos[v * 3 + 1]! + m.lay[v * 4]!)) throw new Error('数値が壊れた'); checked++ }
        for (const b of t.s.world.bodies.values()) if (b.mode !== 'held') inside(b.x as unknown as Float32Array, b.n, 0.12)
      }
      expect(far).toBeGreaterThan(4.5); expect(checked).toBeGreaterThan(60); expect(most).toBeLessThanOrEqual(r.swarm.most)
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
