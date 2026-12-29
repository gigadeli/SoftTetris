import * as THREE from 'three'
import { SIZE, WIDE, WIDES, type BlobId, type V3 } from '../game/types'
import { SoftBody } from '../physics/body'
import { Bonds } from '../physics/bonds'
import type { Contact } from '../physics/world'
import { buildSurface, field, ISO, type Surface } from '../physics/shape'
import { Skin } from '../physics/skin'
import { BATTLE, CAMERA, FUSE, GLITTER, JELLIES, LOOK, MELT, NEXT, QUALITY, PHYS, RULES, type Quality, type QualityName } from '../tuning'
import { Blend } from './blend'
import { CameraRig } from './camera'
import { Dents } from './dents'
import { unbend } from './glitter'
import * as G from './glsl'
import { density, Draft, FILM_END, lathe, level, Melt, settling, drying, softness, staining, type Plan, type Pose, type MeltMesh, type Pour } from './melt'
import { LEVELS, Residue, type PoolMesh } from './residue'
import { ease, type Field } from './liquid'
import { draw, strands } from './thread'
import { Weld } from './weld'

/** いちばん広い箱の、一段のマス数 */
const AREA = Math.max(...WIDES) ** 2
/** 画素に書く番号は8ビットなので、これが上限 */
const MAX_BLOBS = 256
/** 塊ごとの値を並べる段数。中身は SHADE_FRAG の uBlobs にある */
const ROWS = 8
/** 空いた時間に進める仕事。まだ続きがあれば true を返し、もう一度呼ばれる */
export type Job = () => boolean | void
/** 液の粒の動きを先に計算するときの分け方。一つが長いと、残りの用意が溶け始めに間に合わない */
const BREWS = 13
/** 送るかどうかを自分で決める uniform */
type Sent = THREE.IUniform & { needsUpdate?: boolean }
/** 光の減衰に使う粗い体積。箱の外側へ1マスずつ余らせる */
const VOL_RES = 3, VOL_Y = 33, volSide = (): number => (WIDE + 2) * VOL_RES

type View = {
  body: SoftBody; slot: number; mesh: THREE.Mesh; skin: Skin
  pos: Float32Array; nor: Float32Array
  surf: Surface
  /** もとの面が、このフレームで動いたか */
  fresh: boolean
  morph: number; still: boolean; fade: number; aim: number
  /** ならした接触の潰れ */
  press: number
  /** くぼみのたわみに乗る割合。構え中は0、着地で1 */
  sunk: number
  /** 隣の色が入っているか、切り分けられたばかりか */
  mixed: boolean
  bubbles: { idx: Int32Array; w: Float64Array; size: Float32Array }
  /** 触れ続けている隣とのつなぎ目 */
  weld: Weld | null
  /** 張り終えたつなぎ目の組み合わせ */
  bound: string
  /** ラメの板だけが持つ、元の形へ戻す行列 */
  flat: Float64Array<ArrayBuffer> | null
}
/** 溶けている断片ひとつ。ふつうの塊と同じ深度・光の描画に、別の形で加わる */
type Puddle = { mesh: THREE.Mesh; slot: number; id: number; data: MeltMesh; sheet: Melt['sheets'][number]; fade: number; film: boolean; bubbles: View['bubbles'] | null; flat: Float64Array<ArrayBuffer> | null }
type Flow = { melt: Melt; parts: Puddle[]; shown: number }
/** 残液の一枚。高さごとに一つで、入れ物は使い回す */
type Pool = { mesh: THREE.Mesh; slot: number; data: PoolMesh; y: number }
/** 落ちる雫の入れ物 */
type Bead = { mesh: THREE.Mesh; slot: number; pos: Float32Array; nor: Float32Array; color: number }
export type GuideCell = { pos: V3; edges: [number, number, number, number] }
/** 指の外に出す印。2: z が一定の壁、3: x が一定の壁、4: 台座に寝かせた塗りの印 */
export type GuideMark = { kind: 2 | 3 | 4; pos: [number, number, number]; edges: [number, number, number, number]; size: [number, number] }

type Next = { body: SoftBody; slot: number; mesh: THREE.Mesh; skin: Skin; pos: Float32Array; nor: Float32Array; fade: number }

const surfaces = new Map<string, Surface>()
function surfaceFor(cells: readonly V3[], parent: readonly V3[] | undefined, mesh: 'high' | 'low'): { surf: Surface; key: string } {
  const key = mesh + cells.join(';') + (parent ? '/' + parent.join(';') : '')
  let surf = surfaces.get(key)
  if (!surf) {
    if (surfaces.size > 400) surfaces.delete(surfaces.keys().next().value!)
    surfaces.set(key, (surf = buildSurface(cells, LOOK.faceParams[mesh], parent)))
  }
  return { surf, key }
}

export class JellyRenderer {
  readonly gl: THREE.WebGLRenderer
  readonly rig = new CameraRig()
  quality: Quality = { ...QUALITY.high }
  qualityName: QualityName = 'high'
  /** 解像度の微調整。自動画質が使う */
  resScale = 1
  guide = 0
  /** 箱の壁の濃さ 0..1。0なら、壁も壁由来の影や虹色も描かない */
  wall = 1
  guideTint = new THREE.Color(1, 1, 1)
  guideValid = true
  veil = 0
  private views = new Map<BlobId, View>()
  private flows: Flow[] = []
  private draft: Draft | null = null
  private next: Next | null = null
  /** 次のゼリーを出す場所(画面の px)と、1マスの大きさ(px)。0なら出さない */
  nextAt: readonly [number, number] = [0, 0]
  nextSize = 0
  residue = new Residue(QUALITY.high)
  private pools = new Map<number, Pool>()
  private beads: Bead[] = []
  private poolKey = ''
  /** 液面のうねりの時刻(秒) */
  private flowing = 0
  private poolTex: THREE.DataArrayTexture
  private fieldTex: THREE.DataArrayTexture
  private dents = new Dents()
  /** 触れ続けている面の経過。舞台が持つものを読むだけ */
  bonds = new Bonds()
  private bondStamp = -1
  private blend = new Blend(QUALITY.high.dye, QUALITY.high.veins)
  private threads: Bead[] = []
  private unbound = new Set<View>()
  /** 切り分けられて消えたばかりの塊が着ていた、つなぎ目の形。セルの並びで引く */
  private shed = new Map<readonly V3[], Weld>()
  private freeSlots = Array.from({ length: MAX_BLOBS - 1 }, (_, i) => MAX_BLOBS - 1 - i)
  private jelly = new THREE.Scene()
  private caseScene = new THREE.Scene()
  private bubbleScene = new THREE.Scene()
  private guideScene = new THREE.Scene()
  private quadScene = new THREE.Scene()
  private quad: THREE.Mesh
  private flat = new THREE.Camera()
  private common: Record<string, THREE.IUniform>
  private mat: Record<'bg' | 'copy' | 'gbuf' | 'gback' | 'light' | 'shade' | 'bubble' | 'glass' | 'guide' | 'tone' | 'fxaa', THREE.ShaderMaterial>
  private rtLight!: THREE.WebGLRenderTarget
  private front: THREE.WebGLRenderTarget[] = []
  private back: THREE.WebGLRenderTarget[] = []
  private ping: THREE.WebGLRenderTarget[] = []
  private rtTone!: THREE.WebGLRenderTarget
  private blobData = new Float32Array(MAX_BLOBS * ROWS * 4)
  private blobTex: THREE.DataTexture
  private volF!: Float32Array
  private volTex: THREE.Data3DTexture
  private glass: THREE.Mesh
  private bubbleGeo = new THREE.BufferGeometry()
  private guideGeo = new THREE.InstancedBufferGeometry()
  private w = 0
  private h = 0
  private iw = 0
  private ih = 0
  private volDirty = true
  /** 描いたコマ数と、材質ごとに沈みの表を送ったコマ */
  private frames = 0
  private readonly fed = new WeakMap<THREE.Material, number>()

