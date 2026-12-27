import { PerspectiveCamera, Vector3 } from 'three'
import { CAMERA } from '../tuning'

const RAD = Math.PI / 180

/** 箱の周りを90°刻みで回る望遠の視点。ピースの回転とは独立している。 */
export class CameraRig {
  readonly cam = new PerspectiveCamera(CAMERA.fov, 1, 1, 120)
  /** 90°刻みの方位。入力の「右・奥」もこれに従う */
  turn = 0
  top = false
  /** 画面に収める高さと、中心から側面までの広さ */
  frameTop = 7.6
  frameHalf = 2.35
  frameLow = -0.45
  /** 収める範囲の中心。箱の中心は (2, 2) */
  frameX = 2
  frameZ = 2
  /** 視点の基準の方位(度) */
  base: number = CAMERA.azimuth
  pad = { top: 0, bottom: 0, left: 0, right: 0 }
  dist = 26
  /** いま実際に空けている余白。pad へ寄っていく */
  private room = { top: 0, bottom: 0, left: 0, right: 0 }
  reduced = false
  private az = CAMERA.azimuth * RAD
  private el = CAMERA.elevation * RAD
  private azV = 0
  private elV = 0
  private curTop = 7.6
  readonly target = new Vector3(2, 2.6, 2)

  get azimuth(): number { return this.az }
  get elevation(): number { return this.el }
  get aimAzimuth(): number { return (this.base + this.turn * 90) * RAD }
  /** 台座スワイプ中のずらし */
  drag = 0

  /** 画面の右・奥を盤面の向き(整数)で返す */
  screenAxes(): { right: [number, number]; back: [number, number] } {
    const k = ((this.turn % 4) + 4) % 4
    // turn=0 で右=+X、奥=−Z。方位が+90°進むと視点は+X側へ回る
    const right: [number, number][] = [[1, 0], [0, -1], [-1, 0], [0, 1]]
    const back: [number, number][] = [[0, -1], [-1, 0], [0, 1], [1, 0]]
    return { right: right[k]!, back: back[k]! }
  }

  snap(): void {
    this.az = this.aimAzimuth - (this.top ? this.base * RAD : 0); this.el = (this.top ? CAMERA.topElevation : CAMERA.elevation) * RAD
    this.azV = this.elV = 0; this.curTop = this.frameTop; Object.assign(this.room, this.pad)
  }

  update(dt: number, w: number, h: number): void {
    const wantEl = (this.top ? CAMERA.topElevation : CAMERA.elevation) * RAD
    // 真上では画面の向きを盤面の軸にそろえる
    const wantAz = this.aimAzimuth - (this.top ? this.base * RAD : 0) + this.drag
    const k = this.reduced ? 30 : 9.5
    for (let left = Math.min(dt, 0.1); left > 1e-6; left -= 1 / 240) {
      const s = Math.min(left, 1 / 240)
      this.azV += (k * k * (wantAz - this.az) - 2 * k * this.azV) * s; this.az += this.azV * s
      this.elV += (k * k * (wantEl - this.el) - 2 * k * this.elV) * s; this.el += this.elV * s
    }
    this.curTop += (this.frameTop - this.curTop) * (1 - Math.exp(-dt * 2.5))
    const pad = this.room, near = this.reduced ? 1 : 1 - Math.exp(-dt * 10)
    for (const k of ['top', 'bottom', 'left', 'right'] as const) { const gap = this.pad[k] - pad[k]; pad[k] = Math.abs(gap) < 0.5 ? this.pad[k] : pad[k] + gap * near }
    const uw = Math.max(80, w - pad.left - pad.right), uh = Math.max(80, h - pad.top - pad.bottom)
    const cam = this.cam
    cam.aspect = w / h
    const ty = Math.tan((CAMERA.fov * RAD) / 2)
    // 箱と構えたピースの外形を、使える枠にちょうど収める
    const ce = Math.cos(this.el), se = Math.sin(this.el), ca = Math.cos(this.az), sa = Math.sin(this.az)
    let lo = Infinity, hi = -Infinity, wide = 0
    const F = this.frameHalf
    for (const [x, z] of [[-F, -F], [F, -F], [-F, F], [F, F]] as const) {
      const right = x * ca - z * sa, toward = x * sa + z * ca
      wide = Math.max(wide, Math.abs(right))
      for (const y of [this.frameLow, this.curTop]) {
        const v = y * ce - toward * se
        lo = Math.min(lo, v); hi = Math.max(hi, v)
      }
    }
    const mid = (lo + hi) / 2
    const need = Math.max(((hi - lo) / 2) * (h / uh), (wide * (h / uw)) * 1.0) * 1.06
    this.dist = need / ty + 1.2
    // 画面の上下方向に mid だけずらした点を見る
    this.target.set(this.frameX - mid * se * sa, mid * ce, this.frameZ - mid * se * ca)
    cam.position.set(this.target.x + sa * ce * this.dist, this.target.y + se * this.dist, this.target.z + ca * ce * this.dist)
    cam.up.set(-sa * se, ce, -ca * se)
    cam.lookAt(this.target)
    cam.updateProjectionMatrix()
    cam.projectionMatrix.elements[8]! -= (pad.left - pad.right) / w
    cam.projectionMatrix.elements[9]! -= (pad.bottom - pad.top) / h
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert()
    cam.updateMatrixWorld(true)
  }
}
