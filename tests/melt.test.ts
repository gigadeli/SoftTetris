import { describe, expect, it } from 'vitest'
import { fallTicks } from '../src/game/game'
import { setWide, type V3 } from '../src/game/types'
import { buildSurface } from '../src/physics/shape'
import { SHORE } from '../src/render/liquid'
import { curve, density, Draft, drying, FILM_END, settling, type Few, type Melt, type MeltMesh, type Plan, type Pour } from '../src/render/melt'
import { LOOK, MELT, QUALITY, RESIDUE, RULES } from '../src/tuning'
import { cases, key, melted as pour, play, type Play } from './scene'

/** 1段目と3段目が同時に消え、間の2段目が残る。1手では作れず、連鎖の途中でだけ起こりうる */
const between = { id: '間に残る層', layers: [['####', '####', '####', '####'], ['..##', '####', '####', '####'], ['####', '####', '####', '####'], ['....', '.#..', '....', '...#']] }
const EYE = [0.5, 0.866] as const

/** 何波目かの消去まで進め、溶ける形と、着地か再落下のときに渡された下ごしらえを返す */
function wave(of: string | typeof between, n: number): { t: Play; p: Pour; plan: Play['plans'][number] } {
  const t = play(of)
  t.until(() => t.pours.length === n)
  return { t, p: t.pours[n - 1]!, plan: t.plans[n - 1]! }
}

/** その場所がぬれているか。画面と同じく、縁は頂点ではなく濃さの地図で決まる。負なら乾いている */
const damp = ({ field }: Film['sheet'], t: number, x: number, z: number): number => (settling(t) > 0 ? field.read(field.phi, x, z) - SHORE + drying(t) : 1)
/** 面積 */
function area({ pos, index, shown }: MeltMesh, from = 0, to = index.length): number {
  let sum = 0
  if (!shown) return 0
  for (let i = from; i < to; i += 3) {
    const at = (e: number, k: number) => pos[index[i + e]! * 3 + k]! - pos[index[i]! * 3 + k]!
    const [x, y, z, X, Y, Z] = [at(1, 0), at(1, 1), at(1, 2), at(2, 0), at(2, 1), at(2, 2)] as [number, number, number, number, number, number]
    sum += Math.hypot(y * Z - z * Y, z * X - x * Z, x * Y - y * X) / 2
  }
  return sum
}
type Film = Melt['films'][number]
const RING = 21 * 14, TRIS = 20 * 14 * 6
/** 部品の、下から r 番目の輪の中心と半径 */
function ring(f: Film, part: number, r: number): { x: number; y: number; z: number; r: number } {
  const { pos } = f.drops!, at = (part * RING + r * 14) * 3, c = [0, 0, 0]
  for (let q = 0; q < 14; q++) for (let k = 0; k < 3; k++) c[k]! += pos[at + q * 3 + k]! / 14
  return { x: c[0]!, y: c[1]!, z: c[2]!, r: Math.hypot(pos[at]! - c[0]!, pos[at + 2]! - c[2]!) }
}
/** 描かれている膜を真上から見た、その場所の高さ。切り落とした側と、膜のない所は -∞ */
function filmTop({ sheet, mesh: { pos, index, shown } }: Film, t: number, x: number, z: number): number {
  let hi = -Infinity
  if (shown && damp(sheet, t, x, z) > 0) for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [index[i]!, index[i + 1]!, index[i + 2]!], ax = pos[a * 3]! - x, az = pos[a * 3 + 2]! - z, bx = pos[b * 3]! - x, bz = pos[b * 3 + 2]! - z, cx = pos[c * 3]! - x, cz = pos[c * 3 + 2]! - z
    const u = bx * cz - bz * cx, v = cx * az - cz * ax, w = ax * bz - az * bx, d = u + v + w
    if (Math.abs(d) < 1e-9 || Math.min(u / d, v / d, w / d) < -1e-6) continue
    hi = Math.max(hi, (u * pos[a * 3 + 1]! + v * pos[b * 3 + 1]! + w * pos[c * 3 + 1]!) / d)
  }
  return hi
}
/** 残液の面を真上から見た、その場所の高さ */
function poolTop({ residue: r }: Play, lv: number, x: number, z: number): number {
  const m = r.levels[lv]!.mesh
  let hi = -Infinity
  if (!m || m.field.read(m.field.phi, x, z) < SHORE) return hi
  for (let i = 0; i < m.count; i += 3) {
    const at = (e: number, k: number) => m.pos[m.index[i + e]! * 3 + k]!
    const ax = at(0, 0) - x, az = at(0, 2) - z, bx = at(1, 0) - x, bz = at(1, 2) - z, cx = at(2, 0) - x, cz = at(2, 2) - z
    const u = bx * cz - bz * cx, v = cx * az - cz * ax, w = ax * bz - az * bx, d = u + v + w
    if (Math.abs(d) < 1e-9 || Math.min(u / d, v / d, w / d) < -1e-6) continue
    hi = Math.max(hi, (u * at(0, 1) + v * at(1, 1) + w * at(2, 1)) / d)
  }
  return hi
}