  constructor(readonly canvas: HTMLCanvasElement) {
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' })
    this.gl.autoClear = false
    this.gl.outputColorSpace = THREE.LinearSRGBColorSpace   // 色の変換は TONE_FRAG で一度だけ行う
    this.gl.toneMapping = THREE.NoToneMapping
    this.gl.info.autoReset = false
    if (!this.gl.extensions.has('EXT_color_buffer_float') && !this.gl.extensions.has('EXT_color_buffer_half_float'))
      throw new Error('この端末では浮動小数の描画バッファを使えません')

    this.blobTex = new THREE.DataTexture(this.blobData, MAX_BLOBS, ROWS, THREE.RGBAFormat, THREE.FloatType)
    this.volTex = this.makeVolume()
    this.poolTex = poolTexture(this.quality.pool); this.fieldTex = fieldTexture(this.quality.pool)

    const u = <T>(value: T): THREE.IUniform<T> => ({ value })
    this.common = {
      uCam: u(new THREE.Vector3()), uViewProj: u(new THREE.Matrix4()),
      uRayX: u(new THREE.Vector3()), uRayY: u(new THREE.Vector3()), uRayZ: u(new THREE.Vector3()),
      uRes: u(new THREE.Vector2()), uDepthRange: u(new THREE.Vector2()), uPxPerUnit: u(1), uCamDist: u(1),
      uWide: u(WIDE as number), uLightMat: u(lightMatrix()), uLightMap: u(null), uVol: u(this.volTex), uGuide: u(0), uWall: u(1), uStudio: u(new THREE.Vector2(1, 0)),
      uDentA: u(this.dents.a), uDentB: u(this.dents.b), uDentN: u(0),
    }
    const make = (vert: string, frag: string, extra: Record<string, THREE.IUniform> = {}, opt: THREE.ShaderMaterialParameters = {}) =>
      new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: vert, fragmentShader: frag, uniforms: { ...this.common, ...extra },
        depthTest: false, depthWrite: false, toneMapped: false, ...opt,
      })
    // 液の縁を画素ごとに切るための値。ふつうの塊では使われない
    const rim = () => ({ uField: u(this.fieldTex), uSeek: u(this.quality.seek), uLevel: u(0), uRim: u(1), uDry: u(0), uBody: u(1), uFlow: u(0) })
    const over: THREE.ShaderMaterialParameters = {
      transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    }
    const depth: THREE.ShaderMaterialParameters = { depthTest: true, depthWrite: true, blending: THREE.NoBlending }
    this.mat = {
      bg: make(G.FULLSCREEN_VERT, G.BACKGROUND_FRAG, {}, { blending: THREE.NoBlending }),
      copy: make(G.FULLSCREEN_VERT, 'precision highp float; in vec2 vUv; uniform sampler2D uSrc; out vec4 o; void main() { o = textureLod(uSrc, vUv, 0.0); }', { uSrc: u(null) }, { blending: THREE.NoBlending }),
      gbuf: make(G.JELLY_VERT, G.GBUFFER_FRAG, { uId: u(0), uSink: u(0), ...rim(), uMode: u(0), uPrevFront: u(null), uPrevBack: u(null) }, depth),
      gback: make(G.JELLY_VERT, G.GBUFFER_FRAG, { uId: u(0), uSink: u(0), ...rim(), uMode: u(2), uPrevFront: u(null), uPrevBack: u(null) }, { ...depth, side: THREE.BackSide }),
      light: make(G.LIGHTMAP_VERT, G.LIGHTMAP_FRAG, { uAbsorb: u(new THREE.Vector3()), uFade: u(1), uSink: u(0), uSpan: u(1), uDense: u(1), uStain: u(1), uPool: u(this.poolTex), ...rim() }, {
        side: THREE.DoubleSide, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      }),
      shade: make(G.FULLSCREEN_VERT, G.SHADE_FRAG, { uFront: u(null), uBack: u(null), uBehind: u(null), uFrontN: u(null), uBackN: u(null), uBehindN: u(null), uNext: u(0), uTop: u(0), uBlobs: u(this.blobTex), uPool: u(this.poolTex), uMixA: u(this.blend.absorb), uMixS: u(this.blend.scatter), uMarch: u(5), uLightSteps: u(4), uTouch: u(0), uFlakes: u(0), uFine: u(0) }, { blending: THREE.NoBlending }),
      bubble: make(G.BUBBLE_VERT, G.BUBBLE_FRAG, { uFront: u(null) }, over),
      glass: make(G.CASE_VERT, G.CASE_FRAG, { uFrontSide: u(0), uFront: u(null), uEye: u(new THREE.Vector2()), uTop: u(6.15), uBehind: u(null) }, { ...over, side: THREE.DoubleSide }),
      guide: make(G.GUIDE_VERT, G.GUIDE_FRAG, { uFront: u(null), uDigits: u(digitTexture()), uTint: u(new THREE.Vector3(1, 1, 1)), uTime: u(0), uShow: u(0), uValid: u(1) }, { ...over, side: THREE.DoubleSide }),
      tone: make(G.FULLSCREEN_VERT, G.TONE_FRAG, { uSrc: u(null), uExposure: u(1.0), uVeil: u(0) }, { blending: THREE.NoBlending }),
      fxaa: make(G.FULLSCREEN_VERT, G.FXAA_FRAG, { uSrc: u(null), uTexel: u(new THREE.Vector2()) }, { blending: THREE.NoBlending }),
    }

    const tri = new THREE.BufferGeometry()
    tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
    this.quad = new THREE.Mesh(tri, this.mat.bg)
    this.quad.frustumCulled = false
    this.quadScene.add(this.quad)

    this.glass = new THREE.Mesh(caseGeometry(6.15), this.mat.glass)
    this.glass.frustumCulled = false
    this.caseScene.add(this.glass)

    const cap = AREA * SIZE[1] * LOOK.bubblesPerCell + 200
    for (const [name, k] of [['position', 3], ['size', 1], ['blob', 1], ['sunk', 1]] as const)
      this.bubbleGeo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(cap * k), k).setUsage(THREE.DynamicDrawUsage))
    const pts = new THREE.Points(this.bubbleGeo, this.mat.bubble)
    pts.frustumCulled = false
    this.bubbleScene.add(pts)

    this.guideGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3))
    this.guideGeo.setIndex([0, 1, 2, 0, 2, 3])
    for (const [name, k] of [['iPos', 3], ['iEdge', 4], ['iInfo', 4]] as const)
      this.guideGeo.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array((AREA + 40) * k), k).setUsage(THREE.DynamicDrawUsage))
    this.guideGeo.instanceCount = 0
    const gm = new THREE.Mesh(this.guideGeo, this.mat.guide)
    gm.frustumCulled = false
    this.guideScene.add(gm)
    this.setQuality('high')
  }

  setQuality(name: QualityName): void {
    const remesh = QUALITY[name].mesh !== this.quality.mesh
    this.qualityName = name
    this.quality = { ...QUALITY[name] }
    this.rtLight?.dispose()
    this.rtLight = new THREE.WebGLRenderTarget(this.quality.lightMap, this.quality.lightMap, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
    })
    this.common.uLightMap!.value = this.rtLight.texture
    this.mat.shade.uniforms.uMarch!.value = this.quality.march
    this.mat.shade.uniforms.uLightSteps!.value = this.quality.lightSteps
    this.mat.shade.uniforms.uFlakes!.value = this.quality.flakes; this.mat.shade.uniforms.uFine!.value = this.quality.fine ? 1 : 0
    this.fitPool()
    for (const m of [this.mat.gbuf, this.mat.gback]) m.uniforms.uSeek!.value = this.quality.seek
    this.poolKey = ''
    if (this.blend.setQuality(this.quality.dye, this.quality.veins)) { this.mat.shade.uniforms.uMixA!.value = this.blend.absorb; this.mat.shade.uniforms.uMixS!.value = this.blend.scatter }
    if (remesh) {
      for (const v of [...this.views.values()]) { this.drop(v.body.id); this.add(v.body) }
      if (this.next) this.setNext(this.next.body.cells, this.next.body.color)
    }
    this.w = 0
  }

  /** 残液の地図の細かさをそろえる。溶けている液膜は前の細かさで作ってあるので、渡し終えるまで替えない */
  private fitPool(): void {
    if (this.quality.pool === this.residue.res) { this.residue.setQuality(this.quality); return }
    if (this.flows.length) return
    this.residue.setQuality(this.quality)
    this.remap()
  }
  /** 液の色と濃さの地図を、いまの細かさと広さで作り直す */
  private remap(): void {
    for (const y of [...this.pools.keys()]) this.dropPool(y)
    this.poolTex.dispose(); this.fieldTex.dispose()
    this.mat.shade.uniforms.uPool!.value = this.poolTex = poolTexture(this.quality.pool)
    this.fieldTex = fieldTexture(this.quality.pool)
    for (const m of [this.mat.gbuf, this.mat.gback, this.mat.light]) m.uniforms.uField!.value = this.fieldTex
    this.mat.light.uniforms.uPool!.value = this.poolTex
    this.poolKey = ''
  }

  /** 箱の広さが替わったあとに、広さで大きさの決まる物をすべて作り直す。盤面を片付けてから呼ぶ */
  reshape(): void {
    const { common, mat, quality: q } = this
    this.residue = new Residue(q)
    this.remap()
    this.blend.dispose()
    this.blend = new Blend(q.dye, q.veins)
    mat.shade.uniforms.uMixA!.value = this.blend.absorb; mat.shade.uniforms.uMixS!.value = this.blend.scatter
    this.volTex.dispose()
    common.uVol!.value = this.volTex = this.makeVolume()
    common.uWide!.value = WIDE; common.uLightMat!.value = lightMatrix()
    this.glass.geometry.dispose()
    this.glass.geometry = caseGeometry(6.15)
    this.volDirty = true
  }
  private makeVolume(): THREE.Data3DTexture {
    const n = volSide(), size = n * VOL_Y * n * 4, t = new THREE.Data3DTexture(new Uint8Array(size), n, VOL_Y, n)
    this.volF = new Float32Array(size)
    t.format = THREE.RGBAFormat; t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1
    t.needsUpdate = true
    return t
  }

  resize(w: number, h: number, dpr: number): void {
    let s = Math.min(dpr, 2) * (dpr >= 1.8 ? Math.min(1, this.quality.scale) : this.quality.scale) * this.resScale
    s = Math.min(s, Math.sqrt(this.quality.maxPixels / (w * h)))
    const iw = Math.max(16, Math.round(w * s)), ih = Math.max(16, Math.round(h * s))
    if (w === this.w && h === this.h && iw === this.iw && ih === this.ih) return
    this.w = w; this.h = h; this.iw = iw; this.ih = ih
    this.gl.setPixelRatio(Math.min(dpr, 2))
    this.gl.setSize(w, h, false)
    for (const r of [...this.front, ...this.back, ...this.ping]) r.dispose()
    this.rtTone?.dispose()
    const g = () => new THREE.WebGLRenderTarget(iw, ih, {
      format: THREE.RGBAIntegerFormat, type: THREE.UnsignedShortType, internalFormat: 'RGBA16UI',
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true, generateMipmaps: false,
    })
    this.front = Array.from({ length: this.quality.layers }, g)
    this.back = Array.from({ length: this.quality.layers }, g)
    for (const r of [...this.front, ...this.back]) this.gl.initRenderTarget(r)
    this.ping = [0, 1, 2].map(() => new THREE.WebGLRenderTarget(iw, ih, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
    }))
    this.rtTone = new THREE.WebGLRenderTarget(iw, ih, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter })
  }

  /**
   * 全部のシェーダーを並列に用意し、終わるまで画面を止めずに待つ。
   * そのあと、遊び始めてから初めて使う目安線や文字も一度描き、最初の一手で待たせない。
   */
  async warm(): Promise<void> {
    const scene = new THREE.Scene(), g = this.quad.geometry
    for (const m of Object.values(this.mat)) scene.add(m === this.mat.bubble ? new THREE.Points(g, m) : new THREE.Mesh(g, m))
    await this.gl.compileAsync(scene, this.flat)
    // 変数の位置の問い合わせも、1フレームに一つずつ済ませる
    for (const p of this.gl.info.programs ?? []) { await new Promise(r => requestAnimationFrame(r)); p.getUniforms() }
    const { guide } = this
    this.setGuide([{ pos: [0, 0, 0], edges: [1, 1, 1, 1] }], [{ x: 1, z: 0, y: 0, h: 0, a: 1 }], 0)
    this.guide = 1
    this.render(0, 1)
    this.guide = guide
    this.setGuide([], [], 0)
  }

  /** 形ごとのメッシュを先に作っておき、出現時の引っかかりを避ける */
  prepare(cells: readonly V3[], parent?: readonly V3[]): void {
    const { surf, key } = surfaceFor(cells, parent, this.quality.mesh)
    new Skin(new SoftBody(-1, cells, 0), surf, key)
  }

  /** 次に出てくるゼリーを替える。null なら引っ込める。盤面の塊ではないので、箱の光や影には加えない */
  setNext(cells: readonly V3[] | null, color = 0): void {
    const n = this.next
    if (n) { this.jelly.remove(n.mesh); n.mesh.geometry.dispose(); this.freeSlots.push(n.slot); this.next = null }
    if (!cells) return
    const body = new SoftBody(-1, cells, color), { surf, key } = surfaceFor(cells, undefined, this.quality.mesh), geo = new THREE.BufferGeometry()
    const pos = new Float32Array(surf.pos.length), nor = new Float32Array(surf.pos.length)
    for (const [name, a] of [['position', pos], ['normal', nor], ['rest', surf.pos], ['raw', surf.raw]] as const) geo.setAttribute(name, new THREE.BufferAttribute(a, 3))
    geo.setIndex(new THREE.BufferAttribute(surf.index, 1))
    const slot = this.takeSlot(), mesh = new THREE.Mesh(geo, this.mat.gbuf), next: Next = { body, slot, mesh, skin: new Skin(body, surf, key), pos, nor, fade: 0 }
    mesh.frustumCulled = false
    this.dress(mesh, m => this.bind(m, slot, color, 0, next.fade, 1))
    this.jelly.add(mesh)
    this.next = next
  }
  /** 視点を動かしても、画面の同じ場所に同じ大きさで見せる。向きは箱と一緒に回り、真上から見ても形が分かる角度を保つ */
  private syncNext(dt: number): void {
    const n = this.next, { rig, common } = this
    if (!n) return
    n.fade = this.nextSize > 0 ? 1 - (1 - n.fade) * Math.exp(-dt * NEXT.appear) : 0
    if (n.fade > 0.996) n.fade = 1
    n.mesh.visible = n.fade > 0.01
    if (!n.mesh.visible) return
    const { body } = n, X = common.uRayX!.value as THREE.Vector3, Y = common.uRayY!.value as THREE.Vector3, Z = common.uRayZ!.value as THREE.Vector3, eye = rig.cam.position
    const u = (this.nextAt[0] / this.w) * 2 - 1, v = 1 - (this.nextAt[1] / this.h) * 2, d = rig.dist - NEXT.near
    const at = [eye.x + (Z.x + X.x * u + Y.x * v) * d, eye.y + (Z.y + X.y * u + Y.y * v) * d, eye.z + (Z.z + X.z * u + Y.z * v) * d]
    const size = ((this.nextSize * 2 * d) / (rig.cam.projectionMatrix.elements[5]! * this.h)) * (this.rig.reduced ? 1 : NEXT.small + (1 - NEXT.small) * n.fade)
    const turn = new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(Math.cos(rig.azimuth), 0, -Math.sin(rig.azimuth)), (CAMERA.elevation * Math.PI) / 180 - rig.elevation).elements
    const mid = [0, 1, 2].map(i => (Math.min(...body.cells.map(c => c[i]!)) + Math.max(...body.cells.map(c => c[i]!)) + 1) / 2)
    for (let i = 0; i < body.n * 3; i += 3) {
      const x = body.X[i]! - mid[0]!, y = body.X[i + 1]! - mid[1]!, z = body.X[i + 2]! - mid[2]!
      for (let a = 0; a < 3; a++) body.x[i + a] = body.tick0[i + a] = at[a]! + (turn[a]! * x + turn[4 + a]! * y + turn[8 + a]! * z) * size
    }
    if (n.skin.update(1, 1, n.pos, n.nor)) n.mesh.geometry.getAttribute('position').needsUpdate = n.mesh.geometry.getAttribute('normal').needsUpdate = true
    // 小さくした分だけ薄くなるので、色を濃く集めて、実物と同じ色に見せる
    const j = JELLIES[body.color % JELLIES.length]!, o = n.slot * 4, k = this.blobData, q = MAX_BLOBS * 4 + o, w = MAX_BLOBS * 8 + o
    k.set([...j.absorb, n.fade], o); k.set([...j.scatter, NEXT.shine * Math.min(1, n.fade * 8)], q); k.set([0, 1 / size, 0, 0], w)
    this.blobTex.needsUpdate = true
  }

  add(body: SoftBody, parentCells?: readonly V3[]): void {
    const { surf, key } = surfaceFor(body.cells, parentCells, this.quality.mesh)
    const skin = new Skin(body, surf, key)
    const geo = new THREE.BufferGeometry()
    const pos = new Float32Array(surf.pos.length), nor = new Float32Array(surf.pos.length)
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage))
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3).setUsage(THREE.DynamicDrawUsage))
    geo.setAttribute('rest', new THREE.BufferAttribute(surf.pos, 3))
    geo.setAttribute('raw', new THREE.BufferAttribute(surf.raw, 3))
    geo.setIndex(new THREE.BufferAttribute(surf.index, 1))
    const slot = this.takeSlot()
    const mesh = new THREE.Mesh(geo, this.mat.gbuf)
    mesh.frustumCulled = false
    const view: View = {
      body, slot, mesh, skin, surf, pos, nor, fresh: true, morph: parentCells ? 0 : 1, still: false, fade: 1, aim: 1, press: body.press, sunk: landed(body),
      bubbles: makeBubbles(body, slot), weld: null, mixed: false, bound: '', flat: body.color === BATTLE.color ? new Float64Array(12) : null,
    }
    this.dress(mesh, m => this.bind(m, slot, body.color, view.sunk, view.fade, 1))
    this.jelly.add(mesh)
    this.views.set(body.id, view)
    const worn = parentCells && this.shed.get(parentCells)
    if (worn) { this.wear(view); view.weld!.inherit(worn) }
    this.bondStamp = -1
    this.volDirty = true
  }

  drop(id: BlobId): void {
    const v = this.views.get(id)
    if (!v) return
    if (v.weld) this.shed.set(v.body.cells, v.weld)
    this.unbound.delete(v)
    this.jelly.remove(v.mesh)
    v.mesh.geometry.dispose()
    this.freeSlots.push(v.slot)
    this.views.delete(id)
    this.volDirty = true
  }
  clear(): void { this.draft = null; this.setNext(null); for (const id of [...this.views.keys()]) this.drop(id); this.dry(); this.residue.clear(); this.poolKey = '片付け'; this.syncPools(1); this.dents.clear(); this.blend.clear(); this.syncThreads(1); this.bondStamp = -1 }

  /** 表示の濃さ。手前を遮る塊や、消える塊を薄くする */
  setFade(id: BlobId, aim: number, now = false): void {
    const v = this.views.get(id)
    if (v) { v.aim = aim; if (now) v.fade = aim }
  }

  /** 次に溶ける層のうち、盤面だけで決まる部分を先に作る仕事。1つずつ別のフレームで呼べる。形がまだ決まらない塊は null */
  foresee(plan: Plan, bodies: readonly ({ body: Pose; cells: readonly V3[]; parent?: readonly V3[] } | null)[]): Job[] {
    const q = this.quality, params = LOOK.faceParams[q.mesh]
    return [
      // 落ちている間に作ったものが、着いたときにもそのまま使えれば作り直さない
      () => { if (!this.draft?.fits(plan, params, q.fineMelt, this.eye())) this.draft = new Draft(plan, params, q.fineMelt, this.eye(), q) },
      () => this.draft?.sheets.some(s => s.advance()),
      () => { for (const s of this.draft?.sheets ?? []) s.bed },
      ...Array.from({ length: BREWS + 1 }, (_, k) => () => { for (const s of this.draft?.sheets ?? []) s.brew(k / BREWS) }),
      ...bodies.flatMap((b, i) => (b ? [() => { this.draft?.still(i, surfaceFor(b.cells, b.parent, q.mesh).surf, b.body) }] : [])),
    ]
  }
  /** 開始画面のうちに一度だけ空で溶かし、最初の消去で計算が引っかからないようにする */
  rehearse(): Job[] {
    const side = Array.from({ length: WIDE }, (_, i) => i), row = side.map((x): V3 => [x, 0, 0]), q = this.quality
    const gone = side.map(z => {
      const cells = row.map(c => [c[0], 1, z] as V3), body = new SoftBody(-1, row, z)
      body.setPose([body.pivot[0], body.pivot[1] + 1, body.pivot[2] + z], [0, 0, 0, 1])
      return { body, cells, parent: cells }
    })
    const left = side.map(z => ({ body: gone[0]!.body, cells: [[z, z % 2 ? 2 : 0, z]] as V3[] }))
    const plan: Plan = { gone: gone.map(g => ({ cells: g.cells, color: g.body.color })), left }, { surf, key } = surfaceFor(row, undefined, q.mesh)
    const r = new Residue(q)
    let d: Draft, m: Melt
    return [
      () => { d = new Draft(plan, LOOK.faceParams[q.mesh], q.fineMelt, this.eye(), q) },
      ...gone.map(({ body }, i) => () => { d.still(i, surf, body) }),
      () => d.sheets.some(s => s.advance()),
      () => { m = new Melt({ gone, left, steps: 0 }, LOOK.faceParams[q.mesh], q.fineMelt, this.eye(), q, b => ({ surf, skin: new Skin(b, surf, key) }), d) },
      () => { for (const s of d.sheets) s.gather },
      ...[2, 9, 16, 20, 23, 25, 28].map(t => () => { m.update(t) }),
      // 膜から残液へ替わり、広がり始めるところまで
      () => { r.pour(m) },
      () => { r.tick([]); if (r.age % 6 === 0) r.shape(1); return r.age < 60 },
    ]
  }
  private eye(): readonly [number, number] { return [Math.sin(this.rig.azimuth), Math.cos(this.rig.azimuth)] }

  /** 消える層を、いまの形のまま液体に替える。以後の形は p.steps だけで決まる */
  pour(p: Pour): void {
    const melt = new Melt(p, LOOK.faceParams[this.quality.mesh], this.quality.fineMelt, this.eye(), this.quality, (body, parent) => {
      const { surf, key } = surfaceFor(body.cells, parent, this.quality.mesh)
      return {
        surf, skin: new Skin(body, surf, key), weld: (pos, nor) => {
          const worn = this.shed.get(p.gone.find(g => g.body === body)!.parent)
          if (!worn) return null
          const w = new Weld(body, surf, pos, nor), out = { pos: pos.slice(), nor: nor.slice(), seam: w.seam }
          w.inherit(worn); w.update(0, true, 1, out.pos, out.nor)
          return out
        },
      }
    }, this.draft)
    this.blend.freeze(p.gone.flatMap(g => g.cells))
    this.draft = null
    const parts = melt.films.flatMap(f => (f.drops ? [[f, f.mesh], [f, f.drops]] as const : [[f, f.mesh]] as const)).map(([{ sheet, mesh: film }, data]): Puddle => {
      const geo = new THREE.BufferGeometry(), slot = this.takeSlot()
      for (const [name, a, k] of [['position', data.pos, 3], ['normal', data.nor, 3], ...(data.lay ? [['lay', data.lay, 4] as const] : [])] as const)
        geo.setAttribute(name, new THREE.BufferAttribute(a, k).setUsage(THREE.DynamicDrawUsage))
      geo.setAttribute('rest', new THREE.BufferAttribute(data.rest, 3))
      if (data.raw) { geo.setAttribute('raw', new THREE.BufferAttribute(data.raw, 3)); geo.setAttribute('seam', new THREE.BufferAttribute(data.seam!, 3)) }
      geo.setIndex(new THREE.BufferAttribute(data.index, 1))
      const mesh = new THREE.Mesh(geo, this.mat.gbuf), part: Puddle = { mesh, slot, id: slot, data, sheet, fade: 1, film: data === film, bubbles: data === film && this.quality.bubbles ? makeBubbles(data.body, slot) : null, flat: data === film && data.body.color === BATTLE.color ? unbend(data.body.X, data.body.x) : null }
      mesh.frustumCulled = false
      this.dress(mesh, m => this.bind(m, part.id, data.body.color, 1, part.fade, part.film ? density(melt.tick) : MELT.dropDense, part.film ? [part.sheet!.y0, softness(melt.tick), drying(melt.tick), settling(melt.tick), staining(melt.tick)] : undefined))
      this.jelly.add(mesh)
      return part
    })
    this.flows.push({ melt, parts, shown: -1 })
    this.residue.pour(melt)
    this.dents.freeze(melt.sheets.map(s => s.y1))
    this.volDirty = true
  }

  /** 上の塊を放す。保っていた沈みも、ここから戻り始める。落ちる塊に載っていた液は一緒に下がる */
  loosen(moved: readonly { from: readonly V3[]; drop: number }[] = []): void { this.dents.freeze([]); this.residue.release(moved) }

  /** 物理の1刻みぶん、残液を進める。柔体は読むだけ */
  ooze(bodies: Iterable<SoftBody>): void { this.residue.tick(bodies) }

  /** 溶ける演出を終えたときの片付け。残液はここでは消えない */
  dry(): void {
    for (const f of this.flows) for (const p of f.parts) { this.jelly.remove(p.mesh); p.mesh.geometry.dispose(); this.freeSlots.push(p.slot) }
    this.flows = []
    this.fitPool()
    this.blend.thaw()
    this.dents.freeze([])
    this.volDirty = true
  }

  /** 溶けている断片の形・色・気泡を、この時刻に合わせる */
  private syncFlow(f: Flow, alpha: number, bubbles: number, bp: THREE.BufferAttribute, bs: THREE.BufferAttribute, bb: THREE.BufferAttribute, bk: THREE.BufferAttribute): number {
    const { melt, parts } = f, t = flowTime(f, alpha), fresh = t !== f.shown
    if (fresh) {
      melt.update(t); f.shown = t; this.volDirty = true
      if (t < FILM_END && settling(t) > 0) for (const s of melt.sheets) { this.paint(this.residue.dye(s.gather, s.y0, t), s.y0, s.field) }
    }
    const dense = density(t), melted = 0.92 * Math.max(0, Math.min(1, (t - 2) / 9)), d = this.blobData, at = [0, 0, 0, 0]
    for (const p of parts) {
      const { body } = p.data, { sheet } = p, j = JELLIES[body.color % JELLIES.length]!, g = p.mesh.geometry
      p.mesh.visible = p.data.shown
      // 色が混ざり終えたら、断片の境の壁を外して一つの液として描く
      if (p.film && p.id === p.slot && staining(t) >= 1) { p.id = parts.find(q => q.film && q.sheet === sheet)!.slot; g.setDrawRange(0, p.data.outer) }
      if (fresh && p.data.shown) for (const name of p.film ? ['position', 'normal', 'lay'] : ['position', 'normal']) g.getAttribute(name).needsUpdate = true
      const o = p.slot * 4, q = MAX_BLOBS * 4 + o
      d[o] = j.absorb[0]; d[o + 1] = j.absorb[1]; d[o + 2] = j.absorb[2]; d[o + 3] = p.fade
      d[q] = j.scatter[0]; d[q + 1] = j.scatter[1]; d[q + 2] = j.scatter[2]; d[q + 3] = 1
      d[q + MAX_BLOBS * 4] = 0; d[q + MAX_BLOBS * 4 + 1] = p.film ? dense : MELT.dropDense; d[q + MAX_BLOBS * 4 + 2] = p.film ? melted : 1
      d[q + MAX_BLOBS * 4 + 3] = p.film && settling(t) > 0 ? sheet.y0 + 1 + 0.999 * staining(t) : 0
      // 溶けて低くなった分だけ縦に伸ばして、消えた瞬間の混ざった色を引き続き読む
      if (p.film) { const k = 1 / level(t), m = (MAX_BLOBS * 3 + p.slot) * 4; d[m] = d[m + 2] = 0; d[m + 1] = sheet.y0 * (k - 1); d[m + 3] = staining(t) < 1 ? k : 0 }
      if (p.flat) this.sprinkle(p.slot, 1 - ease(GLITTER.gone[0], GLITTER.gone[1], t), p.flat, 1 / level(t), sheet.y0)
      if (!this.quality.bubbles || t > 26 || !p.bubbles) continue
      // 気泡は液面へ昇り、一つずつ、少しふくらんで消える
      const { idx, w, size } = p.bubbles
      for (let b = 0; b < size.length && bubbles < bs.count; b++) {
        const pop = 9 + ((b * 0.618 + p.slot * 0.377) % 1) * 16, up = Math.max(0, Math.min(1, (t - pop + 9) / 8)), big = size[b]! * (1 + 0.7 * up)
        if (t > pop + 1.2) continue
        let x = 0, y = 0, z = 0
        for (let e = b * 8; e < b * 8 + 8; e++) { const k = idx[e]! * 3; x += w[e]! * body.x[k]!; y += w[e]! * body.x[k + 1]!; z += w[e]! * body.x[k + 2]! }
        sheet.carry(x, y + (sheet.y1 - 0.02 - y) * up * up, z, at)
        if (at[3]! <= 0) continue
        bp.setXYZ(bubbles, at[0]!, at[1]! - big * 0.6, at[2]!); bs.setX(bubbles, big * Math.min(1, (pop + 1.2 - t) / 1.2)); bb.setX(bubbles, p.id); bk.setX(bubbles, 1); bubbles++
      }
    }
    return bubbles
  }

  /** 触れ続けている面を読み、つなぎ目の形・混ざった色・首をこの時刻に合わせる */
  private syncBonds(move: number, alpha: number): void {
    const { bonds, blobData: d } = this
    if (this.bondStamp !== bonds.stamp) {
      this.bondStamp = bonds.stamp
      for (const v of this.views.values()) {
        v.mixed = bonds.all.some(b => b.state !== 'new' && (b.a.body === v.body || b.b.body === v.body))
        if (Weld.key(v.body, bonds.all) !== v.bound) this.unbound.add(v)
      }
    }
    // つなぎ目を張り直すのは1フレームに一つ。触れた直後はまだ形に出ないので、遅れは見えない
    for (const v of this.unbound) { this.unbound.delete(v); if (this.views.get(v.body.id) === v) { this.weld(v); break } }
    this.shed.clear()
    this.blend.sync(bonds, this.bodies(), move <= 0)
    // 画面の間隔が長い端末では、どの塊も毎回が形を進める番になる。三つの組に分けて、順に進める
    const turns = move > 1 / 30 ? 3 : 1
    for (const v of this.views.values()) {
      const o = (MAX_BLOBS * 3 + v.slot) * 4, { body } = v, back = (1 - alpha) / PHYS.hz
      for (let i = 0; i < 3; i++) d[o + i] = body.mode === 'held' ? 0 : body.pos[i]! - body.comV[i]! * back - body.aimPos[i]!
      d[o + 3] = v.mixed ? 1 : 0
      if (!v.weld) continue
      const got = v.weld.update(move, v.fresh, alpha, v.pos, v.nor, (v.slot + this.frames) % turns > 0)
      v.fresh = false
      if (got.shape) { v.mesh.geometry.getAttribute('position').needsUpdate = v.mesh.geometry.getAttribute('normal').needsUpdate = true; this.volDirty = true }
      if (got.seam) v.mesh.geometry.getAttribute('seam').needsUpdate = true
    }
    this.syncThreads(alpha)
  }
  private weld(v: View): void {
    const { all } = this.bonds
    v.bound = Weld.key(v.body, all)
    if (!v.weld) { if (!v.bound) return; this.wear(v) }
    v.weld!.bind(all)
  }
  private wear(v: View): void {
    v.weld = new Weld(v.body, v.surf, v.pos, v.nor)
    v.mesh.geometry.setAttribute('seam', new THREE.BufferAttribute(v.weld.seam, 3).setUsage(THREE.DynamicDrawUsage))
  }
  private syncThreads(alpha: number): void {
    const { bonds, blobData: d } = this
    let used = 0
    for (const s of strands(bonds.cores, bonds.all, FUSE.threads)) {
      const m = this.threads[used] ?? this.makeBead(this.threads), t = draw(m, s, alpha), from = t && this.views.get(t.from.id), to = t && this.views.get(t.to.id)
      if (!t || !from || !to) continue
      used++
      m.color = t.from.color; m.mesh.visible = true
      m.mesh.geometry.getAttribute('position').needsUpdate = m.mesh.geometry.getAttribute('normal').needsUpdate = true
      const at = (row: number): number => (MAX_BLOBS * row + m.slot) * 4, j = JELLIES[m.color % JELLIES.length]!, k = [0, 1, 2].map(i => t.hi[i]! - t.lo[i]!), l2 = k[0]! ** 2 + k[1]! ** 2 + k[2]! ** 2
      d.set([...j.absorb, 1], at(0)); d.set([...j.scatter, 1], at(1)); d.set([0, t.dense, 0.6, 0], at(2))
      d.set([...t.lo, -1], at(3)); d.set([k[0]! / l2, k[1]! / l2, k[2]! / l2, to.slot], at(4))
    }
    for (const t of this.threads.splice(used)) { this.jelly.remove(t.mesh); t.mesh.geometry.dispose(); this.freeSlots.push(t.slot) }
  }

  /** 残液の面と雫を、この時刻の形に合わせる。止まっている間は作り直さない */
  private syncPools(alpha: number): void {
    const { residue: r } = this, key = r.busy ? `${r.stamp}/${alpha}` : ''
    if (key === this.poolKey) return
    this.poolKey = key
    this.volDirty = true
    // 同じ高さを液膜が覆っている間は、その下に埋もれた古い液を描かない
    const over = this.flows.filter(f => flowTime(f, alpha) < FILM_END && !f.melt.done).flatMap(f => f.melt.sheets.map(q => q.y0))
    const shown = r.busy ? r.shape(alpha).filter(y => !over.includes(y)) : [], d = this.blobData
    for (const [y, p] of this.pools) if (!shown.includes(y)) this.dropPool(y); else if (p.data !== r.levels[y]!.mesh) this.dropPool(y)
    for (const y of shown) {
      const data = r.levels[y]!.mesh!
      let p = this.pools.get(y)
      if (!p) {
        const geo = new THREE.BufferGeometry(), slot = this.takeSlot()
        for (const [name, a, k] of [['position', data.pos, 3], ['normal', data.nor, 3], ['lay', data.lay, 4]] as const)
          geo.setAttribute(name, new THREE.BufferAttribute(a, k).setUsage(THREE.DynamicDrawUsage))
        geo.setIndex(new THREE.BufferAttribute(data.index, 1).setUsage(THREE.DynamicDrawUsage))
        const mesh = new THREE.Mesh(geo, this.mat.gbuf)
        mesh.frustumCulled = false
        this.dress(mesh, m => this.bind(m, slot, 0, 1, 1, MELT.dense, [y, 1, 0, 1, 1]))
        this.jelly.add(mesh)
        this.pools.set(y, (p = { mesh, slot, data, y }))
      }
      const g = p.mesh.geometry
      for (const [name, k] of [['position', 3], ['normal', 3], ['lay', 4]] as const) { const a = g.getAttribute(name) as THREE.BufferAttribute; a.clearUpdateRanges(); a.addUpdateRange(0, data.verts * k); a.needsUpdate = true }
      g.index!.clearUpdateRanges(); g.index!.addUpdateRange(0, data.count); g.index!.needsUpdate = true
      g.setDrawRange(0, data.count)
      const o = p.slot * 4, q = MAX_BLOBS * 4 + o, w = MAX_BLOBS * 8 + o
      d[o] = d[o + 1] = d[o + 2] = 0; d[o + 3] = 1; d[q] = d[q + 1] = d[q + 2] = 0; d[q + 3] = 1
      d[w] = 0; d[w + 1] = MELT.dense; d[w + 2] = 1; d[w + 3] = y + 1.999
      this.paint(data, y, data.field)
    }
    // 雫。入れ物は要るだけ作り、空いたら次に回す
    let used = 0
    for (let i = 0; i < r.drops.length; i++) {
      const b = this.beads[used] ?? this.makeBead(), drop = r.bead(i, alpha, b)
      if (!drop) continue
      used++
      b.color = drop.cargo[0]?.col ?? 0
      b.mesh.visible = true
      b.mesh.geometry.getAttribute('position').needsUpdate = b.mesh.geometry.getAttribute('normal').needsUpdate = true
      const j = JELLIES[b.color % JELLIES.length]!, o = b.slot * 4, q = MAX_BLOBS * 4 + o, w = MAX_BLOBS * 8 + o
      d[o] = j.absorb[0]; d[o + 1] = j.absorb[1]; d[o + 2] = j.absorb[2]; d[o + 3] = 1
      d[q] = j.scatter[0]; d[q + 1] = j.scatter[1]; d[q + 2] = j.scatter[2]; d[q + 3] = 1
      d[w] = 0; d[w + 1] = MELT.dropDense; d[w + 2] = 1; d[w + 3] = 0
    }
    for (let i = used; i < this.beads.length; i++) this.beads[i]!.mesh.visible = false
    if (!r.busy) for (const b of this.beads.splice(0)) { this.jelly.remove(b.mesh); b.mesh.geometry.dispose(); this.freeSlots.push(b.slot) }
  }
  private dropPool(y: number): void {
    const p = this.pools.get(y)
    if (!p) return
    this.jelly.remove(p.mesh); p.mesh.geometry.dispose(); this.freeSlots.push(p.slot); this.pools.delete(y)
  }
  private makeBead(to = this.beads): Bead {
    const [, index] = lathe(1), n = 21 * 14 * 3, pos = new Float32Array(n), nor = new Float32Array(n), geo = new THREE.BufferGeometry(), slot = this.takeSlot()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage)); geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3).setUsage(THREE.DynamicDrawUsage))
    geo.setIndex(new THREE.BufferAttribute(index, 1))
    const mesh = new THREE.Mesh(geo, this.mat.gbuf), b: Bead = { mesh, slot, pos, nor, color: 0 }
    mesh.frustumCulled = false; mesh.visible = false
    this.dress(mesh, m => this.bind(m, slot, b.color, 1, 1, MELT.dropDense))
    this.jelly.add(mesh); to.push(b)
    return b
  }
  /** 液の色と濃さの地図へ、1枚ぶん書き込む */
  private paint({ tint, n }: PoolMesh, y: number, { raw }: Field): void {
    const f = this.fieldTex.image.data as Uint16Array, H = THREE.DataUtils.toHalfFloat, g = (n - 1) / (WIDE * 2)
    for (let iz = 0, o = 0, p = y * n * n * 4; iz < n; iz++) for (let ix = 0; ix < n; ix++, o++, p += 4) {
      const v = raw[o]!, l = ix ? raw[o - 1]! : v, r = ix < n - 1 ? raw[o + 1]! : v, u = iz ? raw[o - n]! : v, d = iz < n - 1 ? raw[o + n]! : v
      f[p] = v ? H(v) : 0; f[p + 1] = r === l ? 0 : H((r - l) * g); f[p + 2] = d === u ? 0 : H((d - u) * g)
    }
    this.fieldTex.addLayerUpdate(y); this.fieldTex.needsUpdate = true
    const a = this.poolTex.image.data as Uint8Array, all = n * n
    for (let i = 0, A = y * all * 4, B = (y + LEVELS) * all * 4; i < all; i++, A += 4, B += 4) {
      const o = i * 7, k = 255 / Math.max(1e-7, tint[o + 6]!)
      a[A] = (tint[o]! * k) / 4; a[A + 1] = (tint[o + 1]! * k) / 4; a[A + 2] = (tint[o + 2]! * k) / 4
      a[B] = tint[o + 3]! * k; a[B + 1] = tint[o + 4]! * k; a[B + 2] = tint[o + 5]! * k
    }
    this.poolTex.addLayerUpdate(y); this.poolTex.addLayerUpdate(y + LEVELS)
    this.poolTex.needsUpdate = true
  }

  private takeSlot(): number {
    const slot = this.freeSlots.pop()
    if (slot === undefined) throw new Error('表示できる塊の数を超えました')
    for (const row of [3, 4]) this.blobData.fill(0, (row * MAX_BLOBS + slot) * 4, (row * MAX_BLOBS + slot + 1) * 4)
    return slot
  }

  /** 描く直前に、その塊の値を材質へ渡す */
  private dress(mesh: THREE.Mesh, bind: (m: THREE.ShaderMaterial) => void): void {
    mesh.onBeforeRender = (_r, _s, _c, _g, m) => bind(m as THREE.ShaderMaterial)
    mesh.onAfterRender = () => { this.sendDents(true) }
  }
  /** 沈みの表は大きいので、材質ごとに1コマ一度だけ送る。続く塊では、GPU に残っている同じ値を使う */
  private sendDents(on: boolean): void { (this.common.uDentA as Sent).needsUpdate = (this.common.uDentB as Sent).needsUpdate = on }

  /** 共通の材質に、いま描く塊の番号や色を渡す */
  private bind(m: THREE.ShaderMaterial, slot: number, color: number, sunk: number, fade: number, dense: number, rim: readonly number[] = [0, 1, 0, 1, 1]): void {
    const un = m.uniforms
    if (un.uSink) un.uSink.value = sunk
    if (un.uRim) { un.uLevel!.value = rim[0]; un.uRim.value = rim[1]; un.uDry!.value = rim[2]; un.uBody!.value = rim[3]; un.uFlow!.value = this.flowing }
    if (un.uStain) un.uStain.value = rim[4]
    if (un.uId) un.uId.value = slot
    else if (un.uAbsorb) {
      (un.uAbsorb.value as THREE.Vector3).fromArray(JELLIES[color % JELLIES.length]!.absorb)
      un.uDense!.value = dense
      un.uFade!.value = fade
    }
    this.sendDents(this.fed.get(m) !== this.frames)
    this.fed.set(m, this.frames)
    m.uniformsNeedUpdate = true
  }

  /** hint は、マウスで狙っているだけの列の、控えめな予告 */
  setGuide(cells: readonly GuideCell[], heights: readonly { x: number; z: number; y: number; h: number; a: number; dark?: boolean }[], angle: number, marks: readonly GuideMark[] = [], hint: readonly GuideCell[] = []): void {
    const P = this.guideGeo.getAttribute('iPos') as THREE.InstancedBufferAttribute
    const E = this.guideGeo.getAttribute('iEdge') as THREE.InstancedBufferAttribute
    const I = this.guideGeo.getAttribute('iInfo') as THREE.InstancedBufferAttribute
    let n = 0
    for (const h of heights) { P.setXYZ(n, h.x, h.y + 0.03, h.z); E.setXYZW(n, h.dark ? 1 : 0, 0, 0, 0); I.setXYZW(n, 1, h.h, h.dark ? Math.min(1, h.a * 1.4) : h.a, angle); n++ }
    for (const c of hint) { P.setXYZ(n, c.pos[0], c.pos[1] + 0.033, c.pos[2]); E.setXYZW(n, ...c.edges); I.setXYZW(n, 0, 1, 1, 0); n++ }
    for (const c of cells) { P.setXYZ(n, c.pos[0], c.pos[1] + 0.035, c.pos[2]); E.setXYZW(n, ...c.edges); I.setXYZW(n, 0, 0, 1, 0); n++ }
    for (const m of marks) { P.setXYZ(n, ...m.pos); E.setXYZW(n, ...m.edges); I.setXYZW(n, m.kind, m.size[0], m.size[1], 0); n++ }
    this.guideGeo.instanceCount = n
    P.needsUpdate = E.needsUpdate = I.needsUpdate = true
  }

  /** ラメの濃さと、元の形へ戻す行列を渡す。溶けて低くなった分は、縦に k 倍して消えた瞬間の高さで読む */
  private sprinkle(slot: number, amount: number, m: Float64Array, k = 1, y0 = 0): void {
    const d = this.blobData
    d[(MAX_BLOBS * 4 + slot) * 4] = amount
    for (let r = 0; r < 3; r++) { const o = (MAX_BLOBS * (5 + r) + slot) * 4, y = m[r * 4 + 1]!; d[o] = m[r * 4]!; d[o + 1] = y * k; d[o + 2] = m[r * 4 + 2]!; d[o + 3] = m[r * 4 + 3]! - y * y0 * (k - 1) }
  }

  private syncBlobs(dt: number, alpha: number): void {
    let bubbles = 0
    const bp = this.bubbleGeo.getAttribute('position') as THREE.BufferAttribute
    const bs = this.bubbleGeo.getAttribute('size') as THREE.BufferAttribute
    const bb = this.bubbleGeo.getAttribute('blob') as THREE.BufferAttribute
    const bk = this.bubbleGeo.getAttribute('sunk') as THREE.BufferAttribute
    for (const v of this.views.values()) {
      const { body } = v
      const before = v.fade
      v.fade += (v.aim - v.fade) * (1 - Math.exp(-dt * 13))
      if (Math.abs(v.aim - v.fade) < 0.003) v.fade = v.aim
      if (v.fade !== before) this.volDirty = true
      if (v.morph < 1) v.morph = Math.min(1, v.morph + dt / 0.2)
      if (!v.still || !body.asleep) {
        const m = v.morph * v.morph * (3 - 2 * v.morph)
        if (v.skin.update(body.asleep ? 1 : alpha, m, v.weld?.base ?? v.pos, v.weld?.baseN ?? v.nor)) {
          v.fresh = true
          v.mesh.geometry.getAttribute('position').needsUpdate = true
          v.mesh.geometry.getAttribute('normal').needsUpdate = true
          this.volDirty = true
        }
      }
      if (v.flat && !v.still) this.sprinkle(v.slot, 1, unbend(body.X, body.x, body.tick0, body.asleep ? 1 : alpha, v.flat))
      v.still = body.asleep && v.morph >= 1
      const j = JELLIES[body.color % JELLIES.length]!, o = v.slot * 4, d = this.blobData, q = MAX_BLOBS * 4 + o
      v.press += (body.press - v.press) * (1 - Math.exp(-dt * 40))
      d[q + MAX_BLOBS * 4] = v.press; d[q + MAX_BLOBS * 4 + 1] = 1; d[q + MAX_BLOBS * 4 + 2] = d[q + MAX_BLOBS * 4 + 3] = 0
      // 支えを失って落ち直す塊は、もうたわみの中にいる。効きを抜くと一瞬浮いて見える
      v.sunk = Math.max(landed(body), v.sunk)
      d[o] = j.absorb[0]; d[o + 1] = j.absorb[1]; d[o + 2] = j.absorb[2]; d[o + 3] = v.fade
      d[q] = j.scatter[0]; d[q + 1] = j.scatter[1]; d[q + 2] = j.scatter[2]; d[q + 3] = Math.min(1, 0.25 + v.fade * 0.75) * Math.min(1, v.fade * 8)
      if (!this.quality.bubbles || v.fade < 0.2) continue
      const { idx, w, size } = v.bubbles
      for (let i = 0; i < size.length && bubbles < bs.count; i++, bubbles++) {
        let x = 0, y = 0, z = 0
        for (let e = i * 8; e < i * 8 + 8; e++) {
          const k = idx[e]! * 3, u = w[e]!
          x += u * (body.tick0[k]! + (body.x[k]! - body.tick0[k]!) * alpha)
          y += u * (body.tick0[k + 1]! + (body.x[k + 1]! - body.tick0[k + 1]!) * alpha)
          z += u * (body.tick0[k + 2]! + (body.x[k + 2]! - body.tick0[k + 2]!) * alpha)
        }
        bp.setXYZ(bubbles, x, y, z); bs.setX(bubbles, size[i]!); bb.setX(bubbles, v.slot); bk.setX(bubbles, v.sunk)
      }
    }
    this.syncBonds(dt, alpha)
    this.flowing = this.residue.flowing(alpha)
    this.syncPools(alpha)
    for (const f of this.flows) bubbles = this.syncFlow(f, alpha, bubbles, bp, bs, bb, bk)
    this.bubbleGeo.setDrawRange(0, bubbles)
    bp.needsUpdate = bs.needsUpdate = bb.needsUpdate = bk.needsUpdate = true
    this.blobTex.needsUpdate = true
  }

  /** 変形した粒子から、光の減衰と周囲の遮りに使う粗い体積を作る */
  private syncVolume(alpha: number): void {
    if (!this.volDirty) return
    this.volDirty = false
    const F = this.volF, nx = volSide(), nz = nx, ny = VOL_Y, res = VOL_RES
    F.fill(0)
    for (const v of this.views.values()) {
      const { body } = v, j = JELLIES[body.color % JELLIES.length]!
      const r = j.absorb[0] / 4, g = j.absorb[1] / 4, b = j.absorb[2] / 4, { tick0, x, mass, n } = body, { fade } = v
      for (let i = 0; i < n; i++) {
        const k = i * 3
        const px = (tick0[k]! + (x[k]! - tick0[k]!) * alpha + 1) * res - 0.5
        const py = (tick0[k + 1]! + (x[k + 1]! - tick0[k + 1]!) * alpha + 1) * res - 0.5
        const pz = (tick0[k + 2]! + (x[k + 2]! - tick0[k + 2]!) * alpha + 1) * res - 0.5
        const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz)
        if (ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) continue
        const fx = px - ix, fy = py - iy, fz = pz - iz, m = mass[i]! * 27 * fade
        for (let e = 0; e < 8; e++) {
          const w = m * (e & 1 ? fx : 1 - fx) * (e & 2 ? fy : 1 - fy) * (e & 4 ? fz : 1 - fz)
          const o = (((iz + (e >> 2)) * ny + iy + ((e >> 1) & 1)) * nx + ix + (e & 1)) * 4
          F[o]! += w * r; F[o + 1]! += w * g; F[o + 2]! += w * b; F[o + 3]! += w
        }
      }
    }
    const at = [0, 0, 0, 0]
    for (const { melt, parts } of this.flows) for (const { data: { body, shown }, sheet, film, fade } of parts) {
      if (!film || !shown) continue
      const j = JELLIES[body.color % JELLIES.length]!, k = density(melt.tick) * 27 * fade
      for (let i = 0; i < body.n; i++) {
        sheet.carry(body.x[i * 3]!, body.x[i * 3 + 1]!, body.x[i * 3 + 2]!, at)
        const px = (at[0]! + 1) * res - 0.5, py = (at[1]! + 1) * res - 0.5, pz = (at[2]! + 1) * res - 0.5
        const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz)
        if (!at[3] || ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) continue
        const fx = px - ix, fy = py - iy, fz = pz - iz, m = body.mass[i]! * at[3]!
        for (let e = 0; e < 8; e++) {
          const w = m * (e & 1 ? fx : 1 - fx) * (e & 2 ? fy : 1 - fy) * (e & 4 ? fz : 1 - fz)
          const o = (((iz + (e >> 2)) * ny + iy + ((e >> 1) & 1)) * nx + ix + (e & 1)) * 4
          for (let a = 0; a < 3; a++) F[o + a]! += (w * k * j.absorb[a]!) / 4
          F[o + 3]! += w * 27
        }
      }
    }
    this.residue.each(alpha, (x, y, z, v, color) => {
      const j = JELLIES[color % JELLIES.length]!, px = (x + 1) * res - 0.5, py = (y + 1) * res - 0.5, pz = (z + 1) * res - 0.5
      const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz)
      if (ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) return
      const fx = px - ix, fy = py - iy, fz = pz - iz
      for (let e = 0; e < 8; e++) {
        const w = v * 27 * (e & 1 ? fx : 1 - fx) * (e & 2 ? fy : 1 - fy) * (e & 4 ? fz : 1 - fz), o = (((iz + (e >> 2)) * ny + iy + ((e >> 1) & 1)) * nx + ix + (e & 1)) * 4
        for (let a = 0; a < 3; a++) F[o + a]! += (w * MELT.dense * j.absorb[a]!) / 4
        F[o + 3]! += w
      }
    })
    const bytes = this.volTex.image.data as Uint8Array
    for (let i = 0; i < F.length; i++) bytes[i] = Math.min(255, F[i]! * 255 + 0.5)
    this.volTex.needsUpdate = true
  }

  /** 受けのくぼみに使う接触の記録を受け取る */
  feel(contacts: readonly Contact[]): void { this.dents.feel(contacts) }

  private *bodies(): Generator<SoftBody> { for (const v of this.views.values()) yield v.body }

  private pass(m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null): void {
    this.gl.setRenderTarget(to)
    this.quad.material = m
    this.gl.render(this.quadScene, this.flat)
  }

  /** dt は視点の時計、move は形と色の時計。一時停止では move だけを0にし、最後の形を保つ */
  render(dt: number, alpha: number, move = dt): void {
    if (!this.w) return
    const { gl, rig, common, mat } = this
    gl.info.reset()
    this.frames++
    this.syncBlobs(move, alpha)
    this.syncVolume(alpha)
    if (move > 0) this.dents.update(move, this.bodies())
    common.uDentN!.value = this.dents.count
    rig.update(dt, this.w, this.h)
    const cam = rig.cam, e = cam.matrixWorld.elements, pr = cam.projectionMatrix.elements
    const X = common.uRayX!.value as THREE.Vector3, Y = common.uRayY!.value as THREE.Vector3, Z = common.uRayZ!.value as THREE.Vector3
    X.set(e[0]!, e[1]!, e[2]!).multiplyScalar(1 / pr[0]!)
    Y.set(e[4]!, e[5]!, e[6]!).multiplyScalar(1 / pr[5]!)
    Z.set(-e[8]!, -e[9]!, -e[10]!).addScaledVector(X, pr[8]!).addScaledVector(Y, pr[9]!)
    ;(common.uCam!.value as THREE.Vector3).copy(cam.position)
    ;(common.uViewProj!.value as THREE.Matrix4).multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
    ;(common.uRes!.value as THREE.Vector2).set(this.iw, this.ih)
    ;(common.uDepthRange!.value as THREE.Vector2).set(Math.max(0.5, rig.dist - 10), 20)
    this.syncNext(dt)
    common.uPxPerUnit!.value = (this.ih * pr[5]!) / 2 / rig.dist
    common.uCamDist!.value = rig.dist
    common.uGuide!.value = this.guide
    common.uWall!.value = this.wall
    const studio = ((rig.base - CAMERA.azimuth) * Math.PI) / 180
    ;(common.uStudio!.value as THREE.Vector2).set(Math.cos(studio), Math.sin(studio))
    mat.guide.uniforms.uShow!.value = this.guide
    ;(mat.guide.uniforms.uTint!.value as THREE.Vector3).set(this.guideTint.r, this.guideTint.g, this.guideTint.b)
    mat.guide.uniforms.uValid!.value = this.guideValid ? 1 : 0
    ;(mat.glass.uniforms.uEye!.value as THREE.Vector2).set(Math.sin(rig.azimuth), Math.cos(rig.azimuth))
    mat.tone.uniforms.uVeil!.value = this.veil

    gl.setClearColor(0x000000, 0)
    // 1. 光源から見た通過距離
    gl.setRenderTarget(this.rtLight); gl.clear(true, false, false)
    this.jelly.overrideMaterial = mat.light
    const next = this.next?.mesh, seen = !!next?.visible
    if (next) next.visible = false
    gl.render(this.jelly, cam)
    if (next) next.visible = seen
    // 2. 台座と背景、奥の壁
    const [A, B, C] = this.ping as [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget, THREE.WebGLRenderTarget]
    this.pass(mat.bg, B)
    mat.copy.uniforms.uSrc!.value = B.texture
    this.pass(mat.copy, A)
    mat.glass.uniforms.uFrontSide!.value = 0; mat.glass.uniforms.uFront!.value = this.back[this.quality.layers - 1]!.texture; mat.glass.uniforms.uBehind!.value = B.texture
    if (this.wall > 0) gl.render(this.caseScene, cam)
    // 3. 手前から順に、塊の表と裏を画素ごとに取り出す
    const n = this.quality.layers
    for (let k = 0; k < n; k++) {
      const f = this.front[k]!, b = this.back[k]!
      mat.gbuf.uniforms.uMode!.value = k ? 1 : 0
      mat.gbuf.uniforms.uPrevFront!.value = k ? this.front[k - 1]!.texture : this.back[n - 1]!.texture
      mat.gbuf.uniforms.uPrevBack!.value = k ? this.back[k - 1]!.texture : this.back[n - 1]!.texture
      this.jelly.overrideMaterial = mat.gbuf
      gl.setRenderTarget(f); gl.clear(true, true, false); gl.render(this.jelly, cam)
      mat.gback.uniforms.uPrevFront!.value = f.texture
      mat.gback.uniforms.uPrevBack!.value = f.texture
      this.jelly.overrideMaterial = mat.gback
      gl.setRenderTarget(b); gl.clear(true, true, false); gl.render(this.jelly, cam)
    }
    // 4. 奥の層から重ねる。読むバッファと書くバッファは常に別
    let src = A, dst = B, old = C
    for (let k = n - 1; k >= 0; k--) {
      const s = mat.shade.uniforms
      s.uFront!.value = this.front[k]!.texture; s.uBack!.value = this.back[k]!.texture; s.uBehind!.value = src.texture
      s.uTouch!.value = k === 0 && this.quality.touch ? 1 : 0
      const next = k + 1 < n ? k + 1 : k
      s.uNext!.value = next === k ? 0 : 1; s.uTop!.value = k ? 0 : 1
      s.uFrontN!.value = this.front[next]!.texture; s.uBackN!.value = this.back[next]!.texture; s.uBehindN!.value = next === k ? src.texture : old.texture
      this.pass(mat.shade, dst);
      // 一つ前の画も残す。奥の層を重ねる前の景色として、次に読む
      [src, dst, old] = [dst, old, src]
    }
    // 5. 気泡と目安、手前の壁
    gl.setRenderTarget(src)
    if (this.quality.bubbles) { mat.bubble.uniforms.uFront!.value = this.front[0]!.texture; gl.render(this.bubbleScene, cam) }
    if (this.guide > 0.01) { mat.guide.uniforms.uFront!.value = this.front[0]!.texture; gl.render(this.guideScene, cam) }
    mat.copy.uniforms.uSrc!.value = src.texture
    this.pass(mat.copy, dst)
    mat.glass.uniforms.uFrontSide!.value = 1; mat.glass.uniforms.uFront!.value = this.front[0]!.texture; mat.glass.uniforms.uBehind!.value = src.texture
    if (this.wall > 0) gl.render(this.caseScene, cam)
    // 6. 色を画面に合わせる
    mat.tone.uniforms.uSrc!.value = dst.texture
    this.pass(mat.tone, this.rtTone)
    mat.fxaa.uniforms.uSrc!.value = this.rtTone.texture
    ;(mat.fxaa.uniforms.uTexel!.value as THREE.Vector2).set(1 / this.iw, 1 / this.ih)
    this.pass(mat.fxaa, null)
  }

  get size(): string { return `${this.iw}×${this.ih}` }

  /** いまの視点を写し取り、画面上の点を盤面への線に直す。あとでカメラが動いても結果は変わらない */
  sight(): (px: number, py: number) => { o: [number, number, number]; d: [number, number, number] } {
    const { cam } = this.rig, back = cam.matrixWorld.clone().multiply(cam.projectionMatrixInverse), at = cam.position.clone(), { w, h } = this, v = new THREE.Vector3()
    return (px, py) => {
      v.set((px / w) * 2 - 1, 1 - (py / h) * 2, 0.5).applyMatrix4(back).sub(at).normalize()
      return { o: [at.x, at.y, at.z], d: [v.x, v.y, v.z] }
    }
  }
}

