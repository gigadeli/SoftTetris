import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { cellOf, SHORE, SWARM_MAX } from '../src/render/liquid'
import { FILM_END } from '../src/render/melt'
import type { PoolMesh } from '../src/render/residue'
import { MELT, QUALITY, RESIDUE, RULES } from '../src/tuning'
import { key, play, type Play } from './scene'

const HZ = RULES.tickHz
const between = { id: '間に残る層', layers: [['####', '####', '####', '####'], ['..##', '####', '####', '####'], ['####', '####', '####', '####'], ['....', '.#..', '....', '...#']] }
/** 消える段の真下の角が空いていて、床まで落ちる */
const hollow = { id: '下が空いた列', layers: [['####', '####', '####', '##..'], ['####', '####', '####', '####']] }

/** n 波目が放された所まで進める。途中の波の液も本番と同じく流れている */
function released(of: string | typeof between, n = 1, quality: 'high' | 'low' = 'high'): Play {
  const t = play(of, quality)
  t.until(() => t.refalls.length === n)
  return t
}
const run = (t: Play, ticks: number, f?: () => void): void => { for (let i = 0; i < ticks; i++) { t.tick(); f?.() } }
/** 描かれている液の、真上から見た面積(マス²) */
function area(t: Play, u = 1): number {
  let sum = 0
  for (const y of t.residue.shape(u)) { const m = t.residue.levels[y]!.mesh!; sum += wet(m) }
  return sum
}
function wet({ field: f }: PoolMesh, only?: (c: number) => boolean): number {
  const N = 48, h = 4 / N
  let k = 0
  for (let i = 0; i < N * N; i++) { const x = ((i % N) + 0.5) * h, z = (((i / N) | 0) + 0.5) * h; if ((!only || only(cellOf(x, z))) && f.read(f.phi, x, z) > SHORE) k++ }
  return k * h * h
}

