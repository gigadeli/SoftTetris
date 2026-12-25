import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Stage } from '../src/app/stage'
import { fallTicks, Game } from '../src/game/game'
import { ROTATIONS, type ShapeName } from '../src/game/shapes'
import type { V3 } from '../src/game/types'
import type { SoftBody } from '../src/physics/body'
import { buildSurface } from '../src/physics/shape'
import { Skin } from '../src/physics/skin'
import type { Contact } from '../src/physics/world'
import { curve, density, Melt, type Pour } from '../src/render/melt'
import type { JellyRenderer } from '../src/render/renderer'
import { LOOK, MELT, QUALITY, RULES } from '../src/tuning'

type Case = { id: string; layers: string[][]; shape: ShapeName; local: V3[]; originXZ: [number, number]; expected: { landingY: number; clearWaves: number[][]; remaining: V3[] } }
const cases = (JSON.parse(readFileSync(new URL('../handoff/cases.json', import.meta.url), 'utf8')) as { drops: Case[] }).drops
const key = (a: readonly V3[]): string => a.map(v => v.join()).sort().join(' ')

/** 固定例を本番と同じ順で進める。描画へ渡る呼び出しだけを記録する */
function play(id: string) {
  const c = cases.find(q => q.id === id)!, g = new Game(3), pours: Pour[] = [], calls: string[] = []
  const view = new Proxy({}, { get: (_, n: string) => (a: unknown) => { calls.push(n); if (n === 'pour') pours.push(a as Pour) } }) as unknown as JellyRenderer
  const s = new Stage(view), log: { at: number; k: Contact }[] = []
  c.layers.forEach((L, y) => L.forEach((row, z) => { for (let x = 0; x < 4; x++) if (row[x] === '#') {
    const cells: V3[] = [[x, y, z]]; if (row[x + 1] === '#') cells.push([++x, y, z])
    const b = g.board.add(cells, y % 6); s.place(b.id, b.cells, b.color)
  } }))
  const goal = key(c.local.map(v => [v[0] + c.originXZ[0], v[1] + c.expected.landingY, v[2] + c.originXZ[1]]))
  const back = g.drain()
  let last: ReturnType<Game['drain']> = []
  find: for (const mat of ROTATIONS) for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) {
    g.hold(c.shape, 0, { mat, x, z }); last = g.drain()
    const t = g.target()
    if (t && key(t.cells) === goal) break find
  }
  for (const e of [...back, ...last]) s.handle(e, g)
  const t = {
    c, g, s, pours, calls, log, clears: [] as number[], refalls: [] as number[], far: 0,
    tick(): void {
      g.tick()
      for (const e of g.drain()) { s.handle(e, g); if (e.type === 'clear') t.clears.push(g.tickCount); if (e.type === 'refall') { t.refalls.push(g.tickCount); t.far = Math.max(...e.wave.fragments.map(f => f.drop)) } }
      s.follow(g.piece)
      for (let i = 0; i < 2; i++) for (const k of s.step()) log.push({ at: g.tickCount, k })
    },
    until(f: () => boolean, max = 600): void { while (!f()) { if (!max--) throw new Error(`${id} が終わらない`); t.tick() } },
  }
  t.until(() => g.tickCount > 60); g.release(false)
  return t
}
const pour = (p: Pour, quality: 'high' | 'medium' | 'low' = 'high'): Melt => new Melt(p, LOOK.faceParams[QUALITY[quality].mesh], QUALITY[quality].fineMelt, [0.5, 0.866], { ...QUALITY[quality] }, (body: SoftBody, parent) => {
  const surf = buildSurface(body.cells, LOOK.faceParams[QUALITY[quality].mesh], parent)
  return { surf, skin: new Skin(body, surf, `${quality}/${body.cells.join(';')}/${parent?.join(';')}`) }
})

