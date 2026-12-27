import { afterEach, describe, expect, it } from 'vitest'
import { Stage } from '../src/app/stage'
import { Game } from '../src/game/game'
import { Rng } from '../src/game/rng'
import type { ShapeName } from '../src/game/shapes'
import type { JellyRenderer } from '../src/render/renderer'
import { PHYS } from '../src/tuning'

const blank = new Proxy({}, { get: () => () => {} }) as unknown as JellyRenderer
const SUB = PHYS.substeps
afterEach(() => { PHYS.substeps = SUB })

/** 描画だけを抜き、本番と同じ順序で Game → Stage → World を進める */
function rig(seed = 1) {
  const g = new Game(seed), s = new Stage(blank)
  const r = { g, s, releases: 0, approach: 0, jump: 0, bite: 0, pieceId: 0 }
  const tick = (): void => {
    g.tick()
    for (const e of g.drain()) {
      if (e.type === 'release') r.releases++
      if (e.type === 'spawn') r.pieceId = e.piece.id
      s.handle(e, g)
    }
    s.follow(g.piece)
    const b = s.world.bodies.get(r.pieceId), h = g.board.heights()
    for (let i = 0; i < 2; i++) {
      const y = b?.pos[1] ?? 0
      for (const c of s.step()) if (c.phase === 'begin' && c.pair.includes(r.pieceId)) r.approach = Math.max(r.approach, c.approach)
      if (b) r.jump = Math.max(r.jump, Math.abs(b.pos[1] - y))
      // 構えているあいだ、粒子が積まれたゼリーの格子へどれだけ入ったか。角の丸みがあるので0.18ほどまでは触れない
      if (b?.mode === 'held') for (let n = 0; n < b.n; n++) {
        const x = b.x[n * 3]!, z = b.x[n * 3 + 2]!, fx = x - Math.floor(x), fz = z - Math.floor(z)
        const top = h[Math.floor(z)]?.[Math.floor(x)] ?? 0
        const side = Math.min(fx, 1 - fx, fz, 1 - fz)
        r.bite = Math.max(r.bite, Math.min(top - b.x[n * 3 + 1]!, side))
      }
    }
  }
  return { ...r, r, tick, run: (n: number) => { for (let i = 0; i < n; i++) tick() } }
}
type Rig = ReturnType<typeof rig>
const wall = (t: Rig, cells: [number, number][], height: number): void => {
  for (let y = 0; y < height; y++) { const b = t.g.board.add(cells.map(([x, z]) => [x, y, z] as const), 1); t.s.place(b.id, b.cells, b.color) }
}
const error = (t: Rig, id: number): number => { const b = t.s.world.bodies.get(id)!; return Math.max(...b.x.map((x, i) => Math.abs(x - b.goal[i]!))) }