describe('解放のあとに残る液', () => {
  for (const [from, to] of [['high', 'low'], ['low', 'high']] as const) it(`${from}→${to}: 残液があるまま画質を替えても、次の描画から形が壊れず、量も変わらない`, () => {
    const t = released('rear-corner', 1, from); run(t, HZ)
    const was = area(t), age = t.residue.age
    t.residue.setQuality(QUALITY[to])
    // 刻みは進めない。止めている間に替えて、すぐ描く場合
    expect(Math.abs(area(t) - was) / was).toBeLessThan(0.15)
    for (let k = 0; k < 2; k++) {
      for (const y of t.residue.shape(k ? 0.5 : 0)) { const m = t.residue.levels[y]!.mesh!; expect(m.count).toBeGreaterThan(0); expect(m.pos.subarray(0, m.verts * 3).every(Number.isFinite)).toBe(true); expect(m.nor.subarray(0, m.verts * 3).every(Number.isFinite)).toBe(true) }
      if (!k) { expect(t.residue.age).toBe(age); run(t, 1) }
    }
  })
  for (const of of ['rear-corner', 'cascade', between] as const) for (const [from, to] of [['high', 'low'], ['low', 'high']] as const) it(`${typeof of === 'string' ? of : of.id} ${from}→${to}: 画質を替えても、高さごとに同じ場所へ同じだけ残る`, () => {
    const t = released(of, 1, from), N = 48; run(t, HZ)
    const maps = () => new Map(t.residue.shape(1).map(y => { const f = t.residue.levels[y]!.mesh!.field; return [y, Array.from({ length: N * N }, (_, i) => f.read(f.phi, ((i % N) + 0.5) / 12, (((i / N) | 0) + 0.5) / 12) > SHORE)] as const }))
    const was = maps(); t.residue.setQuality(QUALITY[to]); const now = maps()
    const of2 = (m: boolean[]) => { let n = 0, x = 0, z = 0; m.forEach((v, i) => { if (v) { n++; x += i % N; z += (i / N) | 0 } }); return { n: n / 144, x: x / n / 12, z: z / n / 12 } }
    let checked = 0
    for (const [y, a] of was) {
      const p = of2(a), b = now.get(y)
      if (p.n < 0.5) continue
      expect(b, `高さ${y}`).toBeDefined()
      const q = of2(b!), both = a.filter((v, i) => v && b![i]).length, any = a.filter((v, i) => v || b![i]).length
      expect(Math.abs(q.n - p.n) / p.n, `高さ${y} 面積`).toBeLessThan(0.2); expect(Math.hypot(q.x - p.x, q.z - p.z), `高さ${y} 重心`).toBeLessThan(0.15); expect(both / any, `高さ${y} 重なり`).toBeGreaterThan(0.75)
      checked++
    }
    expect(checked).toBeGreaterThan(0)
  })
  for (const id of ['rear-corner', 'two-at-once'] as const) for (const quality of ['high', 'low'] as const) it(`${id} ${quality}: 1・3・5秒後にも見え、およそ6秒で消える`, () => {
    const t = released(id, 1, quality), seen: number[] = []
    run(t, FILM_END - RULES.squeezeTicks + 2)
    const first = area(t)
    expect(first).toBeGreaterThan(4)
    let now = FILM_END - RULES.squeezeTicks + 2, last = first
    for (const sec of [1, 3, 5]) { run(t, sec * HZ - now); now = sec * HZ; seen.push(area(t)) }
    // 前半は形を変えながら保ち、薄い所から縮み、5秒でも最後の滴が見分けられる
    expect(seen[0]!).toBeGreaterThan(first * 0.6); expect(seen[1]!).toBeGreaterThan(first * 0.3); expect(seen[1]!).toBeLessThan(seen[0]!)
    expect(seen[2]!).toBeGreaterThan(0.12); expect(seen[2]!).toBeLessThan(seen[1]! * 0.7)
    // 最後まで、一度に消える面積は小さい
    last = seen[2]!
    while (t.residue.busy) { t.tick(); now++; const a = area(t); expect(last - a).toBeLessThan(0.2); last = a; expect(now).toBeLessThan(RESIDUE.life + 4) }
    expect(now).toBeGreaterThan(5.6 * HZ)
    expect(t.residue.shape(1)).toEqual([])
  })

  for (const [of, n] of [['rear-corner', 1], ['two-at-once', 1], ['cascade', 1], [between, 1]] as const) it(`${typeof of === 'string' ? of : of.id} ${n}波目: 液膜から残液へ、輪郭も厚みも途切れずに替わる`, () => {
    const t = released(of, n), m = t.melts[n - 1]!, w = t.residue.waves.at(-1)!
    while (w.t < FILM_END) t.tick()
    // 膜の最後の形と、その1刻みあとの残液
    m.update(FILM_END - 0.01)
    const film = m.sheets.map(s => s.field.phi.slice())
    t.tick(); t.residue.shape(0.02)
    for (const [i, s] of m.sheets.entries()) {
      let far = 0, seen = 0
      const g = t.residue.levels.map(l => l.mesh)
      for (let k = 0; k < film[i]!.length; k++) {
        const x = s.field.X[k % s.field.n]!, z = s.field.X[(k / s.field.n) | 0]!, c = cellOf(x, z)
        // 載っていた塊ごと下がった所は、下がった先の高さで比べる。別の塊の下へ隠れていく所は除く
        const lv = s.y0 - (w.moved.get(s.y0 * 16 + c) ?? 0), l = t.residue.levels[lv]!
        if (!g[lv] || l.ground.solid[c]! > 0.02 || !l.ground.firm[c] || film[i]![k]! < SHORE) continue
        const near = [0.3, -0.3].some(d => [cellOf(x + d, z), cellOf(x, z + d)].some(q => l.ground.solid[q]! > 0.02 || !l.ground.firm[q]))
        if (near) continue
        far = Math.max(far, Math.abs(g[lv]!.field.phi[k]! - film[i]![k]!)); seen++
      }
      expect(seen).toBeGreaterThan(20); expect(far).toBeLessThan(0.2)
    }
  })

  for (const of of ['rear-corner', 'two-at-once', 'cascade', between, hollow] as const) it(`${typeof of === 'string' ? of : of.id}: 箱から漏れず、床を抜けず、支えのない所にも塊の中にも残らない`, () => {
    const t = play(of, 'high'), r = t.residue
    t.until(() => t.pours.length > 0)
    const lv = new Map<number, number>()
    let checked = 0
    while (r.busy) {
      t.tick()
      const { swarm: s } = r
      lv.clear()
      for (let i = 0; i < s.n; i++) {
        if (Math.min(s.x[i]!, s.z[i]!) < RESIDUE.wall - 1e-4 || Math.max(s.x[i]!, s.z[i]!) > 4 - RESIDUE.wall + 1e-4) throw new Error('壁の外')
        const l = r.levels[s.lv[i]!]!, c = cellOf(s.x[i]!, s.z[i]!)
        if (!l.ground.firm[c]) lv.set(s.lv[i]!, (lv.get(s.lv[i]!) ?? 0) + s.amp[i]!)
      }
      // 膜から替わった直後の1〜2刻みだけは、すき間の上の分が縁へ移るまでに残る
      if (!r.waves.some(w => w.t > FILM_END && w.t < FILM_END + 3)) for (const v of lv.values()) expect(v).toBeLessThan(0.6)
      for (const y of r.shape(1)) {
        const l = r.levels[y]!, m = l.mesh!
        for (let v = 0; v < m.verts * 3; v += 3) {
          const p = m.pos
          if (!(p[v]! > -0.03 && p[v]! < 4.03 && p[v + 2]! > -0.03 && p[v + 2]! < 4.03 && p[v + 1]! > (y ? y - 2.2 : -0.011))) throw new Error(`漏れた ${[p[v], p[v + 1], p[v + 2]]}`)
          if (!Number.isFinite(m.nor[v]! + m.lay[(v / 3) * 4]!)) throw new Error('数値が壊れた')
        }
        // 載りきった塊の下と、支えの消えた所には、見える液がない
        expect(wet(m, c => l.ground.solid[c]! === 1 || !l.ground.firm[c])).toBeLessThan(0.75)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(300)
  })

  it('箱の壁まで届いた所も含めて、面がいつも閉じている', () => {
    // どの辺も、向かい合う二つの三角形が、逆向きに一度ずつ使っていること。同じ面が重なっていても見つける
    let edges = 0
    for (const [id, pushed] of [['rear-corner', false], ['cascade', false], ['rear-corner', true]] as const) {
      const t = released(id), touched = new Set<string>()
      // ふつうの流れでは壁に届くか届かないかなので、壁と角へ確実に寄せた場面も通す
      const brim = (): void => {
        const { swarm: s } = t.residue, R = RESIDUE.wall, l = t.residue.levels.findIndex(q => q.live > 0), g = t.residue.levels[l]!.ground
        for (let i = 0; i < 16; i++) for (const [x, z] of [[R, i / 4 + 0.1], [4 - R, i / 4 + 0.1], [i / 4 + 0.1, R], [i / 4 + 0.1, 4 - R]] as const) if (g.firm[cellOf(x, z)] && g.solid[cellOf(x, z)]! < 0.05) for (let q = 0; q < 2; q++) s.add(x, z, l, i % 6, 0.5, 1, RULES.squeezeTicks + RESIDUE.life, t.residue.waves[0]!.id)
        for (const x of [R, 4 - R]) for (const z of [R, 4 - R]) for (let q = 0; q < 30; q++) s.add(x, z, l, q % 6, 0.5, 1, RULES.squeezeTicks + RESIDUE.life, t.residue.waves[0]!.id)
      }
      for (let k = 0; k < 350; k += 10) {
        if (pushed && k === 60) brim()
        for (const y of t.residue.shape(1)) {
          const m = t.residue.levels[y]!.mesh!, open = new Map<string, [number, number]>(), at = (v: number) => [0, 1, 2].map(q => m.pos[v * 3 + q]!.toFixed(4)).join()
          for (let i = 0; i < m.count; i += 3) {
            const c = [0, 1, 2].map(e => at(m.index[i + e]!))
            if (new Set(c).size < 3) continue   // つぶれて線になった三角形
            for (let e = 0; e < 3; e++) { const a = c[e]!, b = c[(e + 1) % 3]!, q = a < b ? `${a}|${b}` : `${b}|${a}`, n = open.get(q) ?? [0, 0]; n[a < b ? 0 : 1]++; open.set(q, n) }
          }
          for (const [q, n] of open) if (n[0] !== 1 || n[1] !== 1) throw new Error(`${id} ${k} tick 高さ${y}: ${q} を ${n} 回使っている`)
          edges += open.size
          for (let v = 0; v < m.verts * 4; v += 4) if (m.lay[v + 1] === 0) { const x = m.lay[v + 2]!, z = m.lay[v + 3]!, a = x === 0 || x === 4, b = z === 0 || z === 4; if (a) touched.add(`x${x}`); if (b) touched.add(`z${z}`); if (a && b) touched.add(`角${x}${z}`) }
        }
        run(t, 10)
      }
      if (pushed) for (const w of ['x0', 'x4', 'z0', 'z4', '角00', '角04', '角40', '角44']) expect(touched).toContain(w)
    }
    expect(edges).toBeGreaterThan(100000)
  }, 20000)

  it('溶けている間の色は、粒の届かない箱の角や壁ぎわでも抜けない', () => {
    for (const id of ['rear-corner', 'two-at-once', 'cascade']) for (const quality of ['high', 'low'] as const) {
      const t = play(id, quality)
      t.until(() => t.melts.length === 1)
      for (const s of t.melts[0]!.sheets) for (let k = MELT.gather[0] - 2; k < FILM_END; k++) {
        const { tint } = t.residue.dye(s.gather, s.y0, k)
        let least = 1
        for (let o = 6; o < tint.length; o += 7) least = Math.min(least, tint[o]!)
        // 描くときは重みで割る。重みがないと、吸収も散乱もない黒ずんだ色になる
        expect(least).toBeGreaterThan(1e-6)
      }
    }
  })

  it('再着地すると、足元の液が見えている側へ押し出され、低い波が一度だけ伝わる', () => {
    const t = released('rear-corner'), r = t.residue
    run(t, FILM_END - RULES.squeezeTicks + 2)
    const over = r.levels[0]!.over.map((b, c) => (b ? c : -1)).filter(c => c >= 0), under = (c: number) => over.includes(c)
    expect(over.length).toBeGreaterThan(0)
    r.shape(1)
    const before = wet(r.levels[0]!.mesh!, under), total = area(t)
    expect(before).toBeGreaterThan(0.3)
    let rings = 0
    run(t, 40, () => { rings = Math.max(rings, (r as unknown as { rings: { cells: number[] }[] }).rings.filter(q => q.cells.length).length) })
    r.shape(1)
    expect(wet(r.levels[0]!.mesh!, under)).toBeLessThan(before * 0.4)
    // 隠れた分を捨てず、見えている面積はほぼ保たれる
    expect(area(t)).toBeGreaterThan(total * 0.75)
    expect(rings).toBe(1)
  })

  it('空いた列へ垂れた雫は、自由落下で床に着き、そこに広がって残る', () => {
    const t = play(hollow, 'high'), r = t.residue
    t.until(() => t.pours.length > 0)
    const drops = r.drops.filter(d => d.plan && d.plan.drip.y < 0.01)
    expect(drops.length).toBeGreaterThan(0)
    const last = new Map(drops.map(d => [d, d.y])), n = drops.length
    let floor = 0
    for (let i = 0; i < 90; i++) {
      t.tick()
      for (const d of drops) if (r.drops.includes(d)) {
        const v = last.get(d)! - d.y
        expect(v).toBeGreaterThan(-1e-6); expect(v).toBeLessThan(RULES.gravity * Math.max(0, d.since + 1) / HZ ** 2 + 0.06)
        expect(d.y).toBeGreaterThan(-0.01 - RULES.gravity * Math.max(0, d.since + 1) / HZ ** 2)
        last.set(d, d.y)
      }
      floor = Math.max(floor, r.levels[0]!.live)
    }
    expect(drops.filter(d => r.drops.includes(d)).length).toBe(0)
    expect(floor).toBeGreaterThan(n - 1)
    r.shape(1); expect(wet(r.levels[0]!.mesh!)).toBeGreaterThan(0.03)
  })

  it('載っていた層ごと落ちる液は、層に付いて下がり、ほかの塊の上へ移らない', () => {
    const t = released(between), r = t.residue, w = r.waves[0]!
    while (w.t < FILM_END + 40) {
      t.tick()
      // 上に残った単独の塊の上面(着地後の高さ2)に、液が現れたことは一度もない
      expect(r.levels[2]!.live).toBe(0)
    }
    expect(r.levels[1]!.live).toBeGreaterThan(50); expect(r.levels[0]!.live).toBeGreaterThan(50)
  })
})

describe('残液の水っぽさ', () => {
  it('溶けている膜の動きは変わらず、残液になってから0.3秒ほどで移る', () => {
    const t = released('two-at-once'), { swarm: s, waves } = t.residue, w = waves[0]!, seen: number[] = []
    while (w.t <= FILM_END) t.tick()
    // 膜の粒は、残液用の値を読まない
    const keep = { ...RESIDUE.thin }, film = (): string => { const m = released('two-at-once').melts[0]!; return m.sheets.map(q => createHash('md5').update(Buffer.from(q.gather.x.slice().buffer)).digest('hex')).join() }
    const a = film(); Object.assign(RESIDUE.thin, { visc: 1, drag: 1 }); const b = film(); Object.assign(RESIDUE.thin, keep)
    expect(b).toBe(a)
    for (let k = 0; k < 40; k++) { seen.push(s.thin[0]!); t.tick() }
    expect(seen[0]).toBe(0)
    seen.forEach((v, k) => { if (k) { expect(v).toBeGreaterThanOrEqual(seen[k - 1]!); expect(v - seen[k - 1]!).toBeLessThan(0.1) } })
    expect(seen[Math.round(RESIDUE.thin.over * HZ) + 2]).toBe(1)
  })
  it('新しい波が重なっても、移り方は波ごとに別。重なる所の厚みは、その間に収まる', () => {
    const t = released('cascade', 2), r = t.residue, s = r.swarm, at = { 始: 0, 途中: 0, 終: 0 }, spots = { 新しい: 0, 重なり: 0 }
    expect(r.waves).toHaveLength(2)
    const [one, two] = r.waves.map(w => w.id)
    while (r.waves[1]!.t <= FILM_END) t.tick()
    for (let k = 0; k < 30; k++, t.tick()) {
      const now = new Map<number, Set<number>>([[one!, new Set()], [two!, new Set()]])
      for (let i = 0; i < s.n; i++) now.get(s.wave[i]!)!.add(s.thin[i]!)
      expect([...now.get(one!)!]).toEqual([1]); expect(now.get(two!)!.size).toBe(1)
      const v = [...now.get(two!)!][0]!; if (v === 0) at.始++; else if (v < 1) at.途中++; else at.終++
      // 同じ形のまま、全部が膜の厚みの場合と、全部が残液の厚みの場合を作って比べる
      const keep = s.thin.slice(), read = () => new Map(r.shape(1).map(y => [y, r.levels[y]!.mesh!.thick.slice()] as const))
      const real = read(); s.thin.fill(0); const film = read(); s.thin.fill(1); const loose = read(); s.thin.set(keep)
      for (const [y, a] of real) {
        const { field: { phi, X }, n } = r.levels[y]!.mesh!
        for (let o = 0; o < n * n; o += 7) {
          const gap = film.get(y)![o]! - loose.get(y)![o]!
          if (phi[o]! < SHORE || gap < 1e-3) continue
          const x = X[o % n]!, z = X[(o / n) | 0]!, f = (film.get(y)![o]! - a[o]!) / gap, by = new Set<number>()
          for (let i = 0; i < s.n; i++) if (s.lv[i] === y && Math.hypot(s.x[i]! - x, s.z[i]! - z) < 0.66) by.add(s.wave[i]!)
          if (!by.size) continue
          const kind = by.has(one!) ? '重なり' : '新しい'
          if (kind === '重なり') { expect(f).toBeGreaterThan(v - 0.01); expect(f).toBeLessThan(1.01); if (v < 0.5 && f > v + 0.1 && f < 0.9) spots.重なり++ }
          else { expect(f, `高さ${y} ${kind}`).toBeCloseTo(v, 2); spots[kind]++ }
        }
      }
    }
    expect(at.始).toBeGreaterThan(0); expect(at.途中).toBeGreaterThan(10); expect(at.終).toBeGreaterThan(5)
    for (const n of Object.values(spots)) expect(n).toBeGreaterThan(20)
  })
  it('厚みは縁の値の比まで、飛ばずに薄くなる', () => {
    const at = (rim: number) => { const keep = RESIDUE.thin.rim; RESIDUE.thin.rim = rim; const t = released('two-at-once'), out: number[] = []; for (let k = 0; k < 40; k++) { t.tick(); if (t.residue.waves[0]!.t <= FILM_END) continue; let v = 0; for (const y of t.residue.shape(1)) { const m = t.residue.levels[y]!.mesh!; for (let o = 0; o < m.thick.length; o++) if (m.field.phi[o]! > SHORE) v += Math.max(0, m.thick[o]!) } out.push(v) } RESIDUE.thin.rim = keep; return out }
    const same = at(RESIDUE.rim), thin = at(RESIDUE.thin.rim), r = thin.map((v, k) => v / same[k]!)
    expect(r[0]).toBeCloseTo(1, 3)
    r.forEach((v, k) => { if (k) expect(Math.abs(v - r[k - 1]!)).toBeLessThan(0.015) })
    expect(r.at(-1)!).toBeGreaterThan(RESIDUE.thin.rim / RESIDUE.rim - 0.03); expect(r.at(-1)!).toBeLessThan(0.95)
  })
})
describe('波と時計', () => {
  it('次の消去で前の液は消えず、寿命も延びない。二つの波はそれぞれの時刻に終わる', () => {
    const t = released('cascade', 1), r = t.residue
    run(t, 6)
    const one = r.waves[0]!.id, of = (id: number) => { let n = 0; for (let i = 0; i < r.swarm.n; i++) if (r.swarm.wave[i] === id) n++; return n }
    t.until(() => t.pours.length === 2)
    const kept = of(one)
    expect(kept).toBeGreaterThan(80)
    run(t, FILM_END + 4)
    const two = r.waves[1]!.id
    expect(of(one)).toBeGreaterThan(kept * 0.6); expect(of(two)).toBeGreaterThan(80)
    const gone = new Map<number, number>()
    while (r.busy) { t.tick(); for (const id of [one, two]) if (!gone.has(id) && !of(id)) gone.set(id, t.g.tickCount) }
    for (const [i, id] of [one, two].entries()) { const life = gone.get(id)! - t.refalls[i]!; expect(life).toBeGreaterThan(5.5 * HZ); expect(life).toBeLessThanOrEqual(RESIDUE.life + 2) }
  })

  it('次のピースを操作して落とす間も残り、盤面・接触・手順は液のないときと同じ', () => {
    const go = (wet: 'high' | undefined) => {
      const t = play('rear-corner', wet)
      t.until(() => t.refalls.length === 1); t.until(() => t.g.phase === 'hold')
      const at = t.g.tickCount - t.refalls[0]!
      t.g.move(1, 0); t.g.rotate(1, 1); run(t, 20); t.g.move(0, 1); t.g.release(false)
      const alive = t.residue.count
      t.until(() => t.g.drops === 2 && t.g.phase === 'hold'); run(t, 30)
      return { at, alive, later: t.residue.count, snap: t.g.snapshot(), log: JSON.stringify(t.log.map(l => [l.at, l.k.phase, l.k.point, l.k.compression])), pos: [...t.s.world.bodies.values()].map(b => [...b.pos]).join() }
    }
    const a = go('high'), b = go(undefined)
    expect(a.alive).toBeGreaterThan(50); expect(a.later).toBeGreaterThan(20)
    expect(a.at).toBe(b.at); expect(a.snap).toBe(b.snap); expect(a.log).toBe(b.log); expect(a.pos).toBe(b.pos)
  })

  it('刻みを進めなければ止まり、描く回数や細かさで結果が変わらない', () => {
    const shot = (t: Play) => createHash('sha1').update(t.residue.shape(0.5).map(y => { const m = t.residue.levels[y]!.mesh!; return [y, m.count, ...m.pos.subarray(0, m.verts * 3)].join() }).join('|')).digest('hex')
    // 60 fps と 30 fps と、描かずに進めた場合
    const all = [1, 2, 0].map(every => { const t = released('cascade', 1); for (let i = 0; i < 150; i++) { t.tick(); if (every && i % every === 0) { t.residue.shape(0.3); t.residue.shape(0.9) } } return t })
    const [a, b, c] = all.map(shot)
    expect(all[0]!.residue.shape(0.5).length).toBeGreaterThan(0); expect(b).toBe(a); expect(c).toBe(a)
    // 止めている間は、何度描いても同じ形。続きは止めなかったときと同じ
    const t = all[0]!, stamp = t.residue.stamp
    for (let i = 0; i < 20; i++) expect(shot(t)).toBe(a)
    expect(t.residue.stamp).toBe(stamp)
    run(t, 30); run(all[2]!, 30); expect(shot(t)).toBe(shot(all[2]!))
  })

  it('補間しても、刻みの境目で形が飛ばない', () => {
    const t = released('rear-corner'), r = t.residue
    // 塊が着いて、押し出しが落ち着いてから
    run(t, 60)
    // 1刻みの終わりと次の始まりは同じ時刻
    for (let i = 0; i < 60; i++) {
      r.shape(1); const a = r.levels[0]!.mesh!.field.phi.slice()
      t.s.step(); r.shape(0); const b = r.levels[0]!.mesh!.field.phi
      let far = 0
      for (let k = 0; k < a.length; k++) far = Math.max(far, Math.abs(a[k]! - b[k]!))
      expect(far).toBeLessThan(0.05)
    }
  })

  it('やり直すと、すべての波を捨てる。面の入れ物は使い回す', () => {
    const t = released('cascade', 2), r = t.residue
    run(t, 20); expect(r.busy).toBe(true); r.shape(1)
    const mesh = r.levels[0]!.mesh
    t.s.reset()
    expect(r.busy).toBe(false); expect(r.count).toBe(0); expect(r.waves).toEqual([]); expect(r.shape(1)).toEqual([])
    expect(r.levels[0]!.mesh).toBe(mesh)
  })

  it('軽い画質でも寿命は同じで、粒と雫と格子だけが減る', () => {
    const q = QUALITY
    expect(q.low.pool).toBeLessThan(q.high.pool); expect(q.low.drips).toBeLessThan(q.high.drips)
    const ends = (['high', 'low'] as const).map(k => { const t = released('two-at-once', 1, k); let n = 0, most = 0; while (t.residue.busy) { t.tick(); n++; most = Math.max(most, t.residue.swarm.n) } expect(most).toBeLessThanOrEqual(SWARM_MAX); return n })
    expect(Math.abs(ends[0]! - ends[1]!)).toBeLessThan(6)
  })

  it('短い演出の終わりと残液の終わりは別の時刻で、消去の手順は残液を待たない', () => {
    const t = play('cascade', 'high')
    t.until(() => t.g.phase === 'supply')
    expect(key(t.g.board.cells())).toBe('')
    expect(t.residue.busy).toBe(true)
    expect(MELT.end).toBe(36); expect(t.refalls[1]! - t.clears[1]!).toBe(RULES.squeezeTicks)
  })
})
