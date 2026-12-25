import { RULES } from '../tuning'
import { SHAPES, type Mat, type ShapeName } from './shapes'
import { SIZE } from './types'

export type Quat = [number, number, number, number]

export function quatToMat(q: Readonly<Quat>, m: Float64Array | number[]): void {
  const [x, y, z, w] = q
  m[0] = 1 - 2 * (y * y + z * z); m[1] = 2 * (x * y - z * w); m[2] = 2 * (x * z + y * w)
  m[3] = 2 * (x * y + z * w); m[4] = 1 - 2 * (x * x + z * z); m[5] = 2 * (y * z - x * w)
  m[6] = 2 * (x * z - y * w); m[7] = 2 * (y * z + x * w); m[8] = 1 - 2 * (x * x + y * y)
}
export function matToQuat(m: readonly number[]): Quat {
  const t = m[0]! + m[4]! + m[8]!
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2
    return [(m[7]! - m[5]!) / s, (m[2]! - m[6]!) / s, (m[3]! - m[1]!) / s, s / 4]
  }
  if (m[0]! > m[4]! && m[0]! > m[8]!) {
    const s = Math.sqrt(1 + m[0]! - m[4]! - m[8]!) * 2
    return [s / 4, (m[1]! + m[3]!) / s, (m[2]! + m[6]!) / s, (m[7]! - m[5]!) / s]
  }
  if (m[4]! > m[8]!) {
    const s = Math.sqrt(1 + m[4]! - m[0]! - m[8]!) * 2
    return [(m[1]! + m[3]!) / s, s / 4, (m[5]! + m[7]!) / s, (m[2]! - m[6]!) / s]
  }
  const s = Math.sqrt(1 + m[8]! - m[0]! - m[4]!) * 2
  return [(m[2]! + m[6]!) / s, (m[5]! + m[7]!) / s, s / 4, (m[3]! - m[1]!) / s]
}
/** q を to へ割合 t だけ回す(近いほうの向きで) */
export function slerpTo(q: Quat, to: Readonly<Quat>, t: number): void {
  let d = q[0] * to[0] + q[1] * to[1] + q[2] * to[2] + q[3] * to[3]
  const s = d < 0 ? -1 : 1
  d = Math.min(1, Math.abs(d))
  const a = Math.acos(d)
  const wa = a < 1e-3 ? 1 - t : Math.sin((1 - t) * a) / Math.sin(a), wb = (a < 1e-3 ? t : Math.sin(t * a) / Math.sin(a)) * s
  let l = 0
  for (let i = 0; i < 4; i++) { q[i] = q[i]! * wa + to[i]! * wb; l += q[i]! ** 2 }
  l = 1 / Math.sqrt(l)
  for (let i = 0; i < 4; i++) q[i]! *= l
}
/** 二つの向きの開き(ラジアン) */
const angle = (a: Readonly<Quat>, b: Readonly<Quat>): number =>
  2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])))

/**
 * 構えたゼリーがいま実際にある姿勢。基準セルの中心と速さ、向き。
 * ルールがこれを刻み、柔体はそのまま受け取る。離す位置と到着予定が両者でずれない。
 */
export type Held = {
  readonly p: readonly [number, number, number]; readonly v: readonly [number, number, number]; readonly q: Readonly<Quat>
  /** 柔らかい先端が遅れてついてくる位置と速さ。山を越えたか、揺れが収まったかはこちらで見る */
  readonly tail: readonly [number, number, number]; readonly tailV: readonly [number, number, number]; readonly tailQ: Readonly<Quat>
}
/** 向かう先。横位置と向き、そこでの構えの高さ(いずれも基準セルの中心) */
export type Goal = { x: number; y: number; z: number; q: Readonly<Quat>; low?: boolean }

export const heldAt = (x: number, y: number, z: number, mat: Mat): Held => ({ p: [x, y, z], v: [0, 0, 0], q: matToQuat(mat), tail: [x, y, z], tailV: [0, 0, 0], tailQ: matToQuat(mat) })

const SAME = 0.05          // これより近い横位置は、もう着いたとみなす
const TURNED = 0.05

/**
 * いまの姿勢から目標まで横移動・回転するあいだ、下の山に触れない基準セル中心の高さ。
 * 動き終わっていれば -Infinity。山を抜けるにつれて通り道が短くなり、自然に下がる。
 */