describe('溶ける形', () => {
  it('厚みは指示の時刻を通り、逆戻りしない', () => {
    const f = curve(MELT.level)
    for (const [t, h] of [[0, 1], [5, 0.95], [15, 0.55], [24, 0.12]] as const) expect(f(t)).toBeCloseTo(h, 5)
    expect(f(27)).toBeLessThan(0.06)
    for (let t = 0; t < 36; t += 0.1) { expect(f(t + 0.1)).toBeLessThanOrEqual(f(t) + 1e-9); expect(density(t + 0.1)).toBeGreaterThanOrEqual(density(t) - 1e-9) }
  })

  for (const id of ['rear-corner', 'two-at-once', 'cascade'] as const) for (const quality of ['high', 'low'] as const) it(`${id} ${quality}: 接触した形から始まり、箱・床・垂れの範囲を出ない`, () => {
    const t = play(id)
    t.until(() => t.pours.length > 0)
    const p = t.pours[0]!, m = pour(p, quality)
    // 始まりは、消える直前の面そのもの
    m.update(0)
    for (const f of m.films) {
      let far = 0
      for (let k = 0; k < f.P.length; k++) far = Math.max(far, Math.abs(f.mesh.pos[k]! - f.P[k]!))
      expect(far).toBeLessThan(0.03)
    }
    let threads = 0, before = m.films.map(f => f.mesh.pos.slice()), jump = 0
    for (let s = 1; s <= MELT.end * 4; s++) {
      m.update(s / 4)
      for (const [n, f] of m.films.entries()) {
        const { sheet: S } = f
        for (const [mesh, film] of [[f.mesh, true], [f.drops, false]] as const) {
          if (!mesh || !mesh.shown) continue
          for (let v = 0; v < mesh.wet.length; v++) {
            if (film && mesh.wet[v]! < 0) continue
            const x = mesh.pos[v * 3]!, y = mesh.pos[v * 3 + 1]!, z = mesh.pos[v * 3 + 2]!
            if (!film && x === 0 && y === 0 && z === 0) continue       // 隠した部品
            if (!Number.isFinite(x + y + z + mesh.nor[v * 3]! + mesh.nor[v * 3 + 1]! + mesh.nor[v * 3 + 2]!)) throw new Error(`数値が壊れた t=${s / 4}`)
            // 箱の壁より外、床より下へは漏れない(面の揺れぶんの余裕だけ見る)
            if (Math.min(x, z) < -0.03 || Math.max(x, z) > 4.03 || y < -0.03) throw new Error(`漏れた ${film} t=${s / 4} ${[x, y, z].map(q => q.toFixed(3))}`)
            if (film && y < S.y0 - MELT.droop - 0.06) throw new Error(`垂れすぎ t=${s / 4} ${y - S.y0}`)
          }
        }
        // 退くふちが通り過ぎる前は、面が飛ばない。1/4 tick で動く距離を見る
        if (s / 4 < MELT.dry[0]) for (let k = 0; k < f.mesh.pos.length; k++) if (f.mesh.wet[Math.floor(k / 3)]! > 0) jump = Math.max(jump, Math.abs(f.mesh.pos[k]! - before[n]![k]!))
      }
      before = m.films.map(f => f.mesh.pos.slice())
    }
    expect(jump).toBeLessThan(0.05)
    for (const s of m.sheets) threads += s.strands.length
    expect(threads).toBeLessThanOrEqual(QUALITY[quality].strings)
    // 上に塊がなければ糸はなく、あれば上下につながる
    if (id === 'two-at-once') expect(threads).toBe(0); else expect(threads).toBeGreaterThan(0)
  })

  it('二層が同時に消えるときは一枚の液として溶ける', () => {
    const t = play('two-at-once'); t.until(() => t.pours.length > 0)
    const m = pour(t.pours[0]!)
    expect(m.sheets.length).toBe(1)
    expect([m.sheets[0]!.y0, m.sheets[0]!.y1]).toEqual([0, 2])
  })

  it('糸は切れるまで塊の底と液面をつなぎ、切れると上端が先に離れる', () => {
    const t = play('rear-corner'); t.until(() => t.pours.length > 0)
    const m = pour(t.pours[0]!), S = m.sheets[0]!, s = S.strands[0]!, f = m.films.find(q => q.strands.includes(s))!
    const span = (at: number): [number, number, number] => {
      m.update(at)
      const n = f.drops!.pos.subarray(0, 21 * 14 * 3), o = S.at(s.ix, s.iz)
      let lo = 9, hi = -9
      for (let v = 1; v < n.length; v += 3) { lo = Math.min(lo, n[v]!); hi = Math.max(hi, n[v]!) }
      return [lo, hi, S.y0 + S.bot[o]! * 0.4 + S.thick[o]!]
    }
    for (const at of [6, 12, 18, 23]) { const [lo, hi, film] = span(at); expect(hi).toBeGreaterThanOrEqual(S.y1); expect(lo).toBeLessThan(film) }
    const [lo, hi] = span(s.snap + 2)
    expect(hi).toBeLessThan(S.y1 - 0.1)
    expect(lo).toBeLessThan(0.1)
  })
})