describe('溶ける形', () => {
  it('厚みは指示の時刻を通り、逆戻りしない', () => {
    const f = curve(MELT.level)
    for (const [t, h] of [[0, 1], [5, 0.94], [18, 0.36], [24, 0.15]] as const) expect(f(t)).toBeCloseTo(h, 5)
    // 放す瞬間にも、液だまりとして見える厚みが残っている
    expect(f(RULES.squeezeTicks)).toBeGreaterThan(0.08); expect(f(RULES.squeezeTicks)).toBeLessThan(0.15)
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
          for (let v = 0; v < mesh.pos.length / 3; v++) {
            const x = mesh.pos[v * 3]!, y = mesh.pos[v * 3 + 1]!, z = mesh.pos[v * 3 + 2]!
            if (!film && x === 0 && y === 0 && z === 0) continue       // 隠した部品
            if (!Number.isFinite(x + y + z + mesh.nor[v * 3]! + mesh.nor[v * 3 + 1]! + mesh.nor[v * 3 + 2]!)) throw new Error(`数値が壊れた t=${s / 4}`)
            // 箱の壁より外、床より下へは漏れない(面の揺れぶんの余裕だけ見る)
            if (Math.min(x, z) < -0.03 || Math.max(x, z) > 4.03 || y < -0.03) throw new Error(`漏れた ${film} t=${s / 4} ${[x, y, z].map(q => q.toFixed(3))}`)
            if (film && y < S.y0 - MELT.droop - 0.06) throw new Error(`垂れすぎ t=${s / 4} ${y - S.y0}`)
          }
        }
        // 残液へ渡すまで、面が飛ばない。1/4 tick で動く距離を見る
        if (f.mesh.shown) for (let k = 0; k < f.mesh.pos.length; k++) jump = Math.max(jump, Math.abs(f.mesh.pos[k]! - before[n]![k]!))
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
    it(`${name} ${n}波目 ${quality}: 本数の上限を守り、膜は少しずつ液だまりに寄って、糸だけを残して終わる`, () => {
      const { t, p } = wave(of, n), m = pour(p, quality), q = QUALITY[quality]
      expect(t.clears.length).toBe(n)
      if (of === between) expect(m.sheets.map(s => [s.y0, s.y1]).sort()).toEqual([[0, 1], [2, 3]])
      const total = (k: 'strands' | 'drips' | 'loose') => m.sheets.reduce((s, f) => s + (k === 'loose' ? f.loose : f[k].length), 0)
      expect(total('strands')).toBeLessThanOrEqual(q.strings)
      expect(total('drips')).toBeLessThanOrEqual(q.drips); expect(total('loose')).toBeLessThanOrEqual(q.loose)
      // 地図の上で、ぬれている割合。離れた2枚でも、どちらも液を残す
      const N = 60, damped = (at: number) => m.sheets.map(s => { let k = 0; for (let i = 0; i < N * N; i++) if (damp(s, at, ((i % N) + 0.5) * 4 / N, (((i / N) | 0) + 0.5) * 4 / N) > 0) k++; return k / (N * N) })
      let last = m.sheets.map(() => 1), steep = 0
      const past: number[][] = []
      for (let at = 12; at < FILM_END; at += 0.25) {
        m.update(at)
        const now = damped(at)
        now.forEach((v, i) => { steep = Math.max(steep, (past.at(-4)?.[i] ?? 1) - v); expect(v).toBeLessThan(last[i]! + 0.02) })
        past.push((last = now))
      }
      // どの 1 tick の間でも、乾くのは2割まで。渡すときには、不揃いな液だまりが半分ほど残っている
      expect(steep).toBeLessThan(0.2)
      for (const v of last) { expect(v).toBeGreaterThan(0.3); expect(v).toBeLessThan(0.9) }
      // 膜は渡した瞬間に消え、糸の描き終わりには何も残らない
      m.update(FILM_END); for (const f of m.films) expect(f.mesh.shown).toBe(false)
      m.update(MELT.end); for (const f of m.films) if (f.drops) expect(area(f.drops)).toBeLessThan(1e-4)
    })

    it(`${name} ${n}波目 ${quality}: 糸は切れるまで消えず、足は膜にも残液にも埋まったまま`, () => {
      const t = play(of, quality)
      t.until(() => t.pours.length === n)
      const m = t.melts[n - 1]!, w = t.residue.waves.at(-1)!
      let count = 0
      const look = (at: number, top: (f: Film, x: number, z: number) => number): void => {
        for (const f of m.films) for (const [i, s] of f.strands.entries()) {
          const end = s.snap + MELT.recoil, size = area(f.drops!, i * TRIS, (i + 1) * TRIS), when = `t=${at}`
          // あるはずの間は、まず見えていることを確かめる。見えない糸を、つながっているとは数えない
          if (at < 4 || at > end - 1) { if (at >= end) expect(size).toBeLessThan(1e-4); if (size < 1e-4) continue }
          else { expect(size, `糸が消えた ${when}`).toBeGreaterThan(0.009); count++ }
          const foot = ring(f, i, 0), tip = ring(f, i, 20)
          // 下に支えのない糸は、ぶら下がる雫が足になる
          if (!s.hang) {
            const gap = foot.y - top(f, foot.x, foot.z)
            expect(gap, `糸の下端が浮いた ${when}`).toBeLessThan(at < 8 ? 0.17 : 0.06)
            expect(gap, `糸の下端が潜った ${when}`).toBeGreaterThan(-0.25)
          }
          if (at < s.snap - 0.3) expect(tip.y).toBeGreaterThanOrEqual(f.sheet.y1)
          else if (at > s.snap + 2) expect(tip.y).toBeLessThan(f.sheet.y1 - 0.1)
        }
      }
      for (let at = 0.25; at < FILM_END; at += 0.25) { m.update(at); look(at, (f, x, z) => Math.max(...m.films.filter(q => q.sheet === f.sheet).map(q => filmTop(q, at, x, z)))) }
      // 膜が替わったあとは、実際の残液の面で確かめる
      while (w.t < MELT.end) {
        t.tick()
        if (w.t <= FILM_END) continue
        for (const u of [0.5, 1]) { t.residue.shape(u); const at = w.t - 0.5 + u / 2; m.update(at); look(at, (f, x, z) => Math.max(...Array.from({ length: f.sheet.y0 + 1 }, (_, lv) => poolTop(t, lv, x, z)))) }
      }
      expect(count).toBeGreaterThanOrEqual(m.sheets.reduce((k, f) => k + f.strands.length, 0) * 80)
    })

    it(`${name} ${n}波目 ${quality}: 先に下ごしらえしても、その場で作るのと同じ形になる`, () => {
      const { p, plan: [plan, bodies] } = wave(of, n), q = QUALITY[quality], params = LOOK.faceParams[q.mesh]
      const ready = new Draft(plan, params, q.fineMelt, EYE, q)
      bodies.forEach((b, i) => ready.still(i, buildSurface(b.cells, params, b.parent), b.body))
      const a = pour(p, quality, ready), b = pour(p, quality)
      expect(a.sheets).toBe(ready.sheets)       // 鍵が合い、作り置きが使われた
      let far = 0
      for (const at of [0, 6, 14, 20, 23, 25, 26.5, 28.9, 29, 33]) {
        a.update(at); b.update(at)
        for (const [i, f] of a.films.entries()) for (const [u, v] of [[f.mesh, b.films[i]!.mesh], [f.drops, b.films[i]!.drops]] as const) {
          expect(u?.shown).toBe(v?.shown)
          if (u) for (let k = 0; k < u.pos.length; k++) far = Math.max(far, Math.abs(u.pos[k]! - v!.pos[k]!))
        }
      }
      expect(far).toBeLessThan(0.004)
    })
  }

  it('離したときに頼んだ下ごしらえが、着いてからもそのまま使える', () => {
    const asked: { phase: string; plan: Plan; bodies: unknown[]; at: number }[] = [], t = play('rear-corner'), s = t.s as unknown as { view: Record<string, unknown> }, { view } = s
    const calls = t.calls.filter(n => n === 'foresee').length
    s.view = new Proxy(view, { get: (o, n: string) => n === 'foresee' ? (plan: Plan, bodies: unknown[]) => { asked.push({ phase: t.g.phase, plan, bodies, at: t.g.tickCount }) } : o[n] })
    expect(calls).toBe(0)
    t.until(() => t.pours.length === 1)
    expect(asked.map(q => q.phase)).toEqual(['fall', 'impact'])
    const [early, late] = asked as [typeof asked[0], typeof asked[0]]
    expect(late.at - early.at).toBeGreaterThan(8); expect(early.plan).toEqual(late.plan)
    // 落ちている塊の形だけは、向きが直ってから作る
    expect(early.bodies.filter(b => !b)).toHaveLength(1); expect(late.bodies.filter(b => !b)).toHaveLength(0)
    const q = QUALITY.high, params = LOOK.faceParams[q.mesh], d = new Draft(early.plan, params, q.fineMelt, EYE, q), turn = (a: number) => [Math.sin(Math.PI / 6 + a), Math.cos(Math.PI / 6 + a)] as const
    const e = new Draft(early.plan, params, q.fineMelt, turn(0), q)
    expect([0, 0.001, 0.1].map(a => e.fits(late.plan, params, q.fineMelt, turn(a)))).toEqual([true, true, false])
    expect(d.fits({ ...late.plan, left: late.plan.left.slice(1) }, params, q.fineMelt, EYE)).toBe(false)
    // 途中まで進めた下ごしらえでも、残りはその場で済み、同じ形になる
    for (let i = 0; i < 5; i++) expect(d.sheets[0]!.advance()).toBe(true)
    d.sheets[0]!.brew(0.4)
    const a = pour(t.pours[0]!, 'high', d), b = pour(t.pours[0]!, 'high'); expect(a.sheets).toBe(d.sheets); expect(d.sheets[0]!.advance()).toBe(false)
    for (const k of [0, 9, 22, 28]) { a.update(k); b.update(k); for (const [i, f] of a.films.entries()) expect(f.mesh.pos).toEqual(b.films[i]!.mesh.pos) }
  })

  it('一度に溶ける断片が128を超えても、色は取り違えない', () => {
    setWide(5)
    try {
      const cells = Array.from({ length: 150 }, (_, i) => [i % 5, Math.floor(i / 25), Math.floor((i % 25) / 5)] as V3), q = QUALITY.high
      const plan: Plan = { gone: cells.map((c, i) => ({ cells: [c], color: i === 0 ? 5 : i < 128 ? 1 : 4 })), left: [] }
      const g = new Draft(plan, LOOK.faceParams[q.mesh], q.fineMelt, EYE, q).sheets[0]!.gather, per = g.n / 25, seen = Array.from({ length: 25 }, (_, c) => new Set(g.col.slice(c * per, (c + 1) * per)))
      expect(seen.map(s => s.has(4))).toEqual(seen.map((_, c) => c >= 3)); expect(seen.slice(1).some(s => s.has(5))).toBe(false)
    } finally { setWide(4) }
  })

  // 消える中段の真上に塊が残り、その真下が空いた列。糸の先には雫がぶら下がる
  const slab = (y: number, holes: readonly string[]): V3[] => Array.from({ length: 16 }, (_, i): V3 => [i % 4, y, i >> 2]).filter(c => !holes.includes(`${c[0]},${c[2]}`))
  const HOLES = ['3,3', '0,3', '3,0', '0,0'], solo = (y: number, at: readonly string[]) => at.map(h => { const [x, z] = h.split(',').map(Number) as [number, number]; return { cells: [[x, y, z]] as V3[] } })
  const plans: Record<string, Plan> = {
    'すべて空洞の上': { gone: [{ cells: slab(1, []), color: 0 }], left: [{ cells: slab(0, HOLES) }, ...solo(2, HOLES)] },
    '支えのある列もある': { gone: [{ cells: slab(1, []), color: 0 }], left: [{ cells: slab(0, HOLES) }, ...solo(2, [...HOLES, '1,1', '2,2'])] },
    '離れた2枚': { gone: [{ cells: slab(1, []), color: 0 }, { cells: slab(3, []), color: 1 }], left: [{ cells: slab(0, HOLES) }, ...solo(2, HOLES), ...solo(4, HOLES)] },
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
      return [lo, hi, S.y0 + S.top[o]!]
    }
    for (const at of [6, 12, 18, 23]) { const [lo, hi, film] = span(at); expect(hi).toBeGreaterThanOrEqual(S.y1); expect(lo).toBeLessThan(film) }
    const [lo, hi] = span(s.snap + 2)
    expect(hi).toBeLessThan(S.y1 - 0.1)
    expect(lo).toBeLessThan(0.1)
  })
})

