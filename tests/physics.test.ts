import { describe, expect, it } from 'vitest'
import type { V3 } from '../src/game/types'
import { SoftBody } from '../src/physics/body'
import { ISO, buildSurface, field } from '../src/physics/shape'
import { Skin } from '../src/physics/skin'
import { World, type Contact } from '../src/physics/world'
import { LOOK } from '../src/tuning'
import { strength } from '../src/audio/engine'

const RED: V3[] = [[1, 0, 1], [1, 0, 2]], ELBOW: V3[] = [[1, 1, 1], [1, 2, 1], [2, 2, 1]]

function drop(gap: number, seconds = 2.4, base: V3[][] = [RED], cells = ELBOW, pivot: V3 = [1, 2, 1]) {
  const w = new World()
  base.forEach((c, i) => { const b = w.add(new SoftBody(i + 1, c, 1)); b.setPose(b.pivot, [0, 0, 0, 1]) })
  for (let i = 0; i < 240; i++) w.step()
  w.drain()
  const red = w.bodies.get(1), e = w.add(new SoftBody(50, cells, 0, pivot))
  e.setPose([e.pivot[0], e.pivot[1] + gap, e.pivot[2]], [0, 0, 0, 1])
  e.drop(e.pivot[1])
  const top0 = red?.x.slice()
  const r = {
    w, e, red, first: null as Contact | null, begins: 0, compression: 0, dent: 0, farDent: 0, tipLow: 0, tipAt: 0, footStopAt: 0,
    volMin: 1, volMax: 0, inverted: 0, quietAt: 0,
  }
  const t0 = w.time
  const tip = e.nodeAt(9, 6, 4), under = red?.nodeAt(4, 3, 4) ?? 0, far = red?.nodeAt(4, 3, 8) ?? 0
  for (let i = 0; i < seconds * 120; i++) {
    w.step()
    for (const c of w.drain()) {
      if (c.pair[0] !== 50) continue
      if (c.phase === 'begin') { r.begins++; r.first ??= c }
      if (c.phase !== 'end') r.compression = Math.max(r.compression, c.compression)
    }
    const v = e.volume() / e.totalMass
    r.volMin = Math.min(r.volMin, v); r.volMax = Math.max(r.volMax, v)
    r.inverted += e.inverted() + (red?.inverted() ?? 0)
    if (red && top0 && base.length === 1) {
      r.dent = Math.max(r.dent, top0[under * 3 + 1]! - red.x[under * 3 + 1]!)
      r.farDent = Math.max(r.farDent, top0[far * 3 + 1]! - red.x[far * 3 + 1]!)
      const dy = e.goal[tip * 3 + 1]! - e.x[tip * 3 + 1]!
      if (r.first && dy > r.tipLow) { r.tipLow = dy; r.tipAt = w.time - r.first.timeSec }
    }
    let m = 0
    for (const s of e.v) m = Math.max(m, Math.abs(s))
    if (m > 0.12) r.quietAt = w.time - (r.first?.timeSec ?? t0)
  }
  return { ...r, startTime: t0 }
}

