import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three'
import { Grip, probe, reach, type Eye, type Point } from '../src/app/grip'
import { Game } from '../src/game/game'
import type { V3 } from '../src/game/types'
import { CameraRig } from '../src/render/camera'
import { POINTER, RULES } from '../src/tuning'

/** 実際のカメラで、盤面の点と画面の点を行き来する */
function scene(turn = 0, top = false, w = 390, h = 844) {
  const rig = new CameraRig(); rig.turn = turn; rig.top = top; rig.frameTop = 7.3; rig.pad.bottom = 150
  rig.snap(); rig.update(0, w, h)
  const eye = (): Eye => {
    const { cam } = rig, m = cam.matrixWorld.clone().multiply(cam.projectionMatrixInverse), o = cam.position.clone()
    return (x, y) => { const v = new Vector3((x / w) * 2 - 1, 1 - (y / h) * 2, 0.5).applyMatrix4(m).sub(o).normalize(); return { o: [o.x, o.y, o.z], d: [v.x, v.y, v.z] } }
  }
  const at = (x: number, y: number, z: number): [number, number] => { const v = new Vector3(x, y, z).project(rig.cam); return [(v.x + 1) / 2 * w, (1 - v.y) / 2 * h] }
  return { rig, eye, at }
}
function setup(turn = 0, top = false, start: { x: number; z: number } = { x: 1, z: 1 }) {
  const s = scene(turn, top), game = new Game(1), log: string[] = []
  game.hold('bar', 0, start)
  for (let i = 0; i < 90; i++) game.tick()
  const host = { game, playing: true, eye: s.eye, slide: (a: number) => { log.push('slide' + a.toFixed(2)); s.rig.drag = a }, turn: (k: number) => { log.push('turn' + k) }, far: () => { log.push('far') } }
  const grip = new Grip(host)
  const e = (p: readonly [number, number], time = 0, touch = true, id = 1): Point => ({ id, x: p[0], y: p[1], touch, time })
  const pos = () => [game.piece!.x, game.piece!.z]
  return { ...s, game, grip, host, log, e, pos, p: game.piece! }
}
/** 画面の近い所から遠い所まで、細かく引く */
function drag(k: ReturnType<typeof setup>, a: readonly [number, number], b: readonly [number, number], touch = true, up = true) {
  k.grip.down(k.e(a, 0, touch))
  for (let i = 1; i <= 24; i++) k.grip.move(k.e([a[0] + (b[0] - a[0]) * i / 24, a[1] + (b[1] - a[1]) * i / 24], i * 16, touch))
  if (up) k.grip.up(k.e(b, 500, touch))
}
const VIEWS = [false, true].flatMap(top => [0, 1, 2, 3].map(turn => [turn, top] as const))

