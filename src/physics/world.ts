import { slerpTo } from '../game/carry'
import { WIDE, type BlobId, type V3 } from '../game/types'
import { PHYS, RULES } from '../tuning'
import type { SoftBody } from './body'
import { solver } from './solve'

const pairMass = (a: SoftBody, b: SoftBody): number => (a.totalMass * b.totalMass) / (a.totalMass + b.totalMass) * 1.6

/** 自由落下の先に見えている着地。音の出力が遅れる分だけ早く発音を予約するために使う */
/** again: 一度落ち着いた塊が、下を失って落ち直してきた */
export type Landing = { body: BlobId; inSec: number; contact: Contact; again: boolean }

export type Contact = {
  id: number
  pair: readonly [BlobId, BlobId | 'floor' | 'wall']
  phase: 'begin' | 'persist' | 'end'
  timeSec: number
  point: V3
  normal: V3
  approach: number
  area: number
  compression: number
  rebound: number
  /** 関わる質量(マス)。音の重さに使う */
  mass: number
}

type Touch = Contact & {
  key: number; last: number; born: number; peak: number; fresh: boolean
  sx: number; sy: number; sz: number; sa: number; sc: number; nx: number; ny: number; nz: number
}

const FLOOR = -1, WALL = -2
const smooth = (a: number, b: number, t: number): number => {
  const u = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return u * u * (3 - 2 * u)
}

/** 接触1点。相手が面なら ib は使わない。 */
export class ContactPool {
  n = 0
  cap = 512
  a: (SoftBody | null)[] = []
  b: (SoftBody | null)[] = []
  plane = new Int8Array(this.cap)
  ia = new Int32Array(this.cap * 8); wa = new Float64Array(this.cap * 8)
  ib = new Int32Array(this.cap * 8); wb = new Float64Array(this.cap * 8)
  nor = new Float64Array(this.cap * 3)
  d = new Float64Array(this.cap)
  area = new Float64Array(this.cap)
  approach = new Float64Array(this.cap)
  push = new Float64Array(this.cap)
  first = new Int32Array(this.cap)
  comp = new Float64Array(this.cap)
  grow(): void {
    this.cap *= 2
    const up = <T extends Float64Array | Int32Array | Int8Array>(o: T, k: number): T => {
      const q = new (o.constructor as new (n: number) => T)(this.cap * k); q.set(o); return q
    }
    this.plane = up(this.plane, 1)
    this.ia = up(this.ia, 8); this.wa = up(this.wa, 8); this.ib = up(this.ib, 8); this.wb = up(this.wb, 8)
    this.nor = up(this.nor, 3); this.d = up(this.d, 1); this.area = up(this.area, 1)
    this.approach = up(this.approach, 1); this.push = up(this.push, 1); this.first = up(this.first, 1); this.comp = up(this.comp, 1)
  }
}

export class World {
  readonly bodies = new Map<BlobId, SoftBody>()
  time = 0
  /** 直近の step 群で起きた接触の記録。読む側が drain する */
  private log: Contact[] = []
  private touches: Touch[] = []
  private nextTouch = 1
  private pool = new ContactPool()
  private get h(): number { return 1 / PHYS.hz / PHYS.substeps }
  private out = new Float64Array(4)
  private ti = new Int32Array(8)
  private tw = new Float64Array(8)
  private F = new Float64Array(9)
  private boxes = new Float64Array(0)
  /** 異常値を検出して復旧した回数 */
  faults = 0

  add(b: SoftBody): SoftBody { this.bodies.set(b.id, b); return b }
  remove(id: BlobId): void {
    this.bodies.delete(id)
    this.touches = this.touches.filter(t => {
      if (t.pair[0] !== id && t.pair[1] !== id) return true
      this.emit(t, 'end')
      return false
    })
  }
  clear(): void { this.bodies.clear(); this.touches = []; this.log = [] }
  drain(): Contact[] { const l = this.log; this.log = []; return l }
  wakeAll(): void { for (const b of this.bodies.values()) b.wake() }
  get activeCount(): number { let n = 0; for (const b of this.bodies.values()) if (!b.asleep) n++; return n }
  get contactCount(): number { return this.pool.n }

  /** within 秒以内に着く落下を、一つの落下につき一度だけ返す。実際の接触はこれまでどおり step が記録する */
  soon(within: number): Landing[] {
    const out: Landing[] = []
    const left = (b: SoftBody): number => Math.sqrt(2 * Math.max(0, b.fallFrom - b.fallTo) / RULES.gravity) - b.t
    let at: Map<string, SoftBody> | null = null
    for (const b of this.bodies.values()) {
      if (b.mode !== 'fall' || b.foretold || !b.collide) continue
      const inSec = left(b)
      if (inSec > within || inSec <= 0) continue
      b.foretold = true
      if (!at) {
        at = new Map()
        for (const o of this.bodies.values()) if (o.collide && o.mode !== 'held' && o.mode !== 'squeeze') for (const c of o.restCells()) at.set(c.join(), o)
      }
      // 支えてくれる相手ごとに足の数を数え、いちばん広いところで代表させる
      const feet = new Map<SoftBody | null, V3[]>()
      for (const c of b.restCells()) {
        const under = c[1] === 0 ? null : at.get([c[0], c[1] - 1, c[2]].join())
        if (under === undefined || under === b) continue
        // 相手も一緒に落ちているなら、ここではぶつからない
        if (under && under.mode === 'fall' && left(under) > inSec - 0.02) continue
        feet.set(under, [...(feet.get(under) ?? []), c])
      }
      let main: SoftBody | null | undefined, foot: V3[] = []
      for (const [o, cs] of feet) if (cs.length > foot.length) { main = o; foot = cs }
      if (main === undefined) continue
      const n = foot.length, mid = (a: 0 | 2): number => foot.reduce((s, c) => s + c[a] + 0.5, 0) / n
      out.push({ body: b.id, inSec, again: b.again, contact: {
        id: -b.id, pair: [b.id, main ? main.id : 'floor'], phase: 'begin', timeSec: this.time + inSec,
        point: [mid(0), foot[0]![1], mid(2)], normal: [0, 1, 0],
        approach: RULES.gravity * (b.t + inSec), area: n * 0.8, compression: 0, rebound: 0,
        mass: main ? pairMass(b, main) : b.totalMass,
      } })
    }
    return out
  }