describe('低い構えから高い場所へ', () => {
  const moves: [string, (g: Game) => void][] = [
    ['1列移動', g => g.move(1, 0)],
    ['1列移動と回転', g => { g.move(1, 0); g.rotate(1, 1) }],
    ['立てながら移動', g => { g.rotate(2, 1); g.move(1, 0) }],
    ['2列移動', g => g.move(2, 0)],
  ]
  for (const substeps of [4, 6]) for (const wait of [0, 3, 12, 45]) for (const [name, act] of moves)
    it(`${substeps}分割 ${name} の${wait} tick後: 一度だけ静かに置ける`, () => {
      PHYS.substeps = substeps
      const t = rig()
      wall(t, [[2, 1], [2, 2]], 4)
      const p = t.g.hold('bar', 0, { x: 0, z: 1 })
      t.g.setLow(true); t.run(120)
      act(t.g); t.run(wait)
      const goal = t.g.target()!.cells
      expect(t.g.release(true)).toBe(true)
      expect(t.g.release(true)).toBe(false)
      expect(t.g.move(-1, 0)).toBe(false)
      t.run(280)
      expect(t.r.releases).toBe(1)
      expect(t.g.board.blobs.get(p.id)!.cells).toEqual(goal)
      expect(t.r.approach).toBeGreaterThan(2)
      expect(t.r.approach).toBeLessThan(6)
      expect(t.r.jump).toBeLessThan(0.16)
      expect(t.r.bite).toBeLessThan(0.16)
      expect(error(t, p.id)).toBeLessThan(0.08)
      expect(t.s.world.bodies.get(p.id)!.asleep).toBe(true)
    })

  it('Sを離した直後のふつうの落下でも、山の中から始まらない', () => {
    const t = rig()
    wall(t, [[2, 1], [2, 2]], 4)
    const p = t.g.hold('bar', 0, { x: 0, z: 1 })
    t.g.setLow(true); t.run(120)
    t.g.move(1, 0); t.g.setLow(false); t.g.release(false)
    t.run(280)
    expect(t.r.releases).toBe(1)
    expect(t.r.jump).toBeLessThan(0.16)
    // 高い構えから落とした速さ(約11)を超えない
    expect(t.r.approach).toBeLessThan(11.2)
    expect(error(t, p.id)).toBeLessThan(0.08)
  })

  it('高い構えでは、移動の直後でも待たずに落ちる', () => {
    const t = rig()
    t.g.hold('elbow', 0, { x: 1, z: 1 }); t.run(40)
    t.g.move(1, 0); t.g.rotate(1, 1)
    t.g.release(false)
    expect(t.g.phase).toBe('fall')
  })

  it('山から低い床へ移るときは、山を抜けてから下りる', () => {
    const t = rig()
    wall(t, [[2, 1], [2, 2]], 4)
    t.g.hold('bar', 0, { x: 2, z: 1 }); t.g.setLow(true); t.run(90)
    t.g.move(-2, 0); t.run(90)
    expect(t.r.bite).toBeLessThan(0.16)
    expect(t.g.piece!.at.p[1]).toBeCloseTo(0.9, 1)
  })
})

describe('そっとに掛かる時間', () => {
  it('空の箱で、押してから1秒以内に着く', () => {
    const t = rig(), p = t.g.hold('elbow', 0, { x: 1, z: 1 })
    t.run(60); t.g.release(true)
    let n = 0
    while (!t.g.board.blobs.has(p.id) && n < 200) { t.run(1); n++ }
    expect(n).toBeGreaterThan(30); expect(n).toBeLessThan(60)
  })
})

describe('でたらめな連打', () => {
  for (let seed = 1; seed <= 12; seed++) it(`種${seed}: 一度だけ離れ、着地の時刻と場所がルールと柔体でそろう`, () => {
    PHYS.substeps = 4
    const t = rig(seed), rnd = new Rng(seed * 77)
    const shapes: ShapeName[] = ['bar', 'elbow', 'square', 'corner', 'twist', 'line', 'ell', 'tee', 'zig']
    wall(t, [[2, 1], [2, 2]], 3); wall(t, [[0, 3], [1, 3]], 2)
    for (let n = 0; n < 5; n++) {
      const p = t.g.hold(shapes[rnd.int(9)]!, n, { x: rnd.int(4), z: rnd.int(4) })
      for (let k = 0; k < 14; k++) {
        const a = rnd.int(5)
        if (a < 2) t.g.move(rnd.int(3) - 1, rnd.int(3) - 1)
        else if (a === 2) t.g.rotate(rnd.int(3) as 0 | 1 | 2, rnd.int(2) ? 1 : -1)
        else if (a === 3) t.g.setLow(rnd.int(3) > 0)
        t.run(rnd.int(9))
      }
      const before = t.r.releases
      if (!t.g.release()) { t.s.world.remove(p.id); continue }
      const goal = t.g.target()!.cells
      for (let i = 0; i < 150 && !t.g.board.blobs.has(p.id); i++) t.run(1)
      expect(t.r.releases).toBe(before + 1)
      expect(t.g.board.blobs.get(p.id)!.cells).toEqual(goal)
      // 着地の判定と同じtickに、柔体の基準姿勢も着いている
      const b = t.s.world.bodies.get(p.id)!
      expect(b.mode).toBe('rest')
      expect(b.t).toBeLessThan(0.05)
    }
    expect(t.r.jump).toBeLessThan(0.2)
    expect(t.s.world.faults).toBe(0)
  })
})
