import * as THREE from 'three'
import type { BlobId, V3 } from '../game/types'
import { SoftBody } from '../physics/body'
import type { Contact } from '../physics/world'
import { buildSurface, field, ISO, type Surface } from '../physics/shape'
import { Skin } from '../physics/skin'
import { CAMERA, JELLIES, LOOK, MELT, QUALITY, RULES, type Quality, type QualityName } from '../tuning'
import { CameraRig } from './camera'
import { Dents } from './dents'
import * as G from './glsl'
import { density, Draft, Melt, type Plan, type Pose, type MeltMesh, type Pour } from './melt'

const MAX_BLOBS = 128
const VOL = { x: 18, y: 33, z: 18, res: 3 }

type View = {
  body: SoftBody; slot: number; mesh: THREE.Mesh; skin: Skin
  pos: Float32Array; nor: Float32Array
  morph: number; still: boolean; fade: number; aim: number
  /** ならした接触の潰れ */
  press: number
  /** くぼみのたわみに乗る割合。構え中は0、着地で1 */
  sunk: number
  bubbles: { idx: Int32Array; w: Float64Array; size: Float32Array }
}
/** 溶けている断片ひとつ。ふつうの塊と同じ深度・光の描画に、別の形で加わる */
type Puddle = { mesh: THREE.Mesh; slot: number; data: MeltMesh; sheet: Melt['sheets'][number]; fade: number; film: boolean; bubbles: View['bubbles'] | null }
type Flow = { melt: Melt; parts: Puddle[]; shown: number }
export type GuideCell = { pos: V3; edges: [number, number, number, number] }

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
  guideTint = new THREE.Color(1, 1, 1)
  guideValid = true
  veil = 0
  private views = new Map<BlobId, View>()
  private flows: Flow[] = []
  private draft: Draft | null = null
  private dents = new Dents()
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
  private blobData = new Float32Array(MAX_BLOBS * 3 * 4)
  private blobTex: THREE.DataTexture
  private volF = new Float32Array(VOL.x * VOL.y * VOL.z * 4)
  private volB = new Uint8Array(VOL.x * VOL.y * VOL.z * 4)
  private volTex: THREE.Data3DTexture
  private bubbleGeo = new THREE.BufferGeometry()
  private guideGeo = new THREE.InstancedBufferGeometry()
  private w = 0
  private h = 0
  private iw = 0
  private ih = 0
  private volDirty = true

  constructor(readonly canvas: HTMLCanvasElement) {
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' })
    this.gl.autoClear = false
    this.gl.outputColorSpace = THREE.LinearSRGBColorSpace   // 色の変換は TONE_FRAG で一度だけ行う
    this.gl.toneMapping = THREE.NoToneMapping
    this.gl.info.autoReset = false
    if (!this.gl.extensions.has('EXT_color_buffer_float') && !this.gl.extensions.has('EXT_color_buffer_half_float'))
      throw new Error('この端末では浮動小数の描画バッファを使えません')

    this.blobTex = new THREE.DataTexture(this.blobData, MAX_BLOBS, 3, THREE.RGBAFormat, THREE.FloatType)
    this.volTex = new THREE.Data3DTexture(this.volB, VOL.x, VOL.y, VOL.z)
    this.volTex.format = THREE.RGBAFormat
    this.volTex.minFilter = this.volTex.magFilter = THREE.LinearFilter
    this.volTex.unpackAlignment = 1

    const u = <T>(value: T): THREE.IUniform<T> => ({ value })
    this.common = {
      uCam: u(new THREE.Vector3()), uViewProj: u(new THREE.Matrix4()),
      uRayX: u(new THREE.Vector3()), uRayY: u(new THREE.Vector3()), uRayZ: u(new THREE.Vector3()),
      uRes: u(new THREE.Vector2()), uDepthRange: u(new THREE.Vector2()), uPxPerUnit: u(1), uCamDist: u(1),
      uLightMat: u(lightMatrix()), uLightMap: u(null), uVol: u(this.volTex), uGuide: u(0), uStudio: u(new THREE.Vector2(1, 0)),
      uDentA: u(this.dents.a), uDentB: u(this.dents.b), uDentN: u(0),
    }
    const make = (vert: string, frag: string, extra: Record<string, THREE.IUniform> = {}, opt: THREE.ShaderMaterialParameters = {}) =>
      new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: vert, fragmentShader: frag, uniforms: { ...this.common, ...extra },
        depthTest: false, depthWrite: false, toneMapped: false, ...opt,
      })
    const over: THREE.ShaderMaterialParameters = {
      transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    }
    const depth: THREE.ShaderMaterialParameters = { depthTest: true, depthWrite: true, blending: THREE.NoBlending }
    this.mat = {
      bg: make(G.FULLSCREEN_VERT, G.BACKGROUND_FRAG, {}, { blending: THREE.NoBlending }),
      copy: make(G.FULLSCREEN_VERT, 'precision highp float; in vec2 vUv; uniform sampler2D uSrc; out vec4 o; void main() { o = textureLod(uSrc, vUv, 0.0); }', { uSrc: u(null) }, { blending: THREE.NoBlending }),
      gbuf: make(G.JELLY_VERT, G.GBUFFER_FRAG, { uId: u(0), uSink: u(0), uMode: u(0), uPrevFront: u(null), uPrevBack: u(null) }, depth),
      gback: make(G.JELLY_VERT, G.GBUFFER_FRAG, { uId: u(0), uSink: u(0), uMode: u(2), uPrevFront: u(null), uPrevBack: u(null) }, { ...depth, side: THREE.BackSide }),
      light: make(G.LIGHTMAP_VERT, G.LIGHTMAP_FRAG, { uAbsorb: u(new THREE.Vector3()), uFade: u(1), uSink: u(0), uSpan: u(1) }, {
        side: THREE.DoubleSide, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      }),
      shade: make(G.FULLSCREEN_VERT, G.SHADE_FRAG, { uFront: u(null), uBack: u(null), uBehind: u(null), uBlobs: u(this.blobTex), uMarch: u(5), uLightSteps: u(4), uTouch: u(0) }, { blending: THREE.NoBlending }),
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

    const glass = new THREE.Mesh(caseGeometry(6.15), this.mat.glass)
    glass.frustumCulled = false
    this.caseScene.add(glass)

    const cap = 1200
    for (const [name, k] of [['position', 3], ['size', 1], ['blob', 1], ['sunk', 1]] as const)
      this.bubbleGeo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(cap * k), k).setUsage(THREE.DynamicDrawUsage))
    const pts = new THREE.Points(this.bubbleGeo, this.mat.bubble)
    pts.frustumCulled = false
    this.bubbleScene.add(pts)

    this.guideGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3))
    this.guideGeo.setIndex([0, 1, 2, 0, 2, 3])
    for (const [name, k] of [['iPos', 3], ['iEdge', 4], ['iInfo', 4]] as const)
      this.guideGeo.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(32 * k), k).setUsage(THREE.DynamicDrawUsage))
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
    if (remesh) for (const v of [...this.views.values()]) { this.drop(v.body.id); this.add(v.body) }
    this.w = 0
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
    this.ping = [0, 1].map(() => new THREE.WebGLRenderTarget(iw, ih, {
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

  add(body: SoftBody, parentCells?: readonly V3[]): void {
    const { surf, key } = surfaceFor(body.cells, parentCells, this.quality.mesh)
    const skin = new Skin(body, surf, key)
    const geo = new THREE.BufferGeometry()
    const pos = new Float32Array(surf.pos.length), nor = new Float32Array(surf.pos.length)
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage))
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3).setUsage(THREE.DynamicDrawUsage))
    geo.setAttribute('rest', new THREE.BufferAttribute(surf.pos, 3))
    geo.setIndex(new THREE.BufferAttribute(surf.index, 1))
    const slot = this.takeSlot()
    const mesh = new THREE.Mesh(geo, this.mat.gbuf)
    mesh.frustumCulled = false
    const view: View = {
      body, slot, mesh, skin, pos, nor, morph: parentCells ? 0 : 1, still: false, fade: 1, aim: 1, press: body.press, sunk: landed(body),
      bubbles: makeBubbles(body, slot),
    }
    mesh.onBeforeRender = (_r, _s, _c, _g, m) => this.bind(m as THREE.ShaderMaterial, slot, body.color, view.sunk, view.fade, 1)
    this.jelly.add(mesh)
    this.views.set(body.id, view)
    this.volDirty = true
  }

  drop(id: BlobId): void {
    const v = this.views.get(id)
    if (!v) return
    this.jelly.remove(v.mesh)
    v.mesh.geometry.dispose()
    this.freeSlots.push(v.slot)
    this.views.delete(id)
    this.volDirty = true
  }
  clear(): void { this.draft = null; for (const id of [...this.views.keys()]) this.drop(id); this.dry(); this.dents.clear() }

  /** 表示の濃さ。手前を遮る塊や、消える塊を薄くする */
  setFade(id: BlobId, aim: number, now = false): void {
    const v = this.views.get(id)
    if (v) { v.aim = aim; if (now) v.fade = aim }
  }

  /** 次に溶ける層のうち、盤面だけで決まる部分を先に作る仕事。1つずつ別のフレームで呼べる */
  foresee(plan: Plan, bodies: readonly { body: Pose; cells: readonly V3[]; parent?: readonly V3[] }[]): (() => void)[] {
    const q = this.quality
    return [
      () => { this.draft = new Draft(plan, LOOK.faceParams[q.mesh], q.fineMelt, this.eye(), q) },
      ...bodies.map(({ body, cells, parent }, i) => () => { this.draft?.still(i, surfaceFor(cells, parent, q.mesh).surf, body) }),
    ]
  }
  /** 開始画面のうちに一度だけ空で溶かし、最初の消去で計算が引っかからないようにする */
  rehearse(): (() => void)[] {
    const row: V3[] = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]], q = this.quality
    const gone = [0, 1, 2, 3].map(z => {
      const cells = row.map(c => [c[0], 1, z] as V3), body = new SoftBody(-1, row, z)
      body.setPose([body.pivot[0], body.pivot[1] + 1, body.pivot[2] + z], [0, 0, 0, 1])
      return { body, cells, parent: cells }
    })
    const left = [0, 1, 2, 3].map(z => ({ body: gone[0]!.body, cells: [[z, z % 2 ? 2 : 0, z]] as V3[] }))
    const plan: Plan = { gone: gone.map(g => ({ cells: g.cells, color: g.body.color })), left }, { surf, key } = surfaceFor(row, undefined, q.mesh)
    let d: Draft, m: Melt
    return [
      () => { d = new Draft(plan, LOOK.faceParams[q.mesh], q.fineMelt, this.eye(), q) },
      ...gone.map(({ body }, i) => () => { d.still(i, surf, body) }),
      () => { m = new Melt({ gone, left, steps: 0 }, LOOK.faceParams[q.mesh], q.fineMelt, this.eye(), q, b => ({ surf, skin: new Skin(b, surf, key) }), d) },
      ...[2, 9, 16, 20, 23, 25, 28, 34].map(t => () => { m.update(t) }),
    ]
  }
  private eye(): readonly [number, number] { return [Math.sin(this.rig.azimuth), Math.cos(this.rig.azimuth)] }

  /** 消える層を、いまの形のまま液体に替える。以後の形は p.steps だけで決まる */
  pour(p: Pour): void {
    const melt = new Melt(p, LOOK.faceParams[this.quality.mesh], this.quality.fineMelt, this.eye(), this.quality, (body, parent) => {
      const { surf, key } = surfaceFor(body.cells, parent, this.quality.mesh)
      return { surf, skin: new Skin(body, surf, key) }
    }, this.draft)
    this.draft = null
    const parts = melt.films.flatMap(f => (f.drops ? [[f, f.mesh], [f, f.drops]] as const : [[f, f.mesh]] as const)).map(([{ sheet, mesh: film }, data]): Puddle => {
      const geo = new THREE.BufferGeometry(), slot = this.takeSlot()
      for (const [name, a, k] of [['position', data.pos, 3], ['normal', data.nor, 3], ['wet', data.wet, 1]] as const)
        geo.setAttribute(name, new THREE.BufferAttribute(a, k).setUsage(THREE.DynamicDrawUsage))
      geo.setAttribute('rest', new THREE.BufferAttribute(data.rest, 3))
      geo.setIndex(new THREE.BufferAttribute(data.index, 1))
      const mesh = new THREE.Mesh(geo, this.mat.gbuf), part: Puddle = { mesh, slot, data, sheet, fade: 1, film: data === film, bubbles: data === film && this.quality.bubbles ? makeBubbles(data.body, slot) : null }
      mesh.frustumCulled = false
      mesh.onBeforeRender = (_r, _s, _c, _g, m) => this.bind(m as THREE.ShaderMaterial, slot, data.body.color, 1, part.fade, part.film ? density(melt.tick) : MELT.dropDense)
      this.jelly.add(mesh)
      return part
    })
    this.flows.push({ melt, parts, shown: -1 })
    this.dents.freeze(melt.sheets.map(s => s.y1))
    this.volDirty = true
  }

  /** 上の塊を放す。保っていた沈みも、ここから戻り始める */
  loosen(): void { this.dents.freeze([]) }

  /** 溶け終えた、または場面が変わったときの片付け */
  dry(): void {
    for (const f of this.flows) for (const p of f.parts) { this.jelly.remove(p.mesh); p.mesh.geometry.dispose(); this.freeSlots.push(p.slot) }
    this.flows = []
    this.dents.freeze([])
    this.volDirty = true
  }

  /** 溶けている断片の形・色・気泡を、この時刻に合わせる */
  private syncFlow(f: Flow, alpha: number, bubbles: number, bp: THREE.BufferAttribute, bs: THREE.BufferAttribute, bb: THREE.BufferAttribute, bk: THREE.BufferAttribute): number {
    const { melt, parts } = f, t = Math.max(0, ((melt.pour.steps - 1 + alpha) * RULES.tickHz) / 120), fresh = t !== f.shown
    if (fresh) { melt.update(t); f.shown = t; this.volDirty = true }
    const dense = density(t), melted = 0.92 * Math.max(0, Math.min(1, (t - 2) / 9)), d = this.blobData, at = [0, 0, 0, 0]
    for (const p of parts) {
      const { body } = p.data, j = JELLIES[body.color % JELLIES.length]!, g = p.mesh.geometry
      p.mesh.visible = p.data.shown
      if (fresh && p.data.shown) for (const name of p.film ? ['position', 'normal', 'wet'] : ['position', 'normal']) g.getAttribute(name).needsUpdate = true
      // 形で消えるのが先。薄めるのは、最後に残ったしずくだけ
      p.fade = 1 - 0.55 * Math.max(0, Math.min(1, (t - MELT.end + 4) / 4))
      const o = p.slot * 4, q = MAX_BLOBS * 4 + o
      d[o] = j.absorb[0]; d[o + 1] = j.absorb[1]; d[o + 2] = j.absorb[2]; d[o + 3] = p.fade
      d[q] = j.scatter[0]; d[q + 1] = j.scatter[1]; d[q + 2] = j.scatter[2]; d[q + 3] = 1
      d[q + MAX_BLOBS * 4] = 0; d[q + MAX_BLOBS * 4 + 1] = p.film ? dense : MELT.dropDense; d[q + MAX_BLOBS * 4 + 2] = p.film ? melted : 1
      if (!this.quality.bubbles || t > 26 || !p.bubbles) continue
      // 気泡は液面へ昇り、一つずつ、少しふくらんで消える
      const { idx, w, size } = p.bubbles, { sheet } = p
      for (let b = 0; b < size.length && bubbles < bs.count; b++) {
        const pop = 9 + ((b * 0.618 + p.slot * 0.377) % 1) * 16, up = Math.max(0, Math.min(1, (t - pop + 9) / 8)), big = size[b]! * (1 + 0.7 * up)
        if (t > pop + 1.2) continue
        let x = 0, y = 0, z = 0
        for (let e = b * 8; e < b * 8 + 8; e++) { const k = idx[e]! * 3; x += w[e]! * body.x[k]!; y += w[e]! * body.x[k + 1]!; z += w[e]! * body.x[k + 2]! }
        sheet.carry(x, y + (sheet.y1 - 0.02 - y) * up * up, z, at)
        if (at[3]! <= 0) continue
        bp.setXYZ(bubbles, at[0]!, at[1]! - big * 0.6, at[2]!); bs.setX(bubbles, big * Math.min(1, (pop + 1.2 - t) / 1.2)); bb.setX(bubbles, p.slot); bk.setX(bubbles, 1); bubbles++
      }
    }
    return bubbles
  }

  private takeSlot(): number {
    const slot = this.freeSlots.pop()
    if (slot === undefined) throw new Error('表示できる塊の数を超えました')
    return slot
  }

  /** 共通の材質に、いま描く塊の番号や色を渡す */
  private bind(m: THREE.ShaderMaterial, slot: number, color: number, sunk: number, fade: number, dense: number): void {
    const un = m.uniforms
    if (un.uSink) un.uSink.value = sunk
    if (un.uId) un.uId.value = slot
    else if (un.uAbsorb) {
      (un.uAbsorb.value as THREE.Vector3).fromArray(JELLIES[color % JELLIES.length]!.absorb).multiplyScalar(dense)
      un.uFade!.value = fade
    }
    m.uniformsNeedUpdate = true
  }

  setGuide(cells: readonly GuideCell[], heights: readonly { x: number; z: number; y: number; h: number; a: number }[], angle: number): void {
    const P = this.guideGeo.getAttribute('iPos') as THREE.InstancedBufferAttribute
    const E = this.guideGeo.getAttribute('iEdge') as THREE.InstancedBufferAttribute
    const I = this.guideGeo.getAttribute('iInfo') as THREE.InstancedBufferAttribute
    let n = 0
    for (const h of heights) { P.setXYZ(n, h.x, h.y + 0.03, h.z); E.setXYZW(n, 0, 0, 0, 0); I.setXYZW(n, 1, h.h, h.a, angle); n++ }
    for (const c of cells) { P.setXYZ(n, c.pos[0], c.pos[1] + 0.035, c.pos[2]); E.setXYZW(n, ...c.edges); I.setXYZW(n, 0, 0, 1, 0); n++ }
    this.guideGeo.instanceCount = n
    P.needsUpdate = E.needsUpdate = I.needsUpdate = true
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
        if (v.skin.update(body.asleep ? 1 : alpha, m, v.pos, v.nor)) {
          v.mesh.geometry.getAttribute('position').needsUpdate = true
          v.mesh.geometry.getAttribute('normal').needsUpdate = true
          this.volDirty = true
        }
      }
      v.still = body.asleep && v.morph >= 1
      const j = JELLIES[body.color % JELLIES.length]!, o = v.slot * 4, d = this.blobData, q = MAX_BLOBS * 4 + o
      v.press += (body.press - v.press) * (1 - Math.exp(-dt * 40))
      d[q + MAX_BLOBS * 4] = v.press; d[q + MAX_BLOBS * 4 + 1] = 1; d[q + MAX_BLOBS * 4 + 2] = 0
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
    for (const f of this.flows) bubbles = this.syncFlow(f, alpha, bubbles, bp, bs, bb, bk)
    this.bubbleGeo.setDrawRange(0, bubbles)
    bp.needsUpdate = bs.needsUpdate = bb.needsUpdate = bk.needsUpdate = true
    this.blobTex.needsUpdate = true
  }

  /** 変形した粒子から、光の減衰と周囲の遮りに使う粗い体積を作る */
  private syncVolume(alpha: number): void {
    if (!this.volDirty) return
    this.volDirty = false
    const F = this.volF, { x: nx, y: ny, z: nz, res } = VOL
    F.fill(0)
    for (const v of this.views.values()) {
      const { body } = v, j = JELLIES[body.color % JELLIES.length]!
      const r = j.absorb[0] / 4, g = j.absorb[1] / 4, b = j.absorb[2] / 4
      for (let i = 0; i < body.n; i++) {
        const k = i * 3
        const px = (body.tick0[k]! + (body.x[k]! - body.tick0[k]!) * alpha + 1) * res - 0.5
        const py = (body.tick0[k + 1]! + (body.x[k + 1]! - body.tick0[k + 1]!) * alpha + 1) * res - 0.5
        const pz = (body.tick0[k + 2]! + (body.x[k + 2]! - body.tick0[k + 2]!) * alpha + 1) * res - 0.5
        const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz)
        if (ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) continue
        const fx = px - ix, fy = py - iy, fz = pz - iz, m = body.mass[i]! * 27 * v.fade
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
    for (let i = 0; i < F.length; i++) this.volB[i] = Math.min(255, F[i]! * 255 + 0.5)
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
    common.uPxPerUnit!.value = (this.ih * pr[5]!) / 2 / rig.dist
    common.uCamDist!.value = rig.dist
    common.uGuide!.value = this.guide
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
    gl.render(this.jelly, cam)
    // 2. 台座と背景、奥の壁
    const [A, B] = this.ping as [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget]
    this.pass(mat.bg, B)
    mat.copy.uniforms.uSrc!.value = B.texture
    this.pass(mat.copy, A)
    mat.glass.uniforms.uFrontSide!.value = 0; mat.glass.uniforms.uFront!.value = this.back[this.quality.layers - 1]!.texture; mat.glass.uniforms.uBehind!.value = B.texture
    gl.render(this.caseScene, cam)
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
    let src = A, dst = B
    for (let k = n - 1; k >= 0; k--) {
      const s = mat.shade.uniforms
      s.uFront!.value = this.front[k]!.texture; s.uBack!.value = this.back[k]!.texture; s.uBehind!.value = src.texture
      s.uTouch!.value = k === 0 && this.quality.touch ? 1 : 0
      this.pass(mat.shade, dst);
      [src, dst] = [dst, src]
    }
    // 5. 気泡と目安、手前の壁
    gl.setRenderTarget(src)
    if (this.quality.bubbles) { mat.bubble.uniforms.uFront!.value = this.front[0]!.texture; gl.render(this.bubbleScene, cam) }
    if (this.guide > 0.01) { mat.guide.uniforms.uFront!.value = this.front[0]!.texture; gl.render(this.guideScene, cam) }
    mat.copy.uniforms.uSrc!.value = src.texture
    this.pass(mat.copy, dst)
    mat.glass.uniforms.uFrontSide!.value = 1; mat.glass.uniforms.uFront!.value = this.front[0]!.texture; mat.glass.uniforms.uBehind!.value = src.texture
    gl.render(this.caseScene, cam)
    // 6. 色を画面に合わせる
    mat.tone.uniforms.uSrc!.value = dst.texture
    this.pass(mat.tone, this.rtTone)
    mat.fxaa.uniforms.uSrc!.value = this.rtTone.texture
    ;(mat.fxaa.uniforms.uTexel!.value as THREE.Vector2).set(1 / this.iw, 1 / this.ih)
    this.pass(mat.fxaa, null)
  }

  get size(): string { return `${this.iw}×${this.ih}` }

  /** 画面上の点を、高さyの水平面へ投影する */
  pick(px: number, py: number, y: number): [number, number] | null {
    const cam = this.rig.cam
    const v = new THREE.Vector3((px / this.w) * 2 - 1, 1 - (py / this.h) * 2, 0.5).unproject(cam).sub(cam.position).normalize()
    if (v.y > -1e-3) return null
    const t = (y - cam.position.y) / v.y
    return [cam.position.x + v.x * t, cam.position.z + v.z * t]
  }
}

function lightMatrix(): THREE.Matrix4 {
  const d = new THREE.Vector3(0.40, -1.0, 0.62).normalize()
  const x = new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 0, -1)).normalize()
  const y = new THREE.Vector3().crossVectors(x, d)
  const c = new THREE.Vector3(2, 2.2, 2), s = 1 / 6.6
  return new THREE.Matrix4().set(
    x.x * s, x.y * s, x.z * s, -x.dot(c) * s,
    y.x * s, y.y * s, y.z * s, -y.dot(c) * s,
    d.x, d.y, d.z, -d.dot(c),
    0, 0, 0, 1,
  )
}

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
  const half = 2.062, r = 0.24, t = 0.047, y0 = -0.055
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
    pos.push(2 + x + nx * o, y, 2 + z + nz * o); nor.push(nx * no, ny, nz * no)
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