  step(): void {
    const dt = 1 / PHYS.hz
    const live: SoftBody[] = []
    for (const b of this.bodies.values()) {
      b.tick0.set(b.x)
      if (b.asleep) continue
      b.t += dt
      this.poseStep(b, dt)
      this.guide(b)
      b.refresh()
      live.push(b)
    }
    this.collect(live)
    // 速い解が使える端末では任せる。どちらで解いても、結果は末尾の桁まで同じ
    if (solver.on) solver.run(live, this.pool, this.h)
    else for (let s = 0; s < PHYS.substeps; s++) this.substep(live, s)
    this.time += dt
    for (const b of live) this.check(b)
    this.track()
    for (const b of live) this.rest(b, dt)
  }

  /** 姿勢の目標を動かす。構え中はルールの姿勢を受け取り、落下中は自由落下。 */
  private poseStep(b: SoftBody, dt: number): void {
    if (b.mode === 'held') {
      if (b.aimLeft > 0) {
        const k = 1 / b.aimLeft--
        for (let a = 0; a < 3; a++) b.pos[a]! += (b.aimPos[a]! - b.pos[a]!) * k
        slerpTo(b.q, b.aimQ, k)
      }
    } else if (b.mode === 'fall') {
      b.pos[1] = Math.max(b.fallTo, b.fallFrom - 0.5 * RULES.gravity * b.t * b.t)
      for (const a of [0, 2] as const) b.pos[a] += (b.aimPos[a] - b.pos[a]) * (1 - Math.exp(-dt * 30))
      slerpTo(b.q, b.aimQ, 1 - Math.exp(-dt * 30))
      if (b.pos[1] <= b.fallTo) { b.pos = [...b.aimPos]; b.q = [...b.aimQ]; b.enter('rest') }
    }
    b.updateGoal()
  }

  /** 配置姿勢へ弱く引き戻す力。全体の位置・傾きと、個々の粒子を別々に扱う。 */
  private guide(b: SoftBody): void {
    const { x, v, goal, goal0, mass, acc, n } = b
    const hz = PHYS.hz
    let node: number, rigid: number, grav = PHYS.gravity
    if (b.mode === 'held') { node = PHYS.heldRim; rigid = 0; grav *= PHYS.heldGravity }
    else if (b.mode === 'fall') { node = PHYS.fallNode; rigid = PHYS.fallRigid }
    else {
      const r = smooth(PHYS.restRampFrom, PHYS.restRampTo, b.t)
      node = PHYS.restNode0 + (PHYS.restNode1 - PHYS.restNode0) * r
      rigid = PHYS.restRigid0 + (PHYS.restRigid1 - PHYS.restRigid0) * r
    }
    const z2 = 2 * PHYS.poseDamping
    let cx = 0, cy = 0, cz = 0, ux = 0, uy = 0, uz = 0, gx = 0, gy = 0, gz = 0, wx = 0, wy = 0, wz = 0
    for (let i = 0; i < n; i++) {
      const m = mass[i]!, j = i * 3
      cx += m * x[j]!; cy += m * x[j + 1]!; cz += m * x[j + 2]!
      ux += m * v[j]!; uy += m * v[j + 1]!; uz += m * v[j + 2]!
      gx += m * goal[j]!; gy += m * goal[j + 1]!; gz += m * goal[j + 2]!
      wx += m * goal0[j]!; wy += m * goal0[j + 1]!; wz += m * goal0[j + 2]!
    }
    const M = 1 / b.totalMass
    cx *= M; cy *= M; cz *= M; ux *= M; uy *= M; uz *= M; gx *= M; gy *= M; gz *= M; wx *= M; wy *= M; wz *= M
    b.comV[0] = ux; b.comV[1] = uy; b.comV[2] = uz
    let ax = 0, ay = 0, az = 0, tx = 0, ty = 0, tz = 0, ox = 0, oy = 0, oz = 0
    if (rigid > 0) {
      // 全体の並進と回転のずれだけを戻す。曲がりや波打ちは残る
      let sx = 0, sy = 0, sz = 0, lx = 0, ly = 0, lz = 0
      let xx = 1e-6, yy = 1e-6, zz = 1e-6, xy = 0, xz = 0, yz = 0
      for (let i = 0; i < n; i++) {
        const m = mass[i]!, j = i * 3
        const px = x[j]! - cx, py = x[j + 1]! - cy, pz = x[j + 2]! - cz
        const qx = goal[j]! - gx, qy = goal[j + 1]! - gy, qz = goal[j + 2]! - gz
        sx += m * (py * qz - pz * qy); sy += m * (pz * qx - px * qz); sz += m * (px * qy - py * qx)
        const vx = v[j]! - ux, vy = v[j + 1]! - uy, vz = v[j + 2]! - uz
        lx += m * (py * vz - pz * vy); ly += m * (pz * vx - px * vz); lz += m * (px * vy - py * vx)
        xx += m * (py * py + pz * pz); yy += m * (px * px + pz * pz); zz += m * (px * px + py * py)
        xy -= m * px * py; xz -= m * px * pz; yz -= m * py * pz
      }
      const c00 = yy * zz - yz * yz, c01 = xz * yz - xy * zz, c02 = xy * yz - xz * yy
      const c11 = xx * zz - xz * xz, c12 = xy * xz - xx * yz, c22 = xx * yy - xy * xy
      const id = 1 / (xx * c00 + xy * c01 + xz * c02)
      const k = rigid * rigid, c = z2 * rigid
      ox = (c00 * lx + c01 * ly + c02 * lz) * id; oy = (c01 * lx + c11 * ly + c12 * lz) * id; oz = (c02 * lx + c12 * ly + c22 * lz) * id
      tx = k * (c00 * sx + c01 * sy + c02 * sz) * id - c * ox
      ty = k * (c01 * sx + c11 * sy + c12 * sz) * id - c * oy
      tz = k * (c02 * sx + c12 * sy + c22 * sz) * id - c * oz
      ax = k * (gx - cx) + c * ((gx - wx) * hz - ux)
      ay = k * (gy - cy) + c * ((gy - wy) * hz - uy)
      az = k * (gz - cz) + c * ((gz - wz) * hz - uz)
    }
    const drag = PHYS.drag + (b.mode === 'rest' ? PHYS.settleDrag * smooth(PHYS.settleFrom, PHYS.settleTo, b.t) : 0)
    for (let i = 0; i < n; i++) {
      const j = i * 3
      const w = b.mode === 'held' ? node + (PHYS.heldPivot - node) * b.hold[i]! : node
      const k = w * w, c = (b.mode === 'held' ? 0.62 : z2) * w
      const px = x[j]! - cx, py = x[j + 1]! - cy, pz = x[j + 2]! - cz
      acc[j] = ax + ty * pz - tz * py + k * (goal[j]! - x[j]!) + c * ((goal[j]! - goal0[j]!) * hz - v[j]!) - drag * v[j]!
      acc[j + 1] = ay + tz * px - tx * pz + k * (goal[j + 1]! - x[j + 1]!) + c * ((goal[j + 1]! - goal0[j + 1]!) * hz - v[j + 1]!) - drag * v[j + 1]! - grav
      acc[j + 2] = az + tx * py - ty * px + k * (goal[j + 2]! - x[j + 2]!) + c * ((goal[j + 2]! - goal0[j + 2]!) * hz - v[j + 2]!) - drag * v[j + 2]!
    }
  }