describe('箱の中を引く', () => {
  it.each(VIEWS)('方位%i 真上%s: 盤面で引いた分だけ動き、離しても落ちない', (turn, top) => {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1]] as const) {
      const k = setup(turn, top)
      drag(k, k.at(1.5, 0, 1.5), k.at(1.5 + dx, 0, 1.5 + dz))
      expect(k.pos()).toEqual([1 + dx, 1 + dz])
      expect(k.game.phase).toBe('hold'); expect(k.log).toEqual([])
    }
  })
  it('空いた所から引き始めても、ピースは指の位置へ飛ばない', () => {
    const k = setup(), a = k.at(3.5, 0, 3.5)
    k.grip.down(k.e(a)); k.grip.move(k.e([a[0] + POINTER.slackTouch + 1, a[1]], 16))
    expect(k.pos()).toEqual([1, 1])
  })
  it('つかんだピースは、つかんだ点が指の下に残る', () => {
    const k = setup(), y = k.p.at.p[1], from = k.at(1.5, y, 1.5)
    expect(k.grip.look(k.eye(), ...from)?.kind).toBe('piece')
    drag(k, from, k.at(0.5, y, 2.5))
    expect(k.pos()).toEqual([0, 2])
  })
  it('遊びの内側では動かない。指はマウスより広い', () => {
    for (const [touch, slack] of [[true, POINTER.slackTouch], [false, POINTER.slackMouse]] as const) {
      const k = setup(), a = k.at(1.5, 0, 1.5)
      // マスの幅より遊びが小さいので、角度の変化で見る
      const out: [number, number] = [4, 700]
      k.grip.down(k.e(out, 0, touch)); expect(k.grip.mode).toBe('turn')
      k.grip.move(k.e([out[0] + slack - 0.5, out[1]], 16, touch)); expect(k.log).toEqual([])
      k.grip.move(k.e([out[0] + slack + 1, out[1]], 32, touch)); expect(k.log).toHaveLength(1)
      expect(a).toHaveLength(2)
    }
    expect(POINTER.slackTouch).toBeGreaterThan(POINTER.slackMouse)
  })
  it('マスの境目で震えても往復しない', () => {
    const k = setup(0, true), a = k.at(1.5, 0, 3.5), poses: string[] = []
    k.grip.down(k.e(a))
    for (let i = 0; i < 40; i++) { k.grip.move(k.e(k.at(2.02 + (i % 2 ? 0.05 : -0.05), 0, 3.5), 16 * i)); poses.push(k.pos().join()) }
    expect(new Set(poses).size).toBe(1)
    for (let i = 0; i < 40; i++) { k.grip.move(k.e(k.at(2.12 + (i % 2 ? 0.05 : -0.05), 0, 3.5), 700 + 16 * i)); poses.push(k.pos().join()) }
    expect(poses.filter((v, i) => i && v !== poses[i - 1])).toHaveLength(1)
  })
  it('山を越えて構えが上がっても、途中で視点が寄っても、移動量が跳ねない', () => {
    const k = setup(), a = k.at(0.5, 0, 1.5), b = k.at(2.5, 0, 1.5)
    k.game.moveTo(0, 1)
    k.grip.down(k.e(a))
    const seen: number[] = []
    for (let i = 1; i <= 60; i++) {
      if (i === 20) { for (let y = 0; y < 4; y++) k.game.board.add([[1, y, 1]], 1); k.rig.frameTop = 9.5 }
      k.game.tick(); k.rig.update(1 / 60, 390, 844)
      k.grip.move(k.e([a[0] + (b[0] - a[0]) * i / 60, a[1] + (b[1] - a[1]) * i / 60], i * 16)); seen.push(k.p.x)
    }
    expect(k.p.x).toBe(2)
    expect(seen.every((v, i) => !i || (v >= seen[i - 1]! && v - seen[i - 1]! <= 1))).toBe(true)
  })
  it.each(VIEWS)('方位%i 真上%s: 持ち替えながら、四隅のどこへでも届く', (turn, top) => {
    for (const [x, z] of [[0, 0], [3, 0], [0, 3], [3, 3]] as const) {
      const k = setup(turn, top)
      k.game.rotate(2, 1)   // 1マスの足場にして隅まで入れる
      for (let i = 0; i < 6; i++) {
        const dx = Math.sign(x - k.p.x), dz = Math.sign(z - k.p.z)
        if (dx || dz) drag(k, k.at(2, 0, 2), k.at(2 + dx, 0, 2 + dz))
      }
      const cols = new Set(k.game.target()!.cells.map(c => `${c[0]},${c[2]}`))
      expect(cols.has(`${x},${z}`)).toBe(true)
    }
  })
  it('引いている途中で回しても、壁で押し戻された分だけずれず、続きから動く', () => {
    const k = setup(0, true, { x: 0, z: 1 }), from = k.at(1.5, 0, 1.5)
    k.grip.down(k.e(from)); k.grip.move(k.e(k.at(1.8, 0, 1.5), 16))
    k.game.rotate(1, 1); const x = k.p.x, z = k.p.z
    k.grip.move(k.e(k.at(1.85, 0, 1.5), 32)); expect(k.pos()).toEqual([x, z])
  })
})

describe('短い一押しで列を選ぶ', () => {
  const tap = (k: ReturnType<typeof setup>, at: readonly [number, number], ms = 90) => { k.grip.down(k.e(at)); k.grip.up(k.e(at, ms)) }
  it.each(VIEWS)('方位%i 真上%s: どの空列を押しても、その列にかかる', (turn, top) => {
    for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) {
      const k = setup(turn, top, { x: x < 2 ? 2 : 0, z: z < 2 ? 3 : 0 }), at = k.at(x + 0.5, 0, z + 0.5)
      if (k.grip.look(k.eye(), ...at)?.kind === 'piece') continue
      tap(k, at)
      expect(k.game.target()!.cells.some(c => c[0] === x && c[2] === z)).toBe(true)
      expect(k.game.phase).toBe('hold')
    }
  })
  it('手前の山は、見えている上面と側面でその列になる', () => {
    const { eye, at } = scene(), h = [0, 1, 2, 3].map(z => [0, 1, 2, 3].map(x => (x === 2 && z === 2 ? 3 : 0)))
    expect(probe(eye()(...at(2.5, 3, 2.5)), h)).toMatchObject({ kind: 'column', x: 2, z: 2 })
    expect(probe(eye()(...at(2.5, 1.2, 3)), h)).toMatchObject({ kind: 'column', x: 2, z: 2 })
    // 山に隠れた床ではなく、手前に見えている面を選ぶ
    const back = probe(eye()(...at(1.6, 0, 1)), h)!
    expect([back.x, back.z]).toEqual([2, 2])
  })
  it('長く押しただけ、ピースの上、箱の外では動かない', () => {
    const k = setup()
    tap(k, k.at(3.5, 0, 3.5), POINTER.tapMs + 1); expect(k.pos()).toEqual([1, 1])
    tap(k, k.at(1.5, k.p.at.p[1], 1.5)); expect(k.pos()).toEqual([1, 1])
    tap(k, [3, 700]); expect(k.pos()).toEqual([1, 1]); expect(k.log).toEqual(['slide0.00'])
  })
  it('この向きでは届かない列なら、別の列へ動かさずに知らせる', () => {
    // 2×2の一角が欠けた形。欠けた側の隅には、どこへ置いてもかからない
    const rel: V3[] = [[0, 0, 0], [1, 0, 0], [0, 0, 1]]
    expect(reach(rel, 3, 3, { x: 0, z: 0 })).toBeNull()
    expect(reach(rel, 0, 0, { x: 2, z: 2 })).toEqual({ x: 0, z: 0 })
    const k = setup(0, true, { x: 0, z: 0 })
    k.game.hold('elbow', 0, { x: 0, z: 0 }); for (let i = 0; i < 90; i++) k.game.tick()
    const cols = k.game.relCells(k.game.piece!), corner = [[0, 0], [3, 0], [0, 3], [3, 3]].find(([x, z]) => !reach(cols, x!, z!, k.game.piece!))
    if (corner) {
      const was = k.pos(); tap(k, k.at(corner[0]! + 0.5, 0, corner[1]! + 0.5))
      expect(k.pos()).toEqual(was); expect(k.log).toEqual(['far'])
    }
  })
})