describe('基準の片側着地', () => {
  const hi = drop(2.5), lo = drop(0.4)
  it('接触は自由落下の時刻に、赤いゼリーとの間で始まる', () => {
    expect(hi.first!.pair).toEqual([50, 1])
    expect(hi.first!.timeSec - hi.startTime).toBeCloseTo(Math.sqrt((2 * 2.5) / 24), 1)
    expect(hi.first!.normal[1]).toBeGreaterThan(0.9)
    expect(hi.first!.approach).toBeGreaterThan(9)
  })
  it('局所圧縮は10〜25%、受けは真下だけがへこむ', () => {
    expect(hi.compression).toBeGreaterThan(0.1); expect(hi.compression).toBeLessThan(0.25)
    expect(hi.dent).toBeGreaterThan(0.1)
    expect(hi.farDent).toBeLessThan(hi.dent * 0.25)
  })
  it('離れた先端は接触より40 ms以上遅れて最も下がる', () => {
    expect(hi.tipLow).toBeGreaterThan(0.3)
    expect(hi.tipAt).toBeGreaterThan(0.04); expect(hi.tipAt).toBeLessThan(0.25)
  })
  it('体積の変化は3%以内、裏返りなし、異常値なし', () => {
    expect(hi.volMin).toBeGreaterThan(0.97); expect(hi.volMax).toBeLessThan(1.03)
    expect(hi.inverted).toBe(0); expect(hi.w.faults).toBe(0)
  })
  it('低い落下は、圧縮も音の強さも明らかに小さい', () => {
    expect(lo.compression).toBeLessThan(hi.compression * 0.75)
    const s = (c: Contact) => strength(c.approach, c.mass, 0.5)
    expect(s(lo.first!)).toBeLessThan(s(hi.first!) * 0.6)
  })
  it('1秒以内に静まり、配置からずれず、休止する', () => {
    for (const r of [hi, lo]) {
      expect(r.quietAt).toBeLessThan(1)
      expect(r.e.asleep).toBe(true)
      let m = 0
      for (let i = 0; i < r.e.x.length; i++) m = Math.max(m, Math.abs(r.e.x[i]! - r.e.goal[i]!))
      expect(m).toBeLessThan(0.08)
      expect(r.begins).toBeLessThanOrEqual(3)
    }
  })
})

describe('壁・角・積み重ね', () => {
  it('狭い角に落としても、床と壁を突き抜けない', () => {
    const r = drop(2.5, 2, [[[2, 0, 0], [2, 0, 1]]], [[3, 0, 0], [3, 1, 0], [2, 1, 0]], [3, 1, 0])
    for (let i = 0; i < r.e.sN; i++) {
      expect(r.e.sPos[i * 3]!).toBeLessThan(4.02)
      expect(r.e.sPos[i * 3 + 1]!).toBeGreaterThan(-0.02)
      expect(r.e.sPos[i * 3 + 2]!).toBeGreaterThan(-0.02)
    }
    expect(r.inverted).toBe(0)
  })
  it('5段積んだ上に高く落としても壊れず、全体が静まる', () => {
    const stack = [0, 1, 2, 3, 4].map(y => [[0, y, 0], [1, y, 0], [0, y, 1], [1, y, 1]] as V3[])
    const r = drop(6, 5, stack, [[0, 5, 0], [1, 5, 0]], [0, 5, 0])
    expect(r.w.faults).toBe(0)
    expect(r.w.activeCount).toBe(0)
    expect(r.inverted).toBe(0)
  })
})

describe('表示面', () => {
  it('等値面に載り、閉じていて、法線は外を向く', () => {
    const s = buildSurface(ELBOW, LOOK.faceParams.high)
    const f = new Float64Array(4), edges = new Map<string, number>()
    for (let i = 0; i < s.pos.length; i += 3) {
      field(ELBOW, s.pos[i]!, s.pos[i + 1]!, s.pos[i + 2]!, f)
      expect(Math.abs(f[0]! - ISO)).toBeLessThan(1e-3)
    }
    for (let i = 0; i < s.index.length; i += 3) for (let e = 0; e < 3; e++) {
      const a = s.index[i + e]!, b = s.index[i + ((e + 1) % 3)]!
      edges.set(`${a},${b}`, (edges.get(`${a},${b}`) ?? 0) + 1)
    }
    for (const [k, n] of edges) { expect(n).toBe(1); expect(edges.has(k.split(',').reverse().join())).toBe(true) }
  })
  it('回転と平行移動を正確に再現する', () => {
    const b = new SoftBody(1, ELBOW, 0), s = buildSurface(ELBOW, LOOK.faceParams.low), k = new Skin(b, s, 't')
    b.setPose([2, 5, 1], [0, Math.SQRT1_2, 0, Math.SQRT1_2])
    const p = new Float32Array(s.pos.length), n = new Float32Array(s.pos.length)
    k.update(1, 1, p, n)
    for (let i = 0; i < p.length; i += 3) {
      const x = s.pos[i]! - b.pivot[0], y = s.pos[i + 1]! - b.pivot[1], z = s.pos[i + 2]! - b.pivot[2]
      expect(p[i]!).toBeCloseTo(z + 2, 3); expect(p[i + 1]!).toBeCloseTo(y + 5, 3); expect(p[i + 2]!).toBeCloseTo(-x + 1, 3)
      expect(n[i]!).toBeCloseTo(s.nor[i + 2]!, 2)
    }
  })
  it('切断した断片は、位置と速度を親からそのまま受け継ぐ', () => {
    const r = drop(2.5, 0.52)
    const f = SoftBody.cutFrom(r.e, 60, [[1, 2, 1], [2, 2, 1]])
    let speed = 0
    for (let i = 0; i < f.n; i++) {
      const j = r.e.nodeAt(Math.round(f.X[i * 3]! * 3), Math.round(f.X[i * 3 + 1]! * 3), Math.round(f.X[i * 3 + 2]! * 3))
      for (let a = 0; a < 3; a++) { expect(f.x[i * 3 + a]).toBe(r.e.x[j * 3 + a]); expect(f.v[i * 3 + a]).toBe(r.e.v[j * 3 + a]); speed += Math.abs(f.v[i * 3 + a]!) }
    }
    expect(speed).toBeGreaterThan(1)
    const s = buildSurface(f.cells, LOOK.faceParams.low, r.e.cells)
    const q = new Float64Array(4)
    // 切り口は最初は平ら、それ以外は親の表面の上
    for (let i = 0; i < s.startPos!.length; i += 3) {
      field(r.e.cells, s.startPos![i]!, s.startPos![i + 1]!, s.startPos![i + 2]!, q)
      expect(q[0]! > ISO - 2e-3).toBe(true)
    }
  })
})