  // ---- 接触の収集 ----

  private collect(live: SoftBody[]): void {
    const P = this.pool
    P.n = 0
    const all = [...this.bodies.values()]
    for (const b of live) if (b.mode !== 'held') this.planes(b)
    // 外接箱と速さだけを詰めて並べ、離れた組を先に落とす
    if (this.boxes.length < all.length * 9) this.boxes = new Float64Array(all.length * 18)
    const B = this.boxes
    all.forEach((b, i) => { B.set(b.aabb, i * 9); for (let k = 0; k < 3; k++) B[i * 9 + 6 + k] = Math.abs(b.comV[k]!) })
    for (let i = 0; i < all.length; i++) {
      const a = all[i]!, p = i * 9
      if (!a.collide || a.mode === 'held') continue
      next: for (let j = i + 1; j < all.length; j++) {
        const q = j * 9
        for (let k = 0; k < 3; k++) {
          const r = Math.max(B[p + 6 + k]!, B[q + 6 + k]!) / PHYS.hz * 1.5 + 0.06
          if (!(B[p + k]! - r < B[q + k + 3]! && B[q + k]! - r < B[p + k + 3]!)) continue next
        }
        const b = all[j]!
        if ((a.asleep && b.asleep) || !b.collide || b.mode === 'held') continue
        this.pairInto(a, b)
        this.pairInto(b, a)
      }
    }
    // 眠っている相手に勢いよく触れたら起こし、受け側も一緒に解く
    for (let c = 0; c < P.n; c++) {
      const a = P.a[c]!, b = P.b[c]!
      if (!b || P.approach[c]! < PHYS.wakeSpeed || P.d[c]! > 0.03) continue
      for (const s of [a, b]) {
        if (s.asleep) {
          s.wake(); this.guide(s); live.push(s)
          this.planes(s)
        }
        if (P.approach[c]! > 1.2 && s.mode === 'rest' && s.t > 0.14) s.t = P.approach[c]! > 3 ? 0.14 : Math.min(s.t, 0.45)
      }
    }
  }

  private planes(b: SoftBody): void {
    const reach = 0.02, t = 1.5 / PHYS.hz, { sPos, sVel, sN } = b
    for (let i = 0; i < sN; i++) {
      const x = sPos[i * 3]!, y = sPos[i * 3 + 1]!, z = sPos[i * 3 + 2]!
      const vx = sVel[i * 3]!, vy = sVel[i * 3 + 1]!, vz = sVel[i * 3 + 2]!
      if (y + Math.min(0, vy) * t < reach) this.planeContact(b, i, 0, 1, 0, y, -vy, FLOOR)
      if (x + Math.min(0, vx) * t < reach) this.planeContact(b, i, 1, 0, 0, x, -vx, WALL)
      if (WIDE - x - Math.max(0, vx) * t < reach) this.planeContact(b, i, -1, 0, 0, WIDE - x, vx, WALL)
      if (z + Math.min(0, vz) * t < reach) this.planeContact(b, i, 0, 0, 1, z, -vz, WALL)
      if (WIDE - z - Math.max(0, vz) * t < reach) this.planeContact(b, i, 0, 0, -1, WIDE - z, vz, WALL)
    }
  }

