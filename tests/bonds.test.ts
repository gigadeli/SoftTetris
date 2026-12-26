import { describe, expect, it } from 'vitest'
import type { V3 } from '../src/game/types'
import { Stage } from '../src/app/stage'
import { Game } from '../src/game/game'
import { SoftBody } from '../src/physics/body'
import { Bonds, blended, type BondEvent } from '../src/physics/bonds'
import { World } from '../src/physics/world'
import { FUSE } from '../src/tuning'
import { board, play } from './scene'

/** 塊だけを置いて、物理と融け合いを進める */
function set(...blobs: V3[][]) {
  const w = new World(), bonds = new Bonds(), log: BondEvent[] = []
  blobs.forEach((c, i) => w.add(new SoftBody(i + 1, c, i % 6)))
  const m = { w, bonds, log, run(sec: number): void { for (let i = 0; i < Math.round(sec * 120); i++) { w.step(); bonds.step(w.bodies.values(), w.time); log.push(...bonds.drain()) } } }
  return m
}
const on = (b: Bonds) => b.all.filter(q => q.state === 'on')

describe('触れ続けている面', () => {
  it('上下でも横でも、触れていた時間を数え、塊が眠っても続く', () => {
    for (const other of [[[1, 1, 1]], [[2, 0, 1]]] as V3[][]) {
      const m = set([[1, 0, 1]], other)
      m.run(5)
      expect([...m.w.bodies.values()].every(b => b.asleep)).toBe(true)
      expect(m.bonds.age(1, 2)).toBeGreaterThan(4.5)
      m.run(5); expect(m.bonds.age(1, 2)).toBeGreaterThan(9.5)
    }
  })
  it('斜めの隣、空きを挟んだ相手、同じ塊の中は、融け合わない', () => {
    const m = set([[0, 0, 0], [1, 0, 0]], [[2, 0, 1]], [[3, 0, 3]])
    m.run(3)
    expect(m.bonds.all).toEqual([])
  })
  it('構えている間と、落ちて通り過ぎるだけの相手とは、融け合わない', () => {
    const t = board('rear-corner'), piece = t.g.piece!.id
    t.until(() => t.g.tickCount > 120)
    expect(t.s.bonds.all.some(b => b.a.id === piece || b.b.id === piece)).toBe(false)
    const m = set([[1, 0, 1]], [[2, 0, 1]]), b = m.w.bodies.get(2)!
    b.setPose([2, 2.4, 1], [0, 0, 0, 1]); b.drop(0); m.run(0.3)
    expect(on(m.bonds)).toEqual([])
  })
  it('面ごとに時間を数える。後から触れた面は、始めから進む', () => {
    const m = set([[0, 0, 0], [1, 0, 0]], [[0, 1, 0]])
    m.run(3); m.w.add(new SoftBody(7, [[1, 1, 0]], 3)); m.run(1)
    expect(m.bonds.age(1, 2)).toBeGreaterThan(3.5); expect(m.bonds.age(1, 7)).toBeLessThan(1.05); expect(m.bonds.age(2, 7)).toBeGreaterThan(0.5)
  })
  it('なじみ具合は、なめらかに増えて戻らない', () => {
    let last = -1
    for (let t = 0; t <= 12; t += 0.05) { const v = blended(t); expect(v).toBeGreaterThanOrEqual(last); expect(v - last).toBeLessThan(last < 0 ? 2 : 0.05); last = v }
    expect(blended(0)).toBeLessThan(0.02); expect(blended(10)).toBeGreaterThan(0.9)
  })
  it('止まっている間は、ずれも糸の知らせも出さない', () => {
    const m = set([[1, 0, 1], [1, 0, 2]], [[1, 1, 1], [1, 1, 2]], [[2, 0, 1]])
    m.run(1); m.log.length = 0; m.run(20)
    expect(m.log).toEqual([])
  })
})

