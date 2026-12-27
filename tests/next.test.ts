import { afterEach, describe, expect, it } from 'vitest'
import { Stage } from '../src/app/stage'
import { Game, type GameEvent } from '../src/game/game'
import { Rng } from '../src/game/rng'
import { ROTATIONS, SHAPES, normalizeCells, orientations, type ShapeName } from '../src/game/shapes'
import { setWide, SIZE } from '../src/game/types'
import type { JellyRenderer } from '../src/render/renderer'

const NAMES = Object.keys(SHAPES) as ShapeName[], ADDED = ['line', 'ell', 'tee', 'zig'] as const
const blank = new Proxy({}, { get: () => () => {} }) as unknown as JellyRenderer
afterEach(() => setWide(4))

describe('足した四つの形', () => {
  it('姿勢の数が合い、ほかのどの形とも重ならない', () => {
    expect(Object.fromEntries(ADDED.map(s => [s, orientations(SHAPES[s]).length]))).toEqual({ line: 3, ell: 24, tee: 12, zig: 12 })
    const all = NAMES.map(s => orientations(SHAPES[s]).map(o => JSON.stringify(o)).sort()[0])
    expect(new Set(all).size).toBe(9)
  })
  it('一続きで、先頭のセルが回転の基準になる', () => {
    for (const s of NAMES) {
      const c = SHAPES[s], seen = new Set([0]); expect(c[0]).toEqual([0, 0, 0])
      for (let k = 0; k < c.length; k++) c.forEach((a, i) => { if ([...seen].some(j => a.reduce((d, v, n) => d + Math.abs(v - c[j]![n]!), 0) === 1)) seen.add(i) })
      expect(seen.size).toBe(c.length)
    }
  })
  it.each(ADDED)('%s は、どの向きで離しても、決めた場所に柔体ごと収まる', shape => {
    for (const [i, mat] of ROTATIONS.entries()) {
      if (i % 3) continue
      const g = new Game(1), s = new Stage(blank), base = g.board.add([[1, 0, 1], [2, 0, 1]], 1); s.place(base.id, base.cells, 1)
      const p = g.hold(shape, 0, { mat, x: 1, z: 1 }); let goal: unknown = null
      for (let n = 0; n < 260; n++) {
        if (n === 40) { goal = g.target()!.cells; expect(g.release()).toBe(true) }
        g.tick(); for (const e of g.drain()) if (e.type !== 'spawn' || e.piece.id === p.id) s.handle(e, g)
        s.follow(g.piece); s.step(); s.step()
      }
      const b = s.world.bodies.get(p.id)!, sort = (c: readonly (readonly number[])[]): string[] => c.map(v => v.join()).sort()
      expect(g.board.blobs.get(p.id)!.cells).toEqual(goal); expect(b.mode).toBe('rest'); expect(sort(b.restCells())).toEqual(sort(goal as number[][]))
      expect(s.world.faults).toBe(0)
      let off = 0; for (let k = 0; k < b.x.length; k++) off = Math.max(off, Math.abs(b.x[k]! - b.goal[k]!))
      expect(off).toBeLessThan(0.35)
    }
  }, 30000)
})

describe('次のゼリー', () => {
  /** 自動で離しながら、出てきた順と、そのたびに見えていた「次」を集める */
  const watch = (seed: number, n: number): { came: string[]; told: string[] } => {
    const g = new Game(seed), r = new Rng(seed), came: string[] = [], told: string[] = [`${g.next.shape}${g.next.color}`]
    for (let i = 0; i < 9000 && came.length < n && g.phase !== 'over'; i++) {
      if (g.phase === 'hold') { g.move(r.int(3) - 1, r.int(3) - 1); g.release() }
      const before = g.next; g.tick()
      const e = g.drain().find((q): q is Extract<GameEvent, { type: 'spawn' }> => q.type === 'spawn')
      if (e) { came.push(`${e.piece.shape}${e.piece.color}`); told.push(`${g.next.shape}${g.next.color}`) } else expect(g.next).toBe(before)
    }
    return { came, told }
  }
  it('見せたとおりの形と色が、次に出てくる', () => {
    for (let s = 1; s < 9; s++) { const { came, told } = watch(s, 12); expect(came.length).toBeGreaterThan(4); expect(told.slice(0, came.length)).toEqual(came) }
  })
  it('同じ種なら、置き方によらず同じ並びになる', () => {
    const list = (seed: number): string[] => { const g = new Game(seed), out: string[] = []; for (let i = 0; i < 22; i++) { out.push(`${g.next.shape}${g.next.color}`); (g as unknown as { board: { clear(): void }; supply(): void }).supply() } return out }
    const { came } = watch(5, 8); expect(list(5).slice(0, came.length)).toEqual(came)
    // 11個でひと回り。九つの形がすべて出て、小さい二つだけが二度ずつ出る
    for (let s = 1; s < 6; s++) for (const part of [list(s).slice(0, 11), list(s).slice(11)]) {
      const n: Record<string, number> = {}; for (const v of part) { const k = v.slice(0, -1); n[k] = (n[k] ?? 0) + 1 }
      expect(n).toEqual({ bar: 2, elbow: 2, square: 1, corner: 1, twist: 1, line: 1, ell: 1, tee: 1, zig: 1 })
    }
  })
  it('構えの高さは、縦に立てた三マスの形でも山に触れない', () => {
    for (const s of ADDED) for (const mat of ROTATIONS) {
      const g = new Game(1); for (let y = 0; y < 3; y++) g.board.add([[1, y, 1], [2, y, 1]])
      const p = g.hold(s, 0, { mat, x: 1, z: 1 }); for (let i = 0; i < 60; i++) g.tick()
      expect(Math.min(...g.relCells(p).map(c => c[1])) + p.y).toBeGreaterThan(3); expect(normalizeCells(g.relCells(p)).every(c => c[1] < 3)).toBe(true)
      expect(g.relCells(p).every(c => c[0] + p.x >= 0 && c[0] + p.x < SIZE[0] && c[2] + p.z >= 0 && c[2] + p.z < SIZE[2])).toBe(true)
    }
  })
})