describe('着地の先読み', () => {
  const CASES: [string, V3[][], V3[], V3, number][] = [
    ['片側着地', [RED], ELBOW, [1, 2, 1], 2.5],
    ['低い位置', [RED], ELBOW, [1, 2, 1], 0.4],
    ['床', [], [[1, 0, 1], [1, 1, 1], [2, 1, 1]], [1, 1, 1], 2.5],
    ['奥の角', [[[0, 0, 0], [1, 0, 0]], [[0, 0, 1], [1, 0, 1]], [[3, 0, 1]], [[0, 0, 2], [1, 0, 2]], [[2, 0, 2], [3, 0, 2]]], [[2, 0, 0], [3, 0, 0], [2, 0, 1], [2, 1, 0]], [2, 0, 0], 2.5],
  ]
  for (const [name, base, cells, pivot, gap] of CASES) it(`${name}: 実際の接触と時刻・強さがそろう`, () => {
    const w = new World()
    base.forEach((c, i) => w.add(new SoftBody(i + 1, c, 1)))
    for (let i = 0; i < 240; i++) w.step()
    w.drain()
    const e = w.add(new SoftBody(50, cells, 0, pivot))
    e.setPose([e.pivot[0], e.pivot[1] + gap, e.pivot[2]], [0, 0, 0, 1])
    e.drop(e.pivot[1])
    const told = [], real: Contact[] = []
    for (let i = 0; i < 90; i++) {
      told.push(...w.soon(0.06)); w.step()
      real.push(...w.drain().filter(c => c.phase === 'begin' && c.pair[0] === 50))
    }
    expect(told).toHaveLength(1)
    const p = told[0]!.contact, main = real.reduce((a, b) => (strength(b.approach, b.mass, b.area) > strength(a.approach, a.mass, a.area) ? b : a))
    expect(p.pair).toEqual(main.pair)
    expect(Math.abs(p.timeSec - main.timeSec)).toBeLessThan(0.012)
    const a = strength(p.approach, p.mass, p.area), b = strength(main.approach, main.mass, main.area)
    expect(a / b).toBeGreaterThan(0.8); expect(a / b).toBeLessThan(1.25)
  })
  it('支えと一緒に落ちるときは予約しない', () => {
    const w = new World()
    const lo = w.add(new SoftBody(1, [[1, 1, 1]], 1)), hi = w.add(new SoftBody(2, [[1, 2, 1]], 2))
    lo.drop(lo.pivot[1] - 1); hi.drop(hi.pivot[1] - 1)
    const told = []
    for (let i = 0; i < 60; i++) { told.push(...w.soon(0.06)); w.step() }
    expect(told.map(t => t.body)).toEqual([1])
  })
})