/** 液の色の地図。高さごとに、吸収と散乱を1枚ずつ */
function poolTexture(res: number): THREE.DataArrayTexture {
  const n = res * WIDE + 1, t = new THREE.DataArrayTexture(new Uint8Array(n * n * 4 * LEVELS * 2), n, n, LEVELS * 2)
  t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType
  t.minFilter = t.magFilter = THREE.LinearFilter
  t.needsUpdate = true
  return t
}

/** 液の濃さと、その傾きの地図 */
function fieldTexture(res: number): THREE.DataArrayTexture {
  const n = res * WIDE + 1, t = new THREE.DataArrayTexture(new Uint16Array(n * n * 4 * LEVELS), n, n, LEVELS)
  t.format = THREE.RGBAFormat; t.type = THREE.HalfFloatType
  t.minFilter = t.magFilter = THREE.LinearFilter
  t.needsUpdate = true
  return t
}

function lightMatrix(): THREE.Matrix4 {
  const d = new THREE.Vector3(0.40, -1.0, 0.62).normalize()
  const x = new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 0, -1)).normalize()
  const y = new THREE.Vector3().crossVectors(x, d)
  const c = new THREE.Vector3(WIDE / 2, 2.2, WIDE / 2), s = 1 / (6.6 + (WIDE - 4) * 0.9)
  return new THREE.Matrix4().set(
    x.x * s, x.y * s, x.z * s, -x.dot(c) * s,
    y.x * s, y.y * s, y.z * s, -y.dot(c) * s,
    d.x, d.y, d.z, -d.dot(c),
    0, 0, 0, 1,
  )
}