export function clearance(heights: readonly (readonly number[])[], shape: ShapeName, from: Held, to: Goal): number {
  const [ox, , oz] = from.tail, dx = to.x - ox, dz = to.z - oz, far = Math.max(Math.abs(dx), Math.abs(dz)), turn = angle(from.tailQ, to.q)
  if (far < SAME && turn < TURNED) return -Infinity
  const steps = far < SAME ? 0 : Math.ceil(far / 0.3), turns = turn < TURNED ? 0 : 6
  const m = new Array<number>(9)
  let need = -Infinity
  for (let r = 0; r <= turns; r++) {
    const q: Quat = [...from.tailQ]
    slerpTo(q, to.q, turns ? r / turns : 1)
    quatToMat(q, m)
    // 角の丸みを引いた、傾いた立方体の外接箱
    const half = [0, 1, 2].map(i => 0.3 * (Math.abs(m[i * 3]!) + Math.abs(m[i * 3 + 1]!) + Math.abs(m[i * 3 + 2]!)) + 0.2)
    for (const c of SHAPES[shape]) {
      const cx = m[0]! * c[0] + m[1]! * c[1] + m[2]! * c[2], cy = m[3]! * c[0] + m[4]! * c[1] + m[5]! * c[2], cz = m[6]! * c[0] + m[7]! * c[1] + m[8]! * c[2]
      for (let s = 0; s <= steps; s++) {
        const k = steps ? s / steps : 1, x = ox + dx * k + cx, z = oz + dz * k + cz
        const x0 = Math.max(0, Math.floor(x - half[0]! + SAME)), x1 = Math.min(SIZE[0] - 1, Math.floor(x + half[0]! - SAME))
        const z0 = Math.max(0, Math.floor(z - half[2]! + SAME)), z1 = Math.min(SIZE[2] - 1, Math.floor(z + half[2]! - SAME))
        for (let w = z0; w <= z1; w++) for (let u = x0; u <= x1; u++) need = Math.max(need, heights[w]![u]! + half[1]! - cy)
      }
    }
  }
  return need + RULES.carryMargin
}

/** 1 tick進める。足りない高さがあるうちは、横移動と回転を待たせて先に持ち上げる。 */
export function carry(h: Held, to: Goal, safeY: number): Held {
  const N = 2, dt = 1 / RULES.tickHz / N, w = RULES.carryRate
  const p: [number, number, number] = [...h.p], v: [number, number, number] = [...h.v], q: Quat = [...h.q]
  const tail: [number, number, number] = [...h.tail], tailV: [number, number, number] = [...h.tailV], u = RULES.tailRate, tailQ: Quat = [...h.tailQ]
  const top = Math.max(to.y, safeY)
  for (let s = 0; s < N; s++) {
    const free = safeY === -Infinity ? 1 : Math.max(0, Math.min(1, 1 - (safeY - 0.04 - Math.min(p[1], tail[1])) / RULES.carryMargin))
    const goal = [p[0] + (to.x - p[0]) * free, top, p[2] + (to.z - p[2]) * free]
    for (let a = 0; a < 3; a++) {
      // 低い構えへは、先端が振れ込まない速さで下ろす
      const k = a === 1 && to.low && goal[1]! < p[1] ? RULES.lowerRate : w
      v[a]! += (k * k * (goal[a]! - p[a]!) - 2 * k * v[a]!) * dt
      if (a === 1) v[1] = Math.max(-RULES.liftSpeed, Math.min(RULES.liftSpeed, v[1]))
      p[a]! += v[a]! * dt
      tailV[a]! += (u * u * (p[a]! - tail[a]!) - 2 * u * tailV[a]!) * dt
      tail[a]! += tailV[a]! * dt
    }
    slerpTo(q, to.q, (1 - Math.exp(-dt * RULES.turnRate)) * free)
    slerpTo(tailQ, q, 1 - Math.exp(-dt * u * 0.8))
  }
  return { p, v, q, tail, tailV, tailQ }
}

/** 目標の構えに着いて、揺れなく止まっているか */
export const settled = (h: Held, to: Goal): boolean =>
  Math.abs(h.p[0] - to.x) < 0.015 && Math.abs(h.p[2] - to.z) < 0.015 && Math.abs(h.p[1] - to.y) < 0.03 &&
  Math.max(...h.tailV.map(Math.abs)) < 0.5 && Math.hypot(h.tail[0] - h.p[0], h.tail[1] - h.p[1], h.tail[2] - h.p[2]) < 0.04 && angle(h.tailQ, to.q) < 0.05