  private planeContact(b: SoftBody, i: number, nx: number, ny: number, nz: number, d: number, app: number, plane: number): void {
    const P = this.pool
    if (P.n >= P.cap) P.grow()
    const c = P.n++
    P.a[c] = b; P.b[c] = null; P.plane[c] = plane
    for (let e = 0; e < 8; e++) { P.ia[c * 8 + e] = b.sIdx[i * 8 + e]!; P.wa[c * 8 + e] = b.sW[i * 8 + e]! }
    P.nor[c * 3] = nx; P.nor[c * 3 + 1] = ny; P.nor[c * 3 + 2] = nz
    P.d[c] = d; P.area[c] = b.sArea[i]!; P.approach[c] = app; P.push[c] = 0; P.first[c] = -1
    P.comp[c] = 0
  }

  /** a の表面標本が b の変形後の体に触れるかを、b の静止座標へ引き戻して調べる */
  private pairInto(a: SoftBody, b: SoftBody): void {
    const P = this.pool, R = b.R, { ti, tw, out, F } = this
    const m = 0.022
    const dvx = b.comV[0]! - a.comV[0]!, dvy = b.comV[1]! - a.comV[1]!, dvz = b.comV[2]! - a.comV[2]!
    const sweep = (Math.abs(dvx) + Math.abs(dvy) + Math.abs(dvz)) / PHYS.hz * 1.3
    const r = m + sweep, { sPos, sN } = a, { aabb, x: bx, pos: [bpx, bpy, bpz], pivot: [vx, vy, vz] } = b
    const x0 = aabb[0]! - r, y0 = aabb[1]! - r, z0 = aabb[2]! - r, x1 = aabb[3]! + r, y1 = aabb[4]! + r, z1 = aabb[5]! + r
    for (let i = 0; i < sN; i++) {
      const x = sPos[i * 3]!, y = sPos[i * 3 + 1]!, z = sPos[i * 3 + 2]!
      if (x < x0 || y < y0 || z < z0 || x > x1 || y > y1 || z > z1) continue
      let ex = x - bpx, ey = y - bpy, ez = z - bpz
      let X = vx + R[0]! * ex + R[3]! * ey + R[6]! * ez
      let Y = vy + R[1]! * ex + R[4]! * ey + R[7]! * ez
      let Z = vz + R[2]! * ex + R[5]! * ey + R[8]! * ez
      for (let it = 0; it < 4; it++) {
        b.embed(X, Y, Z, ti, tw, 0)
        ex = x; ey = y; ez = z
        for (let e = 0; e < 8; e++) { const w = tw[e]!, j = ti[e]! * 3; ex -= w * bx[j]!; ey -= w * bx[j + 1]!; ez -= w * bx[j + 2]! }
        if (ex * ex + ey * ey + ez * ez < 6e-7) break
        X += R[0]! * ex + R[3]! * ey + R[6]! * ez
        Y += R[1]! * ex + R[4]! * ey + R[7]! * ez
        Z += R[2]! * ex + R[5]! * ey + R[8]! * ez
        if (it === 1 && b.gap(X, Y, Z) > r + 0.12) break
      }
      b.shape.eval(X, Y, Z, out)
      const d = out[0]!
      if (d > r || d < -0.45) continue
      const nx = out[1]!, ny = out[2]!, nz = out[3]!
      if (P.n >= P.cap) P.grow()
      const c = P.n
      b.embed(X - d * nx, Y - d * ny, Z - d * nz, P.ib, P.wb, c * 8)
      b.gradient(P.ib, c * 8, F)
      // 法線は余因子行列で運ぶ
      let wx = (F[4]! * F[8]! - F[5]! * F[7]!) * nx + (F[5]! * F[6]! - F[3]! * F[8]!) * ny + (F[3]! * F[7]! - F[4]! * F[6]!) * nz
      let wy = (F[2]! * F[7]! - F[1]! * F[8]!) * nx + (F[0]! * F[8]! - F[2]! * F[6]!) * ny + (F[1]! * F[6]! - F[0]! * F[7]!) * nz
      let wz = (F[1]! * F[5]! - F[2]! * F[4]!) * nx + (F[2]! * F[3]! - F[0]! * F[5]!) * ny + (F[0]! * F[4]! - F[1]! * F[3]!) * nz
      const l = Math.hypot(wx, wy, wz)
      if (!(l > 1e-6)) continue
      wx /= l; wy /= l; wz /= l
      let bvx = 0, bvy = 0, bvz = 0
      for (let e = 0; e < 8; e++) {
        const w = P.wb[c * 8 + e]!, j = P.ib[c * 8 + e]! * 3
        bvx += w * b.v[j]!; bvy += w * b.v[j + 1]!; bvz += w * b.v[j + 2]!
        P.ia[c * 8 + e] = a.sIdx[i * 8 + e]!; P.wa[c * 8 + e] = a.sW[i * 8 + e]!
      }
      P.n++
      P.a[c] = a; P.b[c] = b; P.plane[c] = 0
      P.nor[c * 3] = wx; P.nor[c * 3 + 1] = wy; P.nor[c * 3 + 2] = wz
      P.d[c] = d
      P.approach[c] = -(wx * (a.sVel[i * 3]! - bvx) + wy * (a.sVel[i * 3 + 1]! - bvy) + wz * (a.sVel[i * 3 + 2]! - bvz))
      // 両向きの標本が同じ面を二重に数えるため半分にする
      P.area[c] = a.sArea[i]! * 0.5
      P.push[c] = 0; P.first[c] = -1; P.comp[c] = 0
    }
  }

