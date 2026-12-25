import { describe, expect, it } from 'vitest'
import { TOY, type ToyCase } from '../src/app/toy'
import { SoftBody } from '../src/physics/body'
import { World } from '../src/physics/world'
import { Dents, MAX_DENTS, sinkAt } from '../src/render/dents'
import { LOOK } from '../src/tuning'

type V = [number, number, number]
/** 検証場面をひとつ落とし、表示と同じ60 Hzでくぼみを進める */
function drop(kind: ToyCase, each: (ms: number, d: Dents, w: World) => void, view = true): number[] {
  const s = TOY[kind], w = new World(), d = new Dents(), log: number[] = []
  s.base.forEach((q, n) => w.add(new SoftBody(n + 1, q.cells, q.color)))
  for (let n = 0; n < 240; n++) w.step()
  w.drain()
  const e = w.add(new SoftBody(9, s.cells, 0, s.pivot))
  e.setPose([e.pivot[0], e.pivot[1] + s.gap, e.pivot[2]], [0, 0, 0, 1]); e.drop(e.pivot[1])
  let hit = -1
  for (let n = 0; n < 420; n++) {
    w.step()
    const c = w.drain()
    for (const k of c) log.push(k.id, ...k.point, ...k.normal, k.area, k.approach, k.compression)
    if (hit < 0 && c.some(k => k.pair[0] === 9)) hit = n
    if (!view) continue
    d.feel(c)
    if (n % 2) { d.update(1 / 60, w.bodies.values()); if (hit >= 0) each((n - hit) / 0.12, d, w) }
  }
  return log
}
/** 箱の中の格子点 */
function* grid(step: number, top = 5): Generator<V> {
  for (let x = 0; x <= 4; x += step) for (let y = 0; y <= top; y += step) for (let z = 0; z <= 4; z += step) yield [x, y, z]
}

describe('受けのくぼみ', () => {
  it('足の真下が深く沈み、静まると載っている分だけ残る', () => {
    let peak = 0, at = 0, rest = 1
    drop('normal', (ms, d) => {
      const deep = 1 - sinkAt(d, [1.5, 1, 1.5])[1]
      if (deep > peak) { peak = deep; at = ms }
      rest = deep
    })
    expect(peak).toBeGreaterThan(0.16); expect(peak).toBeLessThanOrEqual(LOOK.dentMax + 1e-6)
    expect(at).toBeGreaterThan(30); expect(at).toBeLessThan(110)
    expect(rest).toBeCloseTo(LOOK.dentRest, 2)
  })

  it.each(['normal', 'low', 'corner', 'floor'] as const)('%s: 裏返らず、床と壁を抜けない', kind => {
    let least = 1, low = 0, out = 0, n = 0
    drop(kind, (ms, d) => {
      if (n++ % 6 || ms > 300 || !d.count) return
      const h = 1e-4
      for (const p of grid(0.4, 4)) {
        const a = sinkAt(d, p), J = [0, 1, 2].map(k => { const q: V = [...p]; q[k]! += h; const b = sinkAt(d, q); return [0, 1, 2].map(i => (b[i]! - a[i]!) / h) }) as [V, V, V]
        const [[A, B, C], [D, E, F], [G, H, I]] = J
        least = Math.min(least, A * (E * I - F * H) - B * (D * I - F * G) + C * (D * H - E * G), E)
        low = Math.min(low, a[1]); out = Math.max(out, -a[0], a[0] - 4, -a[2], a[2] - 4)
      }
    })
    expect(least).toBeGreaterThan(0.3); expect(low).toBeGreaterThan(-1e-9); expect(out).toBeLessThan(1e-6)
  })

  it('支えが上限より多くても、順位の入れ替わりで沈みが飛ばない', () => {
    const d = new Dents(), bodies: SoftBody[] = []
    // 16列に3段。支えの組は32で上限を超える
    for (let y = 0, id = 1; y < 3; y++) for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) bodies.push(new SoftBody(id++, [[x, y, z]], 0))
    for (let i = 0; i < 60; i++) d.update(1 / 60, bodies)
    expect(d.count).toBe(MAX_DENTS)
    let last = [...grid(0.5, 3)].map(p => sinkAt(d, p)[1]), jump = 0
    for (let i = 0; i < 40; i++) {
      // 選に漏れていた組が押され、順位の先頭へ上がる
      d.feel([{ id: 1, pair: [48, 32], phase: 'persist', point: [3.5, 2, 3.5], normal: [0, 1, 0], area: 1, approach: 0, compression: 0.1 * i / 40 } as never])
      d.update(1 / 240, bodies)
      const now = [...grid(0.5, 3)].map(p => sinkAt(d, p)[1])
      now.forEach((v, k) => { jump = Math.max(jump, Math.abs(v - last[k]!)) })
      last = now
    }
    expect(sinkAt(d, [3.5, 2, 3.5])[1]).toBeLessThan(1.96)
    expect(jump).toBeLessThan(0.012)
  })

  it('音の入力になる接触の記録は、くぼみの有無で1つも変わらない', () => {
    const on = drop('normal', () => {}), off = drop('normal', () => {}, false)
    expect(on.length).toBeGreaterThan(500); expect(on).toEqual(off)
  })
})