describe('下から上へほどける', () => {
  /**
   * 上下の角の、形の崩れ。箱の外側を向いた角の三角形について、辺の向きと長さが消えた瞬間からどれだけ変わったか。
   * 辺どうしの差だけを見るので、体ごと下がったり寄ったりした分は入らない
   */
  function crumble(m: Melt, S: Melt['sheets'][number], at: number): { low: number; high: number } {
    const films = m.films.filter(f => f.sheet === S), sum = { low: [0, 0], high: [0, 0] }
    m.update(0); const start = films.map(f => f.mesh.pos.slice()); m.update(at)
    films.forEach((f, i) => {
      const { index, pos } = f.mesh, from = start[i]!
      for (let e = 0; e < f.mesh.outer; e += 3) {
        const v = [index[e]!, index[e + 1]!, index[e + 2]!], up = v.reduce((s, q) => s + f.up[q]!, 0) / 3, x = from[v[0]! * 3]!, z = from[v[0]! * 3 + 2]!
        if (Math.min(x, z, 4 - x, 4 - z) > 0.3 || (up > 0.2 && up < 0.8)) continue
        const g = up < 0.5 ? sum.low : sum.high
        for (const [a, b] of [[0, 1], [1, 2], [2, 0]] as const) for (let k = 0; k < 3; k++) {
          const p = v[a]! * 3 + k, q = v[b]! * 3 + k, was = from[p]! - from[q]!
          g[0]! += (pos[p]! - pos[q]! - was) ** 2; g[1]! += was ** 2
        }
      }
    })
    return { low: Math.sqrt(sum.low[0]! / sum.low[1]!), high: Math.sqrt(sum.high[0]! / sum.high[1]!) }
  }
  const at = (of: string | typeof between, n = 1, quality: 'high' | 'low' = 'high') => pour(wave(of, n).p, quality)

  for (const [name, of, n] of [['床', 'rear-corner', 1], ['隣り合う2層', 'two-at-once', 1], ['間を空けた2層', between, 1], ['連鎖の2波目', 'cascade', 2]] as const) for (const quality of ['high', 'low'] as const)
    it(`${name} ${quality}: 下の角が流れている間、上の角はまだ元の形を保つ。どのまとまりも自分の底から進む`, () => {
      const m = at(of, n, quality)
      for (const S of m.sheets) {
        for (const t of [4, 6, 8]) { const c = crumble(m, S, t); expect(c.low, `t=${t} 上 ${c.high}`).toBeGreaterThan(c.high * 2); expect(c.low).toBeGreaterThan(t * 0.02) }
        // 上の角も、終わりまでに崩れきる
        expect(crumble(m, S, 20).high).toBeGreaterThan(0.4)
      }
    })

  it('検査そのものが、上下を同時に戻した版を見つけられる', () => {
    const was = MELT.climb
    try {
      MELT.climb = 0
      const m = at('rear-corner'), c = [4, 6, 8].map(t => crumble(m, m.sheets[0]!, t))
      expect(c.every(q => q.low > q.high * 2)).toBe(false)
    } finally { MELT.climb = was }
  })

  it('潰れは溶ける前の高さだけで決まり、上下の順を保って、渡す前に一様へそろう', () => {
    for (const of of ['rear-corner', 'cascade', 'two-at-once'] as const) {
      const S = at(of).sheets[0]!, out = new Float64Array(8), N = 40
      for (let t = 0; t < FILM_END; t += 0.5) {
        S.flow(t)
        let back = 0, turned = 9, odd = 0, off = 0
        for (let o = 0; o < S.n * S.n; o += 7) {
          let last = 0, thin = 0
          for (let i = 0; i <= N; i++) {
            S.fold(o, i / N, out)
            back = Math.max(back, last - out[0]!); turned = Math.min(turned, out[1]!); odd = Math.max(odd, thin - out[1]!)
            last = out[0]!; thin = out[1]!
            if (i === 0 || i === N || t >= MELT.climb + MELT.loosen) off = Math.max(off, Math.abs(out[0]! - i / N))
          }
        }
        // 順が入れ替わらず、面が裏返らず、上ほど厚みを残す。両端は動かず、終わりには高さのままにそろう
        expect(back, `t=${t}`).toBeLessThan(1e-9); expect(turned).toBeGreaterThan(0); expect(odd).toBeLessThan(1e-9); expect(off).toBeLessThan(1e-6)
      }
    }
  })

  it('横への移動の傾きは、高さを少し変えたときの差と合う。四隅でも辺でも', () => {
    for (const of of ['rear-corner', 'two-at-once'] as const) {
      const S = at(of).sheets[0]!, e = 1e-4, [m, a, b] = [0, 1, 2].map(() => new Float64Array(8)) as [Float64Array, Float64Array, Float64Array]
      let steep = 0
      for (const t of [3, 5, 8, 10, 13, 16, 20]) {
        S.flow(t)
        let far = 0
        for (let o = 0; o < S.n * S.n; o++) for (let i = 1; i < 48; i++) {
          const h = i / 48; S.fold(o, h, m); S.fold(o, h - e, a); S.fold(o, h + e, b)
          far = Math.max(far, Math.abs((S.sideX(o, b) - S.sideX(o, a)) / (2 * e) - S.slantX(o, m)), Math.abs((S.sideZ(o, b) - S.sideZ(o, a)) / (2 * e) - S.slantZ(o, m)))
          steep = Math.max(steep, Math.abs(S.slantX(o, m)))
        }
        expect(far, `t=${t}`).toBeLessThan(0.03)
      }
      expect(steep).toBeGreaterThan(0.4)
    }
  })

  it('四隅の気泡と光の粒は、同じ高さの液面と同じだけ横へ動く', () => {
    const was = MELT.hemRound, m = at('rear-corner'), S = m.sheets[0]!, out = [0, 0, 0, 0]
    // 丸めの有無の差だけを取り出して比べる
    const pose = (round: number, t: number) => {
      MELT.hemRound = round; m.update(t)
      return m.films.map(f => { const p: number[] = []; for (let v = 0; v < f.verts; v++) if (f.up[v]! < 0.06) { S.carry(S.X[f.node[v]! % S.n]!, S.y0 + 0.03 * S.tall, S.X[Math.floor(f.node[v]! / S.n)]!, out); p.push(f.mesh.pos[v * 3]!, f.mesh.pos[v * 3 + 2]!, out[0]!, out[2]!) } return p })
    }
    try {
      for (const t of [8, 10, 13]) {
        const a = pose(0, t), b = pose(was, t)
        let moved = 0, off = 0
        a.forEach((p, i) => { for (let k = 0; k < p.length; k += 4) for (const q of [0, 1]) { const film = b[i]![k + q]! - p[k + q]!, dust = b[i]![k + 2 + q]! - p[k + 2 + q]!; moved = Math.max(moved, Math.abs(film)); off = Math.max(off, Math.abs(film - dust)) } })
        expect(moved, `t=${t}`).toBeGreaterThan(0.08); expect(off, `t=${t}`).toBeLessThan(1e-5)
      }
    } finally { MELT.hemRound = was }
  })

  it('裾の広がりは、隣り合う断片の境に隙間を作らない', () => {
    // 境目の同じ格子点は、溝が埋まったあと、どちらの断片でも同じ場所に来る
    for (const of of ['rear-corner', 'two-at-once'] as const) {
      const m = at(of)
      for (const t of [18, 20, 24, 28]) {
        m.update(t)
        const seen = new Map<string, number[]>()
        let far = 0, met = 0
        for (const f of m.films) for (let v = 0; v < f.verts; v++) {
          const k = `${f.node[v]}/${f.up[v]!.toFixed(4)}`, p = [0, 1, 2].map(a => f.mesh.pos[v * 3 + a]!), q = seen.get(k)
          if (q) { met++; far = Math.max(far, Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!)) } else seen.set(k, p)
        }
        expect(met).toBeGreaterThan(100); expect(far, `t=${t}`).toBeLessThan(0.012)
      }
    }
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

  it('刻みを進めなければ溶けるのも止まり、短い演出は 36 tick で片付く。残液はそのあとも残る', () => {
    const t = play('rear-corner', 'high'); t.until(() => t.pours.length > 0)
    const p = t.pours[0]!, m = pour(p)
    for (let i = 0; i < 10; i++) t.tick()
    const s = p.steps
    m.update((s * RULES.tickHz) / 120); const a = m.films[0]!.mesh.pos.slice()
    m.update((p.steps * RULES.tickHz) / 120)
    expect(p.steps).toBe(s); expect(m.films[0]!.mesh.pos).toEqual(a)
    const n = t.calls.filter(c => c === 'dry').length
    t.until(() => t.calls.filter(c => c === 'dry').length > n)
    expect(t.g.tickCount - t.clears[0]!).toBe(MELT.end - 1)
    // 支えと膜は返し終え、描く残液だけがある。それも放してから約6秒で終わる
    expect(t.s.world.bodies.size).toBe(t.g.board.blobs.size)
    expect(m.films.every(f => (m.update(MELT.end), !f.mesh.shown))).toBe(true)
    expect(t.residue.shape(1)).toEqual([0])
    t.until(() => !t.residue.busy, 500)
    expect(t.g.tickCount - t.refalls[0]!).toBeGreaterThan(RESIDUE.life - 30); expect(t.g.tickCount - t.refalls[0]!).toBeLessThanOrEqual(RESIDUE.life + 3)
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