  // ---- 小刻みの解。solve.rs に同じ式がある。直すときは両方を直す ----

  private substep(live: SoftBody[], s: number): void {
    const h = this.h
    for (const b of live) {
      const { x, prev, v, acc } = b
      prev.set(x)
      for (let i = 0; i < x.length; i++) { const u = v[i]! + acc[i]! * h; x[i]! += u * h }
      this.edges(b)
      this.volumes(b)
    }
    this.contacts(s)
    const ih = 1 / h
    for (const b of live) {
      const { x, prev, v } = b
      for (let i = 0; i < x.length; i++) v[i] = (x[i]! - prev[i]!) * ih
    }
  }

  private edges(b: SoftBody): void {
    const { x, prev, inv, edge, edgeLen, edgeK, edgeDen } = b
    const h = this.h, g = PHYS.edgeDampTime / h
    const key = PHYS.edgeStiffness + g * 1e-3 + PHYS.substeps * 1e8
    if (b.denKey !== key) {
      b.denKey = key
      const base = b.baseK ??= edgeK.map(k => k / PHYS.edgeStiffness)
      for (let i = 0; i < edgeDen.length; i++)
        edgeDen[i] = 1 / ((1 + g) * (inv[edge[i * 2]!]! + inv[edge[i * 2 + 1]!]!) + 1 / (h * h * base[i]! * PHYS.edgeStiffness))
    }
    for (let i = 0, q = 0; i < edgeLen.length; i++, q += 2) {
      const ea = edge[q]!, ec = edge[q + 1]!, a = ea * 3, c = ec * 3
      const xa = x[a]!, ya = x[a + 1]!, za = x[a + 2]!, xc = x[c]!, yc = x[c + 1]!, zc = x[c + 2]!
      const dx = xa - xc, dy = ya - yc, dz = za - zc
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-12
      // 辺方向の変化速度に比例する粘性を同じ式に含める
      const dC = (dx * (dx - prev[a]! + prev[c]!) + dy * (dy - prev[a + 1]! + prev[c + 1]!) + dz * (dz - prev[a + 2]! + prev[c + 2]!)) / l
      const lam = (-(l - edgeLen[i]! + g * dC) * edgeDen[i]!) / l
      const pa = lam * inv[ea]!, pc = lam * inv[ec]!
      x[a] = xa + dx * pa; x[a + 1] = ya + dy * pa; x[a + 2] = za + dz * pa
      x[c] = xc - dx * pc; x[c + 1] = yc - dy * pc; x[c + 2] = zc - dz * pc
    }
  }