describe('溶けている間の支えと再落下', () => {
  for (const id of ['rear-corner', 'cascade'] as const) it(`${id}: 上は沈まず浮かず、27 tick で一度だけ落ち始める`, () => {
    const t = play(id)
    t.until(() => t.clears.length > 0)
    const p = t.pours[0]!, over = p.left.filter(l => l.cells.some(c => c[1] === Math.max(...p.gone.flatMap(g => g.cells.map(q => q[1]))) + 1))
    expect(over.length).toBeGreaterThan(0)
    const y0 = over.map(l => l.body.pos[1])
    let low = 0, high = 0
    const ghosts = new Set(p.gone.map(g => g.body.id))
    while (!t.refalls.length) {
      t.tick()
      if (t.refalls.length) break
      over.forEach((l, i) => { const lowest = l.body.pos[1] - y0[i]!; low = Math.min(low, lowest); high = Math.max(high, lowest) })
    }
    expect(t.refalls[0]! - t.clears[0]!).toBe(RULES.squeezeTicks)
    expect(low).toBeGreaterThan(-0.02); expect(high).toBeLessThan(0.02)
    // 支えは落下と同じ刻みに消えている
    for (const q of ghosts) expect(t.s.world.bodies.has(q)).toBe(false)
    const from = t.g.tickCount, ids = new Set(over.map(l => l.body.id))
    t.until(() => t.g.phase === 'impact')
    const drop = t.g.tickCount - from
    expect(drop).toBe(fallTicks(t.far))
    for (let i = 0; i < 5; i++) t.tick()
    // 溶けている層は、音・くぼみの元になる接触を一度も出さない
    expect(t.log.filter(l => l.k.pair.some(q => typeof q === 'number' && ghosts.has(q)))).toEqual([])
    const hits = t.log.filter(l => l.at >= from && l.k.phase === 'begin' && l.k.approach > 3 && l.k.pair.some(q => typeof q === 'number' && ids.has(q)))
    expect(hits.length).toBeGreaterThan(0)
    // 二重に着地しない
    expect(Math.max(...hits.map(h => h.at)) - Math.min(...hits.map(h => h.at))).toBeLessThanOrEqual(2)
  })

  it('刻みを進めなければ溶けるのも止まり、36 tick で片付く', () => {
    const t = play('rear-corner'); t.until(() => t.pours.length > 0)
    const p = t.pours[0]!, m = pour(p)
    for (let i = 0; i < 10; i++) t.tick()
    const s = p.steps
    m.update((s * RULES.tickHz) / 120); const a = m.films[0]!.mesh.pos.slice()
    m.update((p.steps * RULES.tickHz) / 120)
    expect(p.steps).toBe(s); expect(m.films[0]!.mesh.pos).toEqual(a)
    const n = t.calls.filter(c => c === 'dry').length
    t.until(() => t.calls.filter(c => c === 'dry').length > n)
    expect(t.g.tickCount - t.clears[0]!).toBe(MELT.end - 1)
  })

  for (const c of cases) it(`${c.id}: 溶ける回数と残りの盤面が基準どおり`, () => {
    const t = play(c.id)
    t.until(() => t.g.phase === 'supply')
    expect(t.pours.length).toBe(c.expected.clearWaves.length)
    expect(key(t.g.board.cells())).toBe(key(c.expected.remaining))
    expect(t.s.world.bodies.size).toBe(t.g.board.blobs.size)
  })

  it('溶けている途中でやり直しても、支えの体を残さない', () => {
    const t = play('cascade'); t.until(() => t.pours.length > 0)
    for (let i = 0; i < 12; i++) t.tick()
    t.s.reset()
    expect(t.s.world.bodies.size).toBe(0)
    for (let i = 0; i < 100; i++) expect(t.s.step()).toEqual([])
  })
})

it('消去の予告は、着地してから消えるまでの間だけ、残り時間と層数を返す', () => {
  const t = play('two-at-once')
  expect(t.g.upcoming).toBeNull()
  t.until(() => t.g.phase === 'impact')
  expect(t.g.upcoming).toEqual({ ticks: RULES.impactWait, layers: 2 })
  const at = t.g.tickCount + t.g.upcoming!.ticks
  t.until(() => t.clears.length > 0)
  expect(t.clears[0]).toBe(at)
  expect(t.g.upcoming).toBeNull()
})
