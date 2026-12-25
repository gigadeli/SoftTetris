import { describe, expect, it } from 'vitest'
import { fallTicks } from '../src/game/game'
import type { V3 } from '../src/game/types'
import type { SoftBody } from '../src/physics/body'
import { buildSurface } from '../src/physics/shape'
import { Skin } from '../src/physics/skin'
import { curve, density, Draft, FILM_END, Melt, type Few, type MeltMesh, type Plan, type Pour } from '../src/render/melt'
import { LOOK, MELT, QUALITY, RULES, type QualityName } from '../src/tuning'
import { cases, key, play, type Play } from './scene'

/** 1段目と3段目が同時に消え、間の2段目が残る。1手では作れず、連鎖の途中でだけ起こりうる */
const between = { id: '間に残る層', layers: [['####', '####', '####', '####'], ['..##', '####', '####', '####'], ['####', '####', '####', '####'], ['....', '.#..', '....', '...#']] }
const EYE = [0.5, 0.866] as const
const pour = (p: Pour, quality: QualityName = 'high', ready?: Draft): Melt => new Melt(p, LOOK.faceParams[QUALITY[quality].mesh], QUALITY[quality].fineMelt, EYE, { ...QUALITY[quality] }, (body: SoftBody, parent) => {
  const surf = buildSurface(body.cells, LOOK.faceParams[QUALITY[quality].mesh], parent)
  return { surf, skin: new Skin(body, surf, `${quality}/${body.cells.join(';')}/${parent?.join(';')}`) }
}, ready)

/** 何波目かの消去まで進め、溶ける形と、着地か再落下のときに渡された下ごしらえを返す */
function wave(of: string | typeof between, n: number): { t: Play; p: Pour; plan: Play['plans'][number] } {
  const t = play(of)
  t.until(() => t.pours.length === n)
  return { t, p: t.pours[n - 1]!, plan: t.plans[n - 1]! }
}