  /**
   * 小立方体ごとに体積を保つ。中央の四面体(1,2,4,7)と、その4面に乗る角の四面体に分け、
   * 体積と8頂点の勾配をまとめて求める。裏返りかけた四面体だけ個別に押し戻す。
   */
  private volumes(b: SoftBody): void {
    const { x, inv, hexNode, hexSide, hexVol: rest, hexVol } = b, h = this.h
    const alpha = hexVol / PHYS.bulk / (h * h)
    for (let k = 0, q = 0; k < hexSide.length; k++, q += 8) {
      const s = hexSide[k]!
      const n0 = hexNode[q]!, n1 = hexNode[q + 1]!, n2 = hexNode[q + 2]!, n3 = hexNode[q + 3]!
      const n4 = hexNode[q + 4]!, n5 = hexNode[q + 5]!, n6 = hexNode[q + 6]!, n7 = hexNode[q + 7]!
      const i0 = n0 * 3, i1 = n1 * 3, i2 = n2 * 3, i3 = n3 * 3, i4 = n4 * 3, i5 = n5 * 3, i6 = n6 * 3, i7 = n7 * 3
      // 頂点7を原点にとる
      const ox = x[i7]!, oy = x[i7 + 1]!, oz = x[i7 + 2]!
      const ax = x[i1]! - ox, ay = x[i1 + 1]! - oy, az = x[i1 + 2]! - oz
      const bx = x[i2]! - ox, by = x[i2 + 1]! - oy, bz = x[i2 + 2]! - oz
      const cx = x[i4]! - ox, cy = x[i4 + 1]! - oy, cz = x[i4 + 2]! - oz
      const px = x[i0]! - ox, py = x[i0 + 1]! - oy, pz = x[i0 + 2]! - oz
      const dx = x[i3]! - ox, dy = x[i3 + 1]! - oy, dz = x[i3 + 2]! - oz
      const ex = x[i5]! - ox, ey = x[i5 + 1]! - oy, ez = x[i5 + 2]! - oz
      const fx = x[i6]! - ox, fy = x[i6 + 1]! - oy, fz = x[i6 + 2]! - oz
      // 面の向き: a×b, b×c, c×a
      const abx = ay * bz - az * by, aby = az * bx - ax * bz, abz = ax * by - ay * bx
      const bcx = by * cz - bz * cy, bcy = bz * cx - bx * cz, bcz = bx * cy - by * cx
      const cax = cy * az - cz * ay, cay = cz * ax - cx * az, caz = cx * ay - cy * ax
      const nx = abx + bcx + cax, ny = aby + bcy + cay, nz = abz + bcz + caz
      const Vm = ax * bcx + ay * bcy + az * bcz
      const v3 = dx * abx + dy * aby + dz * abz      // 角3は面(1,2,7)の外
      const v6 = fx * bcx + fy * bcy + fz * bcz      // 角6は面(2,4,7)の外
      const v5 = ex * cax + ey * cay + ez * caz      // 角5は面(4,1,7)の外
      const v0 = px * nx + py * ny + pz * nz - Vm    // 角0は面(1,2,4)の外
      // 体積×6 = 中央 + 角4つ。静止形状で全項が同符号になるよう組む
      const V = s * (Vm * 1 + v0 - v3 - v5 - v6)
      // 勾配
      const gdx = -abx, gdy = -aby, gdz = -abz, gfx = -bcx, gfy = -bcy, gfz = -bcz, gex = -cax, gey = -cay, gez = -caz
      // u = p − (b, c, a …) をまとめて、a・b・c の偏微分を外積にする
      // dV/da = (V/∂a) : Vm の項は打ち消し合い、残りは p,d,e,f との外積
      const gax = by * pz - bz * py + (py * cz - pz * cy) - (by * dz - bz * dy) - (ey * cz - ez * cy)
      const gay = bz * px - bx * pz + (pz * cx - px * cz) - (bz * dx - bx * dz) - (ez * cx - ex * cz)
      const gaz = bx * py - by * px + (px * cy - py * cx) - (bx * dy - by * dx) - (ex * cy - ey * cx)
      const gbx = cy * pz - cz * py + (py * az - pz * ay) - (cy * fz - cz * fy) - (dy * az - dz * ay)
      const gby = cz * px - cx * pz + (pz * ax - px * az) - (cz * fx - cx * fz) - (dz * ax - dx * az)
      const gbz = cx * py - cy * px + (px * ay - py * ax) - (cx * fy - cy * fx) - (dx * ay - dy * ax)
      const gcx = ay * pz - az * py + (py * bz - pz * by) - (ay * ez - az * ey) - (fy * bz - fz * by)
      const gcy = az * px - ax * pz + (pz * bx - px * bz) - (az * ex - ax * ez) - (fz * bx - fx * bz)
      const gcz = ax * py - ay * px + (px * by - py * bx) - (ax * ey - ay * ex) - (fx * by - fy * bx)
      const hx = -(nx + gdx + gex + gfx + gax + gbx + gcx), hy = -(ny + gdy + gey + gfy + gay + gby + gcy), hz = -(nz + gdz + gez + gfz + gaz + gbz + gcz)
      const w0 = inv[n0]!, w1 = inv[n1]!, w2 = inv[n2]!, w3 = inv[n3]!, w4 = inv[n4]!, w5 = inv[n5]!, w6 = inv[n6]!, w7 = inv[n7]!
      const w = w0 * (nx * nx + ny * ny + nz * nz) + w3 * (gdx * gdx + gdy * gdy + gdz * gdz) + w5 * (gex * gex + gey * gey + gez * gez) +
        w6 * (gfx * gfx + gfy * gfy + gfz * gfz) + w1 * (gax * gax + gay * gay + gaz * gaz) + w2 * (gbx * gbx + gby * gby + gbz * gbz) +
        w4 * (gcx * gcx + gcy * gcy + gcz * gcz) + w7 * (hx * hx + hy * hy + hz * hz)
      const lam = (s * -(V / 6 - rest)) / (w / 36 + alpha) / 6
      let m = lam * w0; x[i0]! += m * nx; x[i0 + 1]! += m * ny; x[i0 + 2]! += m * nz
      m = lam * w1; x[i1]! += m * gax; x[i1 + 1]! += m * gay; x[i1 + 2]! += m * gaz
      m = lam * w2; x[i2]! += m * gbx; x[i2 + 1]! += m * gby; x[i2 + 2]! += m * gbz
      m = lam * w3; x[i3]! += m * gdx; x[i3 + 1]! += m * gdy; x[i3 + 2]! += m * gdz
      m = lam * w4; x[i4]! += m * gcx; x[i4 + 1]! += m * gcy; x[i4 + 2]! += m * gcz
      m = lam * w5; x[i5]! += m * gex; x[i5 + 1]! += m * gey; x[i5 + 2]! += m * gez
      m = lam * w6; x[i6]! += m * gfx; x[i6 + 1]! += m * gfy; x[i6 + 2]! += m * gfz
      m = lam * w7; x[i7]! += m * hx; x[i7 + 1]! += m * hy; x[i7 + 2]! += m * hz
      const lim = rest * 0.18
      if (s * Vm < lim * 2 || s * v0 < lim || s * -v3 < lim || s * -v5 < lim || s * -v6 < lim) this.guardHex(b, k, lim)
    }
  }

  private guardHex(b: SoftBody, k: number, lim: number): void {
    for (let t = 0; t < 5; t++) this.guard(b, (k * 5 + t) * 4, t === 0 ? lim * 2 : lim)
  }