/** 液膜を描く時刻(tick)。膜と残液の受け渡しは、同じフレームで必ず同じ時刻を見る */
const flowTime = (f: Flow, alpha: number): number => Math.max(0, ((f.melt.pour.steps - 1 + alpha) * RULES.tickHz) / PHYS.hz)

/** 下のたわみへの乗り具合。落ちるあいだに0から1へ移り、着地の瞬間に下の塊とそろう */
function landed(b: SoftBody): number {
  if (b.mode === 'held') return 0
  if (b.mode !== 'fall') return 1
  return Math.min(1, Math.max(0, (b.fallFrom - b.pos[1]) / Math.max(1e-3, b.fallFrom - b.fallTo)))
}

function makeBubbles(body: SoftBody, seed: number): View['bubbles'] {
  let s = (seed * 7919 + 17) >>> 0
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
  const pts: number[][] = [], size: number[] = []
  const f = new Float64Array(4)
  for (const c of body.cells) for (let i = 0; i < LOOK.bubblesPerCell; i++) {
    const p = [c[0] + rnd(), c[1] + rnd(), c[2] + rnd()]
    field(body.cells, p[0]!, p[1]!, p[2]!, f)
    if (f[0]! < ISO + 0.3) continue
    pts.push(p); size.push(0.0075 + 0.026 * rnd() ** 3.2)
  }
  const idx = new Int32Array(pts.length * 8), w = new Float64Array(pts.length * 8)
  pts.forEach((p, i) => body.embed(p[0]!, p[1]!, p[2]!, idx, w, i * 8))
  return { idx, w, size: new Float32Array(size) }
}

