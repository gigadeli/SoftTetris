import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Stage } from '../src/app/stage'
import { colOf, rowOf, setWide, SIZE, type V3, type Wide } from '../src/game/types'
import { pairs, solver } from '../src/physics/solve'
import type { JellyRenderer } from '../src/render/renderer'
import { PHYS } from '../src/tuning'

const bytes = readFileSync(new URL('../src/physics/solve.wasm', import.meta.url)), substeps = PHYS.substeps
afterEach(() => { solver.on = false; setWide(4); PHYS.substeps = substeps })

/** 積んだ塊の上へ棒を落とし、途中で一つを取り除く。毎刻みの粒子と接点を、丸めずにつなげて返す */
function run(wide: Wide, steps: number): Float64Array {
  setWide(wide)
  const s = new Stage(new Proxy({}, { get: () => () => {} }) as unknown as JellyRenderer), out: number[] = []
  let id = 1
  for (let y = 0; y < 2; y++) for (let c = 0; c < wide * wide; c += 2) {
    const at: V3 = [colOf(c), y, rowOf(c)], cells: V3[] = [at]
    if ((c + y) % 3 === 0) continue
    if (at[0] + 1 < SIZE[0]) cells.push([at[0] + 1, y, at[2]])
    s.place(id++, cells, c % 6)
  }
  s.world.wakeAll()
  const b = s.world.bodies.get(3)!
  for (let i = 0; i < b.n; i++) b.v[i * 3 + 1] = 5   // 跳ね上げて、落ちて当たるところまで通す
  for (let k = 0; k < steps; k++) {
    if (k === steps >> 1) { s.world.bodies.delete(1); s.world.wakeAll() }
    s.world.step()
    if (k % 5 === 0 || k === steps - 1) for (const o of s.world.bodies.values()) out.push(o.asleep ? 1 : 0, ...o.x, ...o.v)
  }
  return Float64Array.from(out)
}

describe('速い計算', () => {
  it.each([[4, 6], [5, 4], [7, 6]] as const)('%i×の箱(小刻み %i 回)で、ふつうの計算と末尾の桁まで一致する', async (wide, n) => {
    PHYS.substeps = n
    const slow = run(wide, 120)
    await solver.load(bytes); expect(solver.on).toBe(true)
    const fast = run(wide, 120)
    expect(fast.length).toBe(slow.length); expect(slow.every(Number.isFinite)).toBe(true)
    expect(Buffer.compare(Buffer.from(fast.buffer), Buffer.from(slow.buffer))).toBe(0)
  }, 30000)
  it('組にしたあとも、粒子を共有するものどうしの前後は変わらない', () => {
    let r = 7; const rnd = (n: number): number => (r = (r * 48271) % 2147483647) % n
    for (const each of [2, 8]) for (let t = 0; t < 20; t++) {
      const n = 40, m = 60, nodes = new Int32Array(m * each)
      for (let i = 0; i < m; i++) { const s = new Set<number>(); while (s.size < each) s.add(rnd(n)); nodes.set([...s], i * each) }
      const out = pairs(nodes, each, n), of = (i: number): number[] => [...nodes.slice(i * each, i * each + each)], at = new Map<number, number>()
      expect(out.length % 2).toBe(0)
      for (let k = 0; k < out.length; k += 2) { const a = out[k]!, b = out[k + 1]!; at.set(a, k); at.set(b, k); if (a !== b) expect(of(a).some(v => of(b).includes(v))).toBe(false) }
      expect(at.size).toBe(m)
      for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) if (of(i).some(v => of(j).includes(v))) expect(at.get(i)!).toBeLessThan(at.get(j)!)
    }
  })
  it('読み込めない端末では、ふつうの計算のまま続ける', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await solver.load(new Uint8Array([1, 2, 3])); expect(solver.on).toBe(false); expect(warn).toHaveBeenCalledOnce(); warn.mockRestore()
    expect(run(4, 10).every(Number.isFinite)).toBe(true)
  })
})