  private guard(b: SoftBody, q: number, min6: number): void {
    const { x, inv, hex } = b
    const id = [hex[q]!, hex[q + 1]!, hex[q + 2]!, hex[q + 3]!]
    const [o, a, c, d] = id.map(i => i * 3) as [number, number, number, number]
    const e = (p: number): V3 => [x[p]! - x[o]!, x[p + 1]! - x[o + 1]!, x[p + 2]! - x[o + 2]!]
    const A = e(a), B = e(c), C = e(d)
    const cr = (u: V3, w: V3): V3 => [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]
    const g1 = cr(B, C), g2 = cr(C, A), g3 = cr(A, B)
    const V = A[0] * g1[0] + A[1] * g1[1] + A[2] * g1[2]
    if (V >= min6) return
    const g0: V3 = [-(g1[0] + g2[0] + g3[0]), -(g1[1] + g2[1] + g3[1]), -(g1[2] + g2[2] + g3[2])]
    const G = [g0, g1, g2, g3]
    let w = 1e-9
    G.forEach((g, i) => { w += inv[id[i]!]! * (g[0] * g[0] + g[1] * g[1] + g[2] * g[2]) })
    const lam = Math.min((min6 - V) / w, 0.01) * 0.6
    G.forEach((g, i) => { for (let r = 0; r < 3; r++) x[id[i]! * 3 + r]! += lam * inv[id[i]!]! * g[r]! })
  }

  private contacts(s: number): void {
    const P = this.pool, alpha = PHYS.contactCompliance / (this.h * this.h)
    // 偶数回と奇数回で向きを変え、片側だけに補正が偏らないようにする
    for (let q = 0; q < P.n; q++) {
      const c = s & 1 ? P.n - 1 - q : q
      const a = P.a[c]!, b = P.b[c]!, k = c * 8
      const nx = P.nor[c * 3]!, ny = P.nor[c * 3 + 1]!, nz = P.nor[c * 3 + 2]!
      let px = 0, py = 0, pz = 0, ox = 0, oy = 0, oz = 0, w = 0
      const fa = a.asleep ? 0 : 1
      for (let e = k; e < k + 8; e++) {
        const u = P.wa[e]!, i = P.ia[e]!, j = i * 3
        px += u * a.x[j]!; py += u * a.x[j + 1]!; pz += u * a.x[j + 2]!
        ox += u * a.prev[j]!; oy += u * a.prev[j + 1]!; oz += u * a.prev[j + 2]!
        w += u * u * a.inv[i]! * fa
      }
      let C: number
      if (b) {
        const fb = b.asleep ? 0 : 1
        for (let e = k; e < k + 8; e++) {
          const u = P.wb[e]!, i = P.ib[e]!, j = i * 3
          px -= u * b.x[j]!; py -= u * b.x[j + 1]!; pz -= u * b.x[j + 2]!
          ox -= u * b.prev[j]!; oy -= u * b.prev[j + 1]!; oz -= u * b.prev[j + 2]!
          w += u * u * b.inv[i]! * fb
        }
        C = nx * px + ny * py + nz * pz
      } else {
        C = nx * px + ny * py + nz * pz + (nx < 0 || nz < 0 ? WIDE : 0)
      }
      if (C >= 0) continue
      const lam = -C / (w + alpha)
      if (P.first[c]! < 0) P.first[c] = s
      P.push[c]! += lam
      // 接線方向の滑りを、押す強さに比例する範囲で止める
      let tx = px - ox, ty = py - oy, tz = pz - oz
      const tn = tx * nx + ty * ny + tz * nz
      tx -= tn * nx; ty -= tn * ny; tz -= tn * nz
      const tl = Math.sqrt(tx * tx + ty * ty + tz * tz)
      const f = tl > 1e-9 ? Math.min(1, (PHYS.friction * lam * w) / tl) / w : 0
      const ix = nx * lam - tx * f, iy = ny * lam - ty * f, iz = nz * lam - tz * f
      if (fa) for (let e = k; e < k + 8; e++) {
        const i = P.ia[e]!, u = P.wa[e]! * a.inv[i]!, j = i * 3
        a.x[j]! += u * ix; a.x[j + 1]! += u * iy; a.x[j + 2]! += u * iz
      }
      if (b && !b.asleep) for (let e = k; e < k + 8; e++) {
        const i = P.ib[e]!, u = P.wb[e]! * b.inv[i]!, j = i * 3
        b.x[j]! -= u * ix; b.x[j + 1]! -= u * iy; b.x[j + 2]! -= u * iz
      }
    }
  }

  // ---- 記録と休止 ----

  private check(b: SoftBody): void {
    let bad = false
    for (let i = 0; i < b.x.length; i++) {
      const v = b.v[i]!
      if (!(Math.abs(v) < 60)) { if (!Number.isFinite(v)) bad = true; else b.v[i] = Math.sign(v) * 60 }
    }
    if (bad) { this.faults++; b.x.set(b.goal); b.prev.set(b.goal); b.tick0.set(b.goal); b.v.fill(0) }
  }

