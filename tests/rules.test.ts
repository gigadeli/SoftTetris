import { describe, expect, it } from 'vitest'
import cases from '../handoff/cases.json'
import { Board, canFit, landing } from '../src/game/board'
import { Game } from '../src/game/game'
import { ROTATIONS, SHAPES, applyMat, compareCells, mulMat, normalizeCells, orientations, quarterTurn, IDENTITY, type ShapeName } from '../src/game/shapes'
import type { Axis, V3 } from '../src/game/types'

const sorted = (c: readonly V3[]) => [...c].map(v => [...v] as unknown as V3).sort(compareCells)
const fromLayers = (layers: string[][]): Board => {
  const b = new Board()
  layers.forEach((rows, y) => rows.forEach((row, z) => [...row].forEach((ch, x) => { if (ch === '#') b.add([[x, y, z]]) })))
  return b
}

describe('shapes', () => {
  it('24回転、すべて右手系', () => expect(ROTATIONS).toHaveLength(24))
  for (const [name, s] of Object.entries(cases.shapes)) {
    it(`${name} は ${s.orientations} 姿勢`, () => {
      expect(SHAPES[name as ShapeName]).toEqual(s.cells)
      expect(orientations(s.cells as unknown as V3[])).toHaveLength(s.orientations)
    })
  }
  it('各軸4回転で元に戻る', () => {
    for (const axis of [0, 1, 2] as Axis[]) for (const d of [1, -1] as const) {
      let m = IDENTITY
      for (let i = 0; i < 4; i++) m = mulMat(quarterTurn(axis, d), m)
      expect(m.map(v => v + 0)).toEqual([...IDENTITY])
    }
  })
  it('ねじれた階段の鏡像は姿勢に含まれない', () => {
    const mirror = normalizeCells(SHAPES.twist.map(c => [-c[0], c[1], c[2]] as V3))
    expect(orientations(SHAPES.twist).map(o => JSON.stringify(o))).not.toContain(JSON.stringify(mirror))
    expect(applyMat(quarterTurn(1, 1), [1, 0, 0]).map(v => v + 0)).toEqual([0, 0, -1])
  })
})

describe('drops', () => {
  for (const c of cases.drops) it(c.id, () => {
    const b = fromLayers(c.layers)
    const local = c.local as unknown as V3[]
    const at = landing(b.heights(), local, c.originXZ[0]!, c.originXZ[1]!)
    expect(at?.y).toBe(c.expected.landingY)
    b.add(local.map(([x, y, z]) => [x + at!.u, y + at!.y, z + at!.v] as V3))
    const waves: number[][] = []
    for (let w = b.clear(); w; w = b.clear()) waves.push(w.layers)
    expect(waves).toEqual(c.expected.clearWaves)
    expect(sorted(b.cells())).toEqual(sorted(c.expected.remaining as unknown as V3[]))
  })
})

describe('fitOnly', () => {
  for (const c of cases.fitOnly) it(c.id, () => expect(canFit(c.topPlusOneByZ, SHAPES[c.shape as ShapeName])).toBe(c.fits))
})

describe('塊と落下', () => {
  it('同色でも別IDは結合せず、別々に落ちる', () => {
    const b = new Board()
    for (let z = 0; z < 4; z++) for (let x = 0; x < 4; x++) b.add([[x, 0, z]])
    b.add([[0, 1, 0]], 2); b.add([[1, 1, 0]], 2)
    const w = b.clear()!
    expect(w.fragments.map(f => f.from.length)).toEqual([1, 1])
    expect(w.fragments.every(f => f.drop === 1)).toBe(true)
  })
  it('切断後、辺だけで接するセルは別の塊になる', () => {
    const b = new Board()
    // (0,1,0) と (1,1,1) は消える層の下で (0..1,0,0..1) を通してつながっていた
    b.add([[0, 1, 0], [0, 0, 0], [1, 0, 0], [1, 0, 1], [1, 1, 1]], 1)
    for (let z = 0; z < 4; z++) for (let x = 0; x < 4; x++)
      if (!((x === 0 && z === 0) || (x === 1 && z <= 1))) b.add([[x, 0, z]])
    const w = b.clear()!
    expect(w.fragments).toHaveLength(2)
    expect(new Set(w.fragments.map(f => f.id)).size).toBe(2)
  })
  it('再落下の途中だけそろう層は消えない', () => {
    const at = (y: number, keep: (x: number) => boolean): V3[] => {
      const o: V3[] = []
      for (let z = 0; z < 4; z++) for (let x = 0; x < 4; x++) if (keep(x)) o.push([x, y, z])
      return o
    }
    const b = new Board()
    b.add([[3, 0, 0]])                 // 柱
    const resting = b.add(at(1, x => x >= 2)).id
    b.add(at(2, () => true))           // 消える層
    const faller = b.add(at(3, x => x < 2)).id
    const w = b.clear()!
    // faller は3段落ちる。2段目を通る瞬間だけ resting と同じ高さに並び、16マスになる
    expect(w.layers).toEqual([2])
    expect(w.fragments.find(f => f.parent === faller)!.drop).toBe(3)
    expect(w.fragments.find(f => f.parent === resting)!.drop).toBe(0)
    expect(b.clear()).toBeNull()
    expect(b.cells()).toHaveLength(17)
  })
})