describe('離れるとき', () => {
  /** 上の塊を支えに残し、隣にくっついた塊だけを落とす */
  const part = (sec: number) => {
    const m = set([[1, 0, 1], [1, 1, 1], [1, 2, 1]], [[2, 2, 1]], [[2, 0, 1], [2, 1, 1]])
    m.run(sec); m.w.remove(3); m.w.wakeAll(); m.w.bodies.get(2)!.drop(0)
    return m
  }
  it('長くなじんだ面は、一度だけ伸び始めて一度だけ切れ、色がしばらく残って消える', () => {
    const m = part(8); m.log.length = 0
    m.run(1)
    const pair = m.log.filter(e => e.pair.includes(1) && e.pair.includes(2) && e.kind !== 'slip')
    expect(pair.map(e => e.kind)).toEqual(['part', 'snap'])
    expect(pair[1]!.length).toBeGreaterThan(pair[0]!.length); expect(pair[1]!.strength).toBeGreaterThan(0.8)
    const b = m.bonds.all.find(q => q.state === 'off' && q.a.id + q.b.id === 3)!
    expect(b.left).toBeGreaterThan(0.6); m.run(3); expect(b.left).toBeGreaterThan(0.2)
    m.run(FUSE.stain * 5); expect(m.bonds.all).not.toContain(b); expect(m.bonds.cores).toEqual([])
  })
  it('触れたばかりの面は、ほとんど伸びずに離れる', () => {
    const long = part(8), short = part(0.4)
    for (const m of [long, short]) { m.log.length = 0; m.run(1) }
    const s = (m: ReturnType<typeof part>) => m.log.find(e => e.kind === 'snap' && e.pair.includes(1) && e.pair.includes(2))
    expect(s(short)?.length ?? 0).toBeLessThan(s(long)!.length * 0.6); expect(s(short)?.strength ?? 0).toBeLessThan(0.1)
  })
})

describe('離れかけて、また触れる', () => {
  /** 隣の塊を、面と直角に far マスだけ離して sec 秒置き、元へ戻す */
  const nudge = (m: ReturnType<typeof set>, far: number, sec: number) => {
    const b = m.w.bodies.get(2)!, x = b.x.slice(), away = x.map((v, i) => (i % 3 ? v : v + far))
    m.log.length = 0; m.w.wakeAll()
    for (let i = 0; i < Math.max(1, Math.round(sec * 120)); i++) { b.x.set(away); m.bonds.step(m.w.bodies.values(), m.w.time); m.log.push(...m.bonds.drain()) }
    b.x.set(x); b.wake()
  }
  const pair = () => set([[1, 0, 1], [1, 1, 1]], [[2, 0, 1], [2, 1, 1]])
  it('切れる前に戻れば、首も音も残さず、続きから数える', () => {
    const m = pair(); m.run(8)
    const was = m.bonds.age(1, 2), old = [...m.bonds.all]
    nudge(m, 0.15, 0.05)
    expect(m.bonds.all.every(b => b.state === 'part')).toBe(true); expect(m.bonds.cores.length).toBe(1)
    m.run(2)
    expect(m.bonds.all).toEqual(old); expect(on(m.bonds).length).toBe(2); expect(m.bonds.cores).toEqual([])
    expect(m.bonds.age(1, 2)).toBeGreaterThan(was + 1.8); expect(m.bonds.age(1, 2)).toBeLessThan(was + 2.1)
    expect(m.log.map(e => e.kind)).toEqual(['part'])
  })
  it('切れてから戻れば、同じ面でも始めから数える', () => {
    const m = pair(); m.run(8)
    nudge(m, 0.8, 0.05); m.run(2)
    expect(m.log.filter(e => e.kind !== 'slip').map(e => e.kind)).toEqual(['part', 'snap'])
    expect(on(m.bonds).length).toBe(2); expect(m.bonds.age(1, 2)).toBeGreaterThan(1.5); expect(m.bonds.age(1, 2)).toBeLessThan(2.1)
  })
  it('離れかけている間に片側が消えても、首が残らない', () => {
    const m = pair(); m.run(8); nudge(m, 0.15, 0.02)
    m.w.remove(2); m.bonds.cut([{ cells: [[2, 0, 1], [2, 1, 1]] }], []); m.run(1)
    expect(m.bonds.cores).toEqual([]); expect(m.bonds.all.some(b => b.state === 'on' || b.state === 'part')).toBe(false)
  })
  for (const seed of [7, 77]) it(`無作為に落とし続けても、触れている面が離れたままにならない(${seed})`, { timeout: 30000 }, () => {
    let r = seed, drops = 0, back = 0, long = 0
    const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647, stuck = new Map<object, number>(), parted = new Set<object>()
    while (drops < 45) {
      const g = new Game(1 + Math.floor(rnd() * 1e6)), st = new Stage(new Proxy({}, { get: () => () => {} }) as never)
      let wait = 0
      while (g.phase !== 'over' && drops < 45) {
        if (g.phase === 'hold' && ++wait > 60) {
          wait = 0
          for (let i = 0; i < 4; i++) { g.rotate(Math.floor(rnd() * 3) as 0 | 1 | 2, 1); g.move(Math.floor(rnd() * 3) - 1, Math.floor(rnd() * 3) - 1) }
          if (g.release(rnd() < 0.3)) drops++
        }
        g.tick(); for (const e of g.drain()) st.handle(e, g); st.follow(g.piece)
        for (let i = 0; i < 2; i++) {
          st.step(); st.bonds.drain()
          for (const b of st.bonds.all) {
            if (b.state === 'part' && !b.loose) parted.add(b); else if (b.state === 'on' && parted.delete(b)) back++
            const n = b.state === 'part' && !b.loose && Math.abs(b.gap[b.axis]) < FUSE.near ? (stuck.get(b) ?? 0) + 1 : 0
            stuck.set(b, n); long = Math.max(long, n)
          }
        }
      }
    }
    // 揺れで離れかけて戻る場面が、実際に起きていること
    expect(back).toBeGreaterThan(0); expect(long / 120).toBeLessThan(0.3)
  })
})