/** 実際に描かれる面積。膜は画面と同じく、ぬれていない側を三角形の途中で切り落とす */
function area({ pos, wet, index, shown }: MeltMesh, from = 0, to = index.length): number {
  let sum = 0
  if (!shown) return 0
  for (let i = from; i < to; i += 3) {
    const poly: number[] = []
    for (let e = 0; e < 3; e++) {
      const a = index[i + e]!, b = index[i + ((e + 1) % 3)]!, u = wet[a]!, v = wet[b]!
      if (u >= 0) poly.push(pos[a * 3]!, pos[a * 3 + 1]!, pos[a * 3 + 2]!)
      if (u >= 0 !== v >= 0) for (let k = 0; k < 3; k++) poly.push(pos[a * 3 + k]! + ((pos[b * 3 + k]! - pos[a * 3 + k]!) * u) / (u - v))
    }
    for (let k = 6; k < poly.length; k += 3) {
      const [x, y, z] = [0, 1, 2].map(q => poly[k - 3 + q]! - poly[q]!) as [number, number, number], [X, Y, Z] = [0, 1, 2].map(q => poly[k + q]! - poly[q]!) as [number, number, number]
      sum += Math.hypot(y * Z - z * Y, z * X - x * Z, x * Y - y * X) / 2
    }
  }
  return sum
}
const RING = 21 * 14, TRIS = 20 * 14 * 6
/** 糸としずくを一つずつ、描かれている面積と範囲で返す */
function parts(m: Melt) {
  return m.films.flatMap(f => [...f.strands.map(strand => ({ strand })), ...f.beads.map(bead => ({ bead })), ...f.drips.map(drip => ({ drip }))].map((what, i) => {
    const d = f.drops!, v = d.pos.subarray(i * RING * 3, (i + 1) * RING * 3), axis = (k: number) => { let lo = 1e9, hi = -1e9; for (let q = k; q < v.length; q += 3) { lo = Math.min(lo, v[q]!); hi = Math.max(hi, v[q]!) } return [lo, hi] as const }
    const size = area(d, i * TRIS, (i + 1) * TRIS)
    return { ...what as { strand?: typeof f.strands[number]; bead?: typeof f.beads[number]; drip?: typeof f.drips[number] }, sheet: f.sheet, size, x: axis(0), y: axis(1), z: axis(2) }
  }))
}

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
        // ふちが薄くなり始める前は、面が飛ばない。1/4 tick で動く距離を見る。その先は面積で見る
        if (s / 4 < MELT.film[0][0]) for (let k = 0; k < f.mesh.pos.length; k++) if (f.mesh.wet[Math.floor(k / 3)]! > 0) jump = Math.max(jump, Math.abs(f.mesh.pos[k]! - before[n]![k]!))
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

  for (const [of, n] of [['rear-corner', 1], ['two-at-once', 1], ['cascade', 1], ['cascade', 2], [between, 1]] as const) for (const quality of ['high', 'low'] as const) {
    const name = typeof of === 'string' ? of : of.id
    it(`${name} ${n}波目 ${quality}: 膜は少しずつ退いてしずくに引き継がれ、何も残らない`, () => {
      const { t, p } = wave(of, n), m = pour(p, quality), q = QUALITY[quality]
      expect(t.clears.length).toBe(n)
      if (of === between) expect(m.sheets.map(s => [s.y0, s.y1]).sort()).toEqual([[0, 1], [2, 3]])
      const total = (k: 'strands' | 'beads' | 'drips' | 'loose') => m.sheets.reduce((s, f) => s + (k === 'loose' ? f.loose : f[k].length), 0)
      expect(total('strands')).toBeLessThanOrEqual(q.strings); expect(total('beads')).toBeLessThanOrEqual(q.beads)
      expect(total('drips')).toBeLessThanOrEqual(q.drips); expect(total('loose')).toBeLessThanOrEqual(q.loose)
      // 離れた2枚でも、片方だけがしずくを使い切らない
      for (const s of m.sheets) expect(s.beads.length).toBeGreaterThan(0)
      const film = () => m.films.reduce((s, f) => s + area(f.mesh), 0)
      m.update(18)
      const full = film(), seen = new Map<unknown, number>()
      let last = full, steep = 0
      for (let at = 18; at < MELT.end; at += 0.25) {
        m.update(at)
        const now = film(), all = parts(m)
        // 1 tick で消えるのは膜の2割ほどまで。増えもしない
        steep = Math.max(steep, (last - now) / full); expect(now).toBeLessThan(last + full * 0.01); last = now
        for (const b of all) {
          if (b.size > 1e-4) seen.set(b.strand ?? b.bead ?? b.drip, at)
          // しずくは生まれてから消えるまで途切れない
          if (b.bead && at > b.bead.from + 0.5 && at < b.bead.gone - 1.2) expect(b.size, `しずくが見えない t=${at}`).toBeGreaterThan(0.02 * (b.bead.r / MELT.bead) ** 2)
          if (!b.strand || b.size < 1e-4) continue
          // 糸の下端は、膜の表・残ったしずく・ぶら下がる雫のどれかにつながっている
          const { strand: s, sheet: S } = b, o = S.at(s.ix, s.iz), foot = b.y[0]
          const on = S.wet[o]! > 0 && foot < S.y0 + S.bot[o]! * 0.4 + S.thick[o]! + 1e-3
          const held = all.some(d => d.size > 1e-4 && (s.hang ? d.drip === s.hang : !!d.bead && d.sheet === S) && d.x[0] - 0.02 < b.x[1] && d.x[1] + 0.02 > b.x[0] && d.z[0] - 0.02 < b.z[1] && d.z[1] + 0.02 > b.z[0] && foot < d.y[1] + 0.03 && b.y[1] > d.y[0])
          expect(on || held, `糸の下端が浮いた t=${at} ${foot}`).toBe(true)
          if (at < s.snap - 0.3) expect(b.y[1]).toBeGreaterThanOrEqual(S.y1)
          else if (at > s.snap + 2) expect(b.y[1]).toBeLessThan(S.y1 - 0.1)
        }
        // 膜が退ききっても、支えの上にはしずくが残っている
        if (at >= FILM_END && at < 31) expect(all.filter(b => b.bead && b.size > 0.01).length).toBeGreaterThan(0)
      }
      expect(steep * 4).toBeLessThan(0.22)
      expect(last).toBe(0)
      // 糸・しずく・雫のすべてが一度は現れ、終わりには残らない
      expect(seen.size).toBe(total('strands') + total('beads') + total('drips'))
      m.update(MELT.end)
      for (const b of parts(m)) expect(b.size).toBeLessThan(1e-4)
    })

    it(`${name} ${n}波目 ${quality}: 先に下ごしらえしても、その場で作るのと同じ形になる`, () => {
      const { p, plan: [plan, bodies] } = wave(of, n), q = QUALITY[quality], params = LOOK.faceParams[q.mesh]
      const ready = new Draft(plan, params, q.fineMelt, EYE, q)
      bodies.forEach((b, i) => ready.still(i, buildSurface(b.cells, params, b.parent), b.body))
      const a = pour(p, quality, ready), b = pour(p, quality)
      expect(a.sheets).toBe(ready.sheets)       // 鍵が合い、作り置きが使われた
      let far = 0
      for (const at of [0, 6, 14, 20, 23, 25, 26.5, 29, 33]) {
        a.update(at); b.update(at)
        for (const [i, f] of a.films.entries()) for (const [u, v] of [[f.mesh, b.films[i]!.mesh], [f.drops, b.films[i]!.drops]] as const) {
          expect(u?.shown).toBe(v?.shown)
          if (u) for (let k = 0; k < u.pos.length; k++) far = Math.max(far, Math.abs(u.pos[k]! - v!.pos[k]!))
        }
      }
      expect(far).toBeLessThan(0.004)
    })
  }

  // 消える中段の真上に塊が残り、その真下が空いた列。糸の先には雫がぶら下がる
  const ring = (y: number, holes: readonly string[]): V3[] => Array.from({ length: 16 }, (_, i): V3 => [i % 4, y, i >> 2]).filter(c => !holes.includes(`${c[0]},${c[2]}`))
  const HOLES = ['3,3', '0,3', '3,0', '0,0'], solo = (y: number, at: readonly string[]) => at.map(h => { const [x, z] = h.split(',').map(Number) as [number, number]; return { cells: [[x, y, z]] as V3[] } })
  const plans: Record<string, Plan> = {
    'すべて空洞の上': { gone: [{ cells: ring(1, []), color: 0 }], left: [{ cells: ring(0, HOLES) }, ...solo(2, HOLES)] },
    '支えのある列もある': { gone: [{ cells: ring(1, []), color: 0 }], left: [{ cells: ring(0, HOLES) }, ...solo(2, [...HOLES, '1,1', '2,2'])] },
    '離れた2枚': { gone: [{ cells: ring(1, []), color: 0 }, { cells: ring(3, []), color: 1 }], left: [{ cells: ring(0, HOLES) }, ...solo(2, HOLES), ...solo(4, HOLES)] },
  }
  for (const [name, plan] of Object.entries(plans)) for (const quality of ['high', 'medium', 'low'] as const) it(`${name} ${quality}: 糸の先の雫も合わせて、上限を超えない`, () => {
    const q: Few = QUALITY[quality], d = new Draft(plan, LOOK.faceParams[QUALITY[quality].mesh], QUALITY[quality].fineMelt, EYE, { ...q })
    const strands = d.sheets.flatMap(s => s.strands.map(t => ({ s, t }))), drips = d.sheets.flatMap(s => s.drips), hung = strands.filter(({ t }) => t.hang)
    expect(strands.length).toBeLessThanOrEqual(q.strings); expect(strands.length).toBeGreaterThan(0)
    expect(drips.length).toBeLessThanOrEqual(q.drips)
    expect(d.sheets.reduce((n, s) => n + s.loose, 0)).toBe(drips.length - hung.length); expect(drips.length - hung.length).toBeLessThanOrEqual(q.loose)
    // 足元が空いた糸には、必ず雫が下がっている
    for (const { s, t } of strands) {
      const c = [Math.floor(t.x), s.y0 - 1, Math.floor(t.z)].join(), firm = plan.left.some(l => l.cells.some(v => v.join() === c))
      expect(!!t.hang).toBe(!firm)
      if (t.hang) expect(s.drips).toContain(t.hang)
    }
    // 支えのある列が使えるなら、雫が足りなくても糸は減らさない
    if (name === '支えのある列もある') expect(strands.length).toBe(q.strings)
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
