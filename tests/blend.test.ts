import { describe, expect, it, vi } from 'vitest'
import type { V3 } from '../src/game/types'
import { SoftBody } from '../src/physics/body'
import { Bonds } from '../src/physics/bonds'
import { World } from '../src/physics/world'
import { Blend, resample } from '../src/render/blend'

type Shown = { used: boolean; frozen: boolean; s: Uint8Array | null } | null
/** 16個を敷き詰めて sec 秒なじませ、色の地図を作る */
function floor(sec: number, res = 12) {
  const w = new World(), bonds = new Bonds(), blend = new Blend(res, true)
  for (let i = 0; i < 16; i++) w.add(new SoftBody(i + 1, [[i % 4, 0, i >> 2]], (i * 5) % 6))
  let now = 1000
  const m = {
    w, bonds, blend, shown: () => (blend as unknown as { shown: Shown[] }).shown, used: () => m.shown().filter(c => c?.used).length,
    run(t: number): void { for (let i = 0; i < Math.round(t * 120); i++) { w.step(); bonds.step(w.bodies.values(), w.time) } },
    /** 描画を n 回。時計は1回に16 ms、塗るたびに少し進む */
    draw(n: number, still = false): void { const s = vi.spyOn(performance, 'now').mockImplementation(() => (now += 0.5)); for (let i = 0; i < n; i++) { now += 16; blend.sync(bonds, w.bodies.values(), still) } s.mockRestore() },
    /** 地図の中の、1マスぶんの平均の色 */
    colour(i: number, n: number): number[] {
      const d = blend.scatter.image.data as Uint8Array, W = blend.scatter.image.width, H = blend.scatter.image.height, out: number[] = []
      for (const half of [0, 1]) for (let c = 0; c < 3; c++) { let s = 0, k = 0; for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n / 2; x++) { s += d[((((i >> 2) * n + z) * H + y) * W + (i % 4) * n + x + (half * n) / 2 | 0) * 4 + c]!; k++ } out.push(s / k) }
      return out
    },
  }
  m.run(sec)
  return m
}
const gap = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)))

describe('混ざった色の地図', () => {
  it('溶け始めた層の色は、画質を何度替えても、場所ごとに保たれる', () => {
    const m = floor(10); m.draw(80)
    expect(m.used()).toBe(16)
    const was = Array.from({ length: 16 }, (_, i) => m.colour(i, 12))
    m.blend.freeze([...m.w.bodies.values()].map(b => b.restCells()[0]!) as V3[])
    for (const [res, veins] of [[8, false], [12, true], [8, false], [12, true]] as const) {
      m.blend.setQuality(res, veins); m.draw(2)
      expect(m.used()).toBe(16)
      for (let i = 0; i < 16; i++) expect(gap(m.colour(i, res), was[i]!), `${res} マス${i}`).toBeLessThan(6)
    }
    // 液膜へ渡し終えたら片付く
    m.blend.thaw()
    expect(m.shown().every(c => !c?.frozen)).toBe(true)
    for (let i = 0; i < 16; i++) expect(m.colour(i, 12)).toEqual([0, 0, 0, 0, 0, 0])
  })
  it('遊びが止まっている間は、塗り残しがあっても見せた色のまま待ち、再開で追いつく', () => {
    const m = floor(2); m.draw(1)
    const first = m.used(), data = (m.blend.scatter.image.data as Uint8Array).slice(), sent = m.blend.scatter.version
    expect(first).toBeLessThan(16)
    m.draw(40, true)
    expect(m.used()).toBe(first); expect(m.blend.scatter.image.data).toEqual(data); expect(m.blend.scatter.version).toBe(sent)
    m.draw(40); expect(m.used()).toBe(16)
  })
  it('細かさを写し直しても、一様な色は変わらず、傾きは保たれる', () => {
    const flat = new Uint8Array(12 ** 3 * 4).fill(77)
    expect([...new Set(resample(flat, 12, 8))]).toEqual([77])
    const ramp = new Uint8Array(12 ** 3 * 4).map((_, i) => ((i >> 2) % 12) * 20), out = resample(ramp, 12, 8)
    for (let x = 1; x < 8; x++) expect(out[x * 4]!).toBeGreaterThan(out[x * 4 - 4]!)
  })
})