/** 角の丸い、上端と下端を磨いた薄い壁。断面を角丸四角に沿って回す。 */
function caseGeometry(top: number): THREE.BufferGeometry {
  const half = WIDE / 2 + 0.062, r = 0.24, t = 0.047, y0 = -0.055
  const path: [number, number, number, number][] = []
  const arc = 10
  for (let q = 0; q < 4; q++) {
    const cx = (q === 0 || q === 3 ? 1 : -1) * (half - r), cz = (q < 2 ? 1 : -1) * (half - r)
    for (let i = 0; i <= arc; i++) {
      const a = (q + i / arc) * (Math.PI / 2), nx = Math.cos(a), nz = Math.sin(a)
      path.push([cx + nx * r, cz + nz * r, nx, nz])
    }
  }
  const prof: [number, number, number, number][] = [[-t, y0, -1, 0]]
  for (const y of [0.4, 2, 4, top - t - 0.12]) prof.push([-t, y, -1, 0])
  for (let i = 0; i <= 10; i++) { const a = Math.PI - (i / 10) * Math.PI; prof.push([Math.cos(a) * t, top - t + Math.sin(a) * t, Math.cos(a), Math.sin(a)]) }
  for (const y of [top - t - 0.12, 4, 2, 0.4, y0]) prof.push([t, y, 1, 0])
  for (let i = 1; i <= 6; i++) { const a = (-i / 6) * Math.PI; prof.push([Math.cos(a) * t, y0 + Math.sin(a) * t, Math.cos(a), Math.sin(a)]) }
  const pos: number[] = [], nor: number[] = [], idx: number[] = []
  for (const [x, z, nx, nz] of path) for (const [o, y, no, ny] of prof) {
    pos.push(WIDE / 2 + x + nx * o, y, WIDE / 2 + z + nz * o); nor.push(nx * no, ny, nz * no)
  }
  const m = prof.length
  for (let i = 0; i < path.length; i++) for (let j = 0; j < m - 1; j++) {
    const a = i * m + j, b = ((i + 1) % path.length) * m + j
    idx.push(a, a + 1, b, b, a + 1, b + 1)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setIndex(idx)
  return g
}

function digitTexture(): THREE.Texture {
  const c = document.createElement('canvas')
  c.width = 64 * 7; c.height = 64
  const x = c.getContext('2d')!
  x.fillStyle = '#fff'; x.font = '600 50px "Hiragino Maru Gothic ProN","BIZ UDPGothic","Segoe UI",sans-serif'
  x.textAlign = 'center'; x.textBaseline = 'middle'
  for (let i = 0; i < 7; i++) x.fillText(String(i), i * 64 + 32, 35)
  const t = new THREE.CanvasTexture(c)
  t.generateMipmaps = true
  t.minFilter = THREE.LinearMipmapLinearFilter
  return t
}