/** 指定fpsの描画ループを模して、同じtickに同じ入力を与える */
function play(seed: number, fps: number, seconds: number): string {
  const g = new Game(seed)
  let acc = 0
  const input = (tick: number) => {
    const r = Math.imul(tick + 7, 2654435761) >>> 0
    if (tick % 3 === 0) g.move((r % 3) - 1, ((r >> 4) % 3) - 1)
    if (tick % 11 === 0) g.rotate(((r >> 8) % 3) as Axis, r & 1 ? 1 : -1)
    if (tick % 29 === 0) { g.setLow((r & 2) > 0); g.release() }
  }
  for (let f = 0; f < fps * seconds; f++) {
    acc += 60 / fps
    while (acc >= 1 - 1e-9) { acc -= 1; input(g.tickCount); g.tick(); g.drain() }
  }
  return g.snapshot()
}

describe('手順', () => {
  it('同じシードと入力なら30/60 fpsで最終配置が一致', () => {
    for (const seed of [1, 2, 3, 99, 2024]) expect(play(seed, 30, 60)).toBe(play(seed, 60, 60))
  })
  it('連打しても一手しか進まない', () => {
    const g = new Game(5)
    while (g.phase !== 'hold') g.tick()
    expect(g.release()).toBe(true)
    for (let i = 0; i < 20; i++) { expect(g.release()).toBe(false); expect(g.move(1, 0)).toBe(false); expect(g.rotate(0, 1)).toBe(false) }
    while ((g.phase as string) === 'fall') g.tick()
    expect(g.board.blobs.size).toBe(1)
    expect(g.drops).toBe(1)
  })
  it('ガイドと実際の配置が一致し、基準セルは回転で動かない', () => {
    for (let seed = 0; seed < 12; seed++) {
      const g = new Game(seed)
      for (let n = 0; n < 40 && g.phase !== 'over'; n++) {
        while (g.phase !== 'hold' && (g.phase as string) !== 'over') g.tick()
        if ((g.phase as string) === 'over') break
        g.rotate((n % 3) as Axis, 1); g.move((n % 4) - 2, ((n >> 1) % 4) - 2)
        const t = g.target()
        const id = g.piece!.id
        if (!g.release()) { g.piece = null; g.phase = 'supply'; continue }
        for (let i = 0; i < 90 && !g.board.blobs.has(id); i++) g.tick()
        expect(sorted(g.board.blobs.get(id)!.cells)).toEqual(sorted(t!.cells))
      }
    }
  })
  it('奥の角: 1層消えて1マスが再落下し、記録は面1・連鎖1', () => {
    const c = cases.drops[0]!
    const g = new Game(1)
    g.board = fromLayers(c.layers)
    g.hold('corner', 0, { x: 2, z: 0 })
    g.release()
    const seen: string[] = []
    for (let i = 0; i < 200; i++) { g.tick(); for (const e of g.drain()) seen.push(e.type) }
    expect(seen.slice(0, 5)).toEqual(['spawn', 'release', 'land', 'clear', 'refall'])
    expect([g.cleared, g.bestChain]).toEqual([1, 1])
    expect(g.board.cells()).toEqual([[2, 0, 0]])
  })
  it('置ける場所が一つでもあれば続き、なければ終わる', () => {
    let over = 0
    for (let seed = 0; seed < 6; seed++) {
      const g = new Game(seed)
      for (let i = 0; i < 60 * 400 && g.phase !== 'over'; i++) { g.tick(); g.drain(); if (g.phase === 'hold') g.release() }
      if (g.phase === 'over') over++
    }
    expect(over).toBe(6)
  })
})

describe('そっと置く', () => {
  it('下ろしてから一度だけ放し、通常と同じ場所へ低い位置から落ちる', () => {
    const run = (low: boolean) => {
      const g = new Game(5); while (g.phase !== 'hold') g.tick()
      g.hold('elbow', 0, { x: 1, z: 1 })
      for (let i = 0; i < 60; i++) g.tick()
      const goal = sorted(g.target()!.cells); g.drain()
      expect(g.release(low)).toBe(true)
      expect(g.release(low)).toBe(false)
      expect(g.move(1, 0)).toBe(false)
      const seen: { type: string; pivotY?: number; piece?: { y: number } }[] = [...g.drain() as never[]]
      for (let i = 0; i < 240 && g.board.blobs.size === 0; i++) { g.tick(); seen.push(...g.drain() as never[]) }
      const r = seen.filter(e => e.type === 'release')
      expect(sorted(g.board.cells())).toEqual(goal)
      return { count: r.length, gap: r.length ? r[0]!.piece!.y - r[0]!.pivotY! : 0 }
    }
    const soft = run(true), hard = run(false)
    expect([soft.count, hard.count]).toEqual([1, 1])
    expect(soft.gap).toBeLessThan(0.5)
    expect(hard.gap).toBeGreaterThan(soft.gap * 3)
  })
})