describe('盤面とのつながり', () => {
  it('層が消えると消えた側の面だけが終わり、残った塊どうしの時間は引き継がれる', () => {
    const t = play('cascade')
    t.until(() => t.clears.length === 1, 900)
    const live = new Set([...t.s.world.bodies.values()].filter(b => b.mode !== 'squeeze').map(b => b.id))
    for (const b of on(t.s.bonds)) { expect(live.has(b.a.id)).toBe(true); expect(live.has(b.b.id)).toBe(true) }
    expect(on(t.s.bonds).filter(b => b.age > 0.8).length).toBeGreaterThan(0)
    t.until(() => t.g.phase === 'supply', 900)
  })
  it('切り分けられても、残る面は一枚も欠けず、両側のマス・向き・時間を保つ', () => {
    const t = play('cascade'); let was: { a: V3; b: V3; axis: number; age: number }[] = []
    // 消える直前の刻みの記録を持っておく
    while (!t.clears.length) { was = on(t.s.bonds).map(b => ({ a: b.a.world, b: b.b.world, axis: b.axis, age: b.age })); t.tick() }
    const gone = new Set(t.pours[0]!.gone.flatMap(g => g.cells.map(c => c.join()))), rest = was.filter(q => !gone.has(q.a.join()) && !gone.has(q.b.join()))
    const now = new Map(on(t.s.bonds).map(b => [`${b.a.world}|${b.b.world}|${b.axis}`, b.age]))
    expect(rest.length).toBeGreaterThan(0)
    for (const q of rest) { const age = now.get(`${q.a}|${q.b}|${q.axis}`); expect(age, `${q.a}-${q.b}`).toBeDefined(); expect(Math.abs(age! - q.age)).toBeLessThan(0.03) }
  })
  it('やり直すと、触れていた記録も糸も残らない', () => {
    const t = play('cascade'); t.until(() => t.clears.length === 1, 900)
    t.s.reset()
    expect([t.s.bonds.all.length, t.s.bonds.cores.length, t.s.bonds.drain().length]).toEqual([0, 0, 0])
  })
  it('8割埋まった盤面で触れ続けても、記録は面の数を超えて増えない', () => {
    const blobs: V3[][] = []
    // 6段のうち5段弱。2マスの塊を互い違いに積む
    for (let y = 0; y < 5; y++) for (let z = 0; z < 4; z++) for (let i = 0; i < 2; i++) if (y < 4 || z < 3) blobs.push(y % 2 ? [[z, y, i * 2], [z, y, i * 2 + 1]] : [[i * 2, y, z], [i * 2 + 1, y, z]])
    const m = set(...blobs)
    m.run(2)
    const n = m.bonds.all.length, stamp = m.bonds.stamp
    expect(n).toBeGreaterThan(60)
    m.run(10)
    expect(m.bonds.all.length).toBe(n); expect(m.bonds.stamp).toBe(stamp); expect(m.bonds.cores.length).toBe(0)
    let most = 0
    for (let i = 0; i < 60; i++) { const f = performance.now(); m.bonds.step(m.w.bodies.values(), m.w.time); most += performance.now() - f }
    expect(most / 60).toBeLessThan(1)
  })
  it('融け合いは、盤面の結果も消える刻みも変えない', () => {
    for (const id of ['rear-corner', 'cascade', 'two-at-once']) {
      const run = (off: boolean) => { const t = play(id); if (off) t.s.bonds.step = () => {}; t.until(() => t.g.phase === 'supply', 1500); return [t.clears, t.refalls, t.g.cleared, [...t.g.board.blobs.values()].map(b => [b.id, b.cells])] }
      expect(run(false)).toEqual(run(true))
    }
  })
})