  /** 接触点を組と場所でまとめ、開始・継続・終了の一連の出来事にする */
  private track(): void {
    const P = this.pool, dt = 1 / PHYS.hz
    for (const t of this.touches) { t.sx = t.sy = t.sz = t.sa = t.sc = t.nx = t.ny = t.nz = 0 }
    for (let c = 0; c < P.n; c++) {
      if (P.push[c]! <= 0) continue
      const a = P.a[c]!, b = P.b[c]!
      // 溶けている層は、残る塊を支えるだけの仮の体。音・くぼみ・影には出さない
      if (a.mode === 'squeeze' || b?.mode === 'squeeze') continue
      let nx = P.nor[c * 3]!, ny = P.nor[c * 3 + 1]!, nz = P.nor[c * 3 + 2]!
      let ida = a.id, idb: BlobId | 'floor' | 'wall' = b ? b.id : P.plane[c] === FLOOR ? 'floor' : 'wall'
      if (b && b.id > a.id) { ida = b.id; idb = a.id; nx = -nx; ny = -ny; nz = -nz }
      const key = ida * 4096 + (idb === 'floor' ? 4095 : idb === 'wall' ? 4094 : idb % 4094)
      let x = 0, y = 0, z = 0
      for (let e = c * 8; e < c * 8 + 8; e++) { const u = P.wa[e]!, j = P.ia[e]! * 3; x += u * a.x[j]!; y += u * a.x[j + 1]!; z += u * a.x[j + 2]! }
      let best: Touch | null = null, bd: number = PHYS.clusterRadius
      for (const t of this.touches) {
        if (t.key !== key) continue
        const d = Math.hypot(t.point[0] - x, t.point[1] - y, t.point[2] - z)
        if (d < bd || (this.time - t.born < PHYS.mergeGap && d < 2)) { bd = d; best = t }
      }
      const app = Math.max(0, P.approach[c]!)
      if (!best) {
        const m = b ? pairMass(a, b) : a.totalMass
        best = {
          id: this.nextTouch++, pair: [ida, idb], phase: 'begin', key,
          timeSec: this.time - dt + (P.first[c]! + 0.5) * this.h,
          point: [x, y, z], normal: [nx, ny, nz], approach: 0, area: 0, compression: 0, rebound: 0, mass: m,
          last: this.time, born: this.time, peak: 0, fresh: true,
          sx: 0, sy: 0, sz: 0, sa: 0, sc: 0, nx: 0, ny: 0, nz: 0,
        }
        this.touches.push(best)
      }
      const w = P.area[c]!
      best.sx += w * x; best.sy += w * y; best.sz += w * z; best.sa += w
      best.nx += w * nx; best.ny += w * ny; best.nz += w * nz
      best.sc += w * Math.max(this.squash(a, P.ia, P.wa, c, nx, ny, nz), b ? this.squash(b, P.ib, P.wb, c, nx, ny, nz) : 0)
      best.peak = Math.max(best.peak, app)
      best.last = this.time
    }
    for (const b of this.bodies.values()) b.press *= 0.88
    this.touches = this.touches.filter(t => {
      if (t.sa > 0) {
        const n = Math.hypot(t.nx, t.ny, t.nz) || 1
        t.point = [t.sx / t.sa, t.sy / t.sa, t.sz / t.sa]
        t.normal = [t.nx / n, t.ny / n, t.nz / n]
        t.area = t.sa
        t.compression = t.sc / t.sa
      } else {
        t.area = 0; t.compression *= 0.8
      }
      t.approach = t.peak
      t.peak *= 0.8
      const a = this.bodies.get(t.pair[0]), b = typeof t.pair[1] === 'number' ? this.bodies.get(t.pair[1]) : undefined
      let r = 0
      if (a) for (let i = 0; i < 3; i++) r += t.normal[i]! * (a.comV[i]! - (b ? b.comV[i]! : 0))
      t.rebound = Math.max(0, r)
      if (a) a.press = Math.max(a.press, t.compression)
      if (b) b.press = Math.max(b.press, t.compression)
      const quiet = (!a || a.asleep) && (!b || b.asleep)
      if (this.time - t.last > PHYS.releaseGrace || quiet) { this.emit(t, 'end'); return false }
      this.emit(t, t.fresh ? 'begin' : 'persist')
      t.fresh = false
      return true
    })
  }

  /** 接点の内側2段ぶんの粒子の高さの縮み */
  private squash(b: SoftBody, idx: Int32Array, w: Float64Array, c: number, nx: number, ny: number, nz: number): number {
    // 接触面に最も重い粒子から、法線に沿う静止方向へ1マス入ったところとの距離を見る
    let bi = 0, bw = -1
    for (let e = c * 8; e < c * 8 + 8; e++) if (w[e]! > bw) { bw = w[e]!; bi = idx[e]! }
    const R = b.R
    const ax = Math.abs(R[0]! * nx + R[3]! * ny + R[6]! * nz), ay = Math.abs(R[1]! * nx + R[4]! * ny + R[7]! * nz), az = Math.abs(R[2]! * nx + R[5]! * ny + R[8]! * nz)
    const m = ax > ay && ax > az ? 0 : ay > az ? 2 : 4
    let j = b.along[bi * 6 + m]!
    if (j < 0) j = b.along[bi * 6 + m + 1]!
    if (j < 0) return 0
    const x = b.x, p = bi * 3, q = j * 3
    const dx = x[p]! - x[q]!, dy = x[p + 1]! - x[q + 1]!, dz = x[p + 2]! - x[q + 2]!
    return Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy + dz * dz))
  }

  private emit(t: Touch, phase: Contact['phase']): void {
    this.log.push({
      id: t.id, pair: t.pair, phase, timeSec: phase === 'begin' ? t.timeSec : this.time, point: t.point, normal: t.normal,
      approach: t.approach, area: t.area, compression: t.compression, rebound: t.rebound, mass: t.mass,
    })
  }

  private rest(b: SoftBody, dt: number): void {
    if (b.mode !== 'rest' || b.t < PHYS.settleTo) { b.calm = 0; return }
    let m = 0
    for (let i = 0; i < b.v.length; i++) m = Math.max(m, Math.abs(b.v[i]!))
    // 積み重なった隣からの微振動がいつまでも残らないよう、時間とともに基準を緩める
    const lim = PHYS.sleepSpeed * (1 + Math.max(0, b.t - 2) * 3)
    b.calm = m < lim ? b.calm + dt : 0
    if (b.calm >= PHYS.sleepAfter) { b.asleep = true; b.v.fill(0); b.prev.set(b.x); b.tick0.set(b.x); b.comV = [0, 0, 0]; b.refresh() }
  }
}
