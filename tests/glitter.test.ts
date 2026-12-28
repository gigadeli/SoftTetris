import { describe, expect, it } from 'vitest'
import { SoftBody } from '../src/physics/body'
import { unbend } from '../src/render/glitter'
import { BATTLE, GLITTER, JELLIES, QUALITY } from '../src/tuning'

const PLATE = [[0, 0, 0], [1, 0, 0], [0, 0, 1], [1, 0, 1]] as const
const back = (m: ArrayLike<number>, p: readonly number[]): number[] => [0, 1, 2].map(r => m[r * 4]! * p[0]! + m[r * 4 + 1]! * p[1]! + m[r * 4 + 2]! * p[2]! + m[r * 4 + 3]!)
const moved = (b: SoftBody, f: (p: number[]) => number[]): Float64Array => Float64Array.from(Array.from({ length: b.X.length / 3 }, (_, i) => f([...b.X.slice(i * 3, i * 3 + 3)])).flat())
const near = (a: readonly number[], b: readonly number[]): void => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 6))

describe('じゃまの板のラメ', () => {
  const b = new SoftBody(1, PLATE, BATTLE.color), s = Math.sin(0.7), c = Math.cos(0.7)
  it('運ばれ、傾き、潰れた板の点を、元の形の座標へ戻す', () => {
    const f = ([x, y, z]: number[]): number[] => [c * x! - s * z! + 3, y! * 0.8 + 0.1 * x! + 5, s * x! + c * z! - 2], m = unbend(b.X, moved(b, f))
    for (const p of [[0, 0, 0], [2, 1, 2], [0.4, 0.9, 1.7]]) near(back(m, f(p)), p)
  })
  it('刻みの間は、描く位置に合わせて補う', () => {
    const m = unbend(b.X, moved(b, p => [p[0]!, p[1]! + 2, p[2]!]), moved(b, p => [p[0]!, p[1]! + 4, p[2]!]), 0.25)
    near(back(m, [1, 3.5, 1]), [1, 0, 1])
  })
  it('盤の座標で作り直した同じ板でも、箔の置き場所は変わらない', () => {
    const at = new SoftBody(2, PLATE.map(p => [p[0] + 2, p[1] + 3, p[2] + 1] as const), BATTLE.color)
    const m = unbend(at.X, at.X), n = unbend(b.X, moved(b, p => [p[0]! + 2, p[1]! + 3, p[2]! + 1])); near([...m], [...n])
  })
  it('潰れて厚みがなくなったら、前の値を残す', () => {
    const keep = unbend(b.X, b.X), was = [...keep]; unbend(b.X, moved(b, p => [p[0]!, 0, p[2]!]), undefined, 1, keep); expect([...keep]).toEqual(was)
  })
  it('どの画質でも、描く深さの端まで箔を探せる', () => {
    for (const q of Object.values(QUALITY)) for (const [f, on] of [[GLITTER.big[0], true], [GLITTER.fine[0], q.fine]] as const) if (on) expect(q.flakes).toBeGreaterThanOrEqual(f * GLITTER.reach * Math.sqrt(3))
  })
  it('板の色は黒で、手に持つゼリーには出ない', () => {
    const own = JELLIES[BATTLE.color]!; for (const [i, j] of JELLIES.entries()) if (i !== BATTLE.color) expect(Math.max(...own.scatter)).toBeLessThan(Math.max(...j.scatter) / 5)
    expect(BATTLE.color).toBe(JELLIES.length - 1)
  })
})