describe('離したあとと取り消し', () => {
  it('落としたあとの古い指では、次のピースが動かない', () => {
    const k = setup(), a = k.at(1.5, 0, 1.5)
    drag(k, a, k.at(2.5, 0, 1.5), true, false)
    expect(k.pos()).toEqual([2, 1])
    expect(k.game.release(false)).toBe(true); expect(k.game.release(false)).toBe(false)
    k.grip.move(k.e(k.at(0.5, 0, 1.5), 600))
    for (let i = 0; i < 400 && !(k.game.phase === 'hold' && k.game.piece !== k.p); i++) k.game.tick()
    const next = k.pos()
    k.grip.move(k.e(k.at(3.5, 0, 3.5), 5000)); k.grip.up(k.e(k.at(3.5, 0, 3.5), 5010))
    expect(k.pos()).toEqual(next); expect(k.game.drops).toBe(1)
    expect(k.game.board.blobs.size).toBe(1)
    drag(k, k.at(2, 0, 2), k.at(2, 0, 3)); expect(k.pos()).not.toEqual(next)
  })
  it('ピースのない間に触れた指は、現れたピースも箱も動かさない', () => {
    const k = setup(); k.game.release(false)
    for (let i = 0; i < 300 && k.game.phase !== 'supply'; i++) k.game.tick()
    k.grip.down(k.e(k.at(2, 0, 2))); expect(k.grip.mode).toBe('idle')
    for (let i = 0; i < RULES.supplyWait + 60; i++) k.game.tick()
    const next = k.pos()
    k.grip.move(k.e(k.at(3.5, 0, 2), 2000)); k.grip.up(k.e(k.at(3.5, 0, 2), 2010))
    expect(k.pos()).toEqual(next); expect(k.log).toEqual([])
  })
  it('二本目の指は、一本目が離れるまで何も動かさない', () => {
    const k = setup(0, true)
    expect(k.grip.down(k.e(k.at(1.5, 0, 1.5)))).toBe(true)
    expect(k.grip.down(k.e([3, 700], 5, true, 2))).toBe(false)
    k.grip.move(k.e([200, 700], 30, true, 2)); k.grip.up(k.e([200, 700], 60, true, 2))
    expect(k.log).toEqual([]); expect(k.grip.mode).toBe('piece')
  })
  it('取り消すと仮の角度が戻り、離しても回らない', () => {
    const k = setup()
    k.grip.down(k.e([10, 700])); k.grip.move(k.e([150, 700], 30))
    expect(k.rig.drag).not.toBe(0)
    k.grip.cancel(99); expect(k.grip.mode).toBe('turn')
    k.grip.cancel(); expect(k.rig.drag).toBe(0); expect(k.grip.mode).toBeNull()
    k.grip.move(k.e([260, 700], 60)); k.grip.up(k.e([260, 700], 90))
    expect(k.log.some(v => v.startsWith('turn'))).toBe(false); expect(k.rig.drag).toBe(0)
  })
  it('箱の外を払うと、指の向きに90°だけ回る', () => {
    for (const [dx, want] of [[120, 'turn-1'], [-120, 'turn1'], [30, null]] as const) {
      const k = setup(), a: [number, number] = [dx < 0 ? 380 : 10, 700]
      drag(k, a, [a[0] + dx, 700])
      expect(k.log.find(v => v.startsWith('turn')) ?? null).toBe(want); expect(k.pos()).toEqual([1, 1])
    }
  })
})
