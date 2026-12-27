import { CELLS, colOf, rowOf, WIDE, type V3 } from '../game/types'
import { ISO, step5 } from '../physics/shape'
import { LOOK, RESIDUE } from '../tuning'

/** 液の共通部品。液膜(melt)と残液(residue)が同じ形の式を使い、受け渡しで輪郭と反射が変わらないようにする */

export const ease = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t
/** 乱数を使わない、番号ごとのばらつき 0..1 */
export const jitter = (a: number, b = 0): number => { const s = Math.sin(a * 127.1 + b * 311.7 + 1.3) * 43758.5453; return s - Math.floor(s) }

/** 粒の重なりがこの濃さを超えた所が液になる */
export const SHORE = 0.42
/** 粒の中心での曲がり。縁までの距離を濃さから見積もるときに使う */
const CURVE = 14
/** 縁の丸みの幅。厚みに応じて広がる */
const EDGE = [0.045, 0.6] as const
/** 中ほどが薄くなり始めて止まる濃さ、寄った粒で盛り上がる濃さ */
const DIP = [0.15, 0.85] as const, SWELL = [1.3, 2.7] as const

const f = (v: number): string => v.toFixed(5)
/** 箱の一辺。いくつかの部品が同じシェーダーに入るので、宣言は一度だけにする */
export const WIDE_GLSL = /* glsl */ `
#ifndef WIDE_DECLARED
#define WIDE_DECLARED
uniform float uWide;
#endif
`
/**
 * 縁の線と丸みを、濃さの地図 uField から画素ごとに求める。三角形は厚みいっぱいの覆いで、
 * 縁の近くでは視線に沿って本当の断面を探すので、頂点の粗さが形にも反射にも出ない。
 * lay は [厚み。底だけが負, 支えからの高さ, 地図を引く位置xz]。液に当たらなければ false
 */
export const RIM_GLSL = WIDE_GLSL + /* glsl */ `
uniform mediump sampler2DArray uField; uniform float uLevel, uRim, uDry, uBody, uFlow; uniform int uSeek;
const float SHORE = ${f(SHORE)};
vec3 shore(vec2 p) {
  float N = float(textureSize(uField, 0).x);
  vec2 q = clamp(p / uWide, 0.0, 1.0) * (N - 1.0), i = floor(q), f = q - i, g = 1.0 - f;
  vec2 w0 = g * g * g / 6.0, w1 = (4.0 - 3.0 * f * f * (2.0 - f)) / 6.0, w3 = f * f * f / 6.0, a = w0 + w1, b = 1.0 - a;
  vec2 u = (i - 0.5 + w1 / a) / N, v = (i + 1.5 + w3 / b) / N;
  return (textureLod(uField, vec3(u, uLevel), 0.0).rgb * a.x + textureLod(uField, vec3(v.x, u.y, uLevel), 0.0).rgb * b.x) * a.y
       + (textureLod(uField, vec3(u.x, v.y, uLevel), 0.0).rgb * a.x + textureLod(uField, vec3(v, uLevel), 0.0).rgb * b.x) * b.y;
}
/** 縁の断面の高さ 0..1。外側では負 */
float edge(vec3 s, float T, out float e, out float u) {
  e = s.x - SHORE + uDry;
  if (e <= 0.0) { u = 0.0; return -0.02; }
  u = e / sqrt(dot(s.yz, s.yz) + ${f(4 * CURVE)} * e) / ((${f(EDGE[0])} + ${f(EDGE[1])} * T) * max(uRim, 1e-3));
  return u < 1.0 ? sqrt(u * (2.0 - u)) : 1.0;
}
/** depthOf の傾き。中ほどの薄さと寄せの盛り上がりを、頂点を通さずに反射へ出す */
vec2 swell(vec3 s, vec2 p) {
  vec2 q = clamp((s.xx - vec2(${f(SHORE + DIP[0])}, ${f(SWELL[0])})) / vec2(${f(DIP[1] - DIP[0])}, ${f(SWELL[1] - SWELL[0])}), 0.0, 1.0);
  // 液面はいつも、ごく低くゆっくりうねる。映り込みが止まった面に見えない
  vec2 a = vec2(2.3, 1.5), b = vec2(-1.7, 2.7), c = vec2(3.9, -2.2);
  vec2 roll = a * cos(dot(a, p) + 1.1 * uFlow) * 0.45 + b * cos(dot(b, p) - 0.8 * uFlow + 1.7) * 0.35 + c * cos(dot(c, p) + 1.5 * uFlow + 4.0) * 0.18;
  return uBody * (s.yz * dot(6.0 * q * (1.0 - q), vec2(${f((-RESIDUE.rim * RESIDUE.dip) / (DIP[1] - DIP[0]))}, ${f(RESIDUE.swell / (SWELL[1] - SWELL[0]))})) + ${f(RESIDUE.roll)} * roll);
}
bool rim(inout vec3 n, inout float t, vec3 ray, vec4 lay) {
  float T = lay.x, e, u;
  vec3 s = shore(lay.zw);
  float h = edge(s, abs(T), e, u);
  if (T < 0.0) return e > 0.0;
  if (!gl_FrontFacing) return e > 0.0 && lay.y <= T * h + 0.003;
  float F = lay.y - T * h;
  if (F <= 5e-4) {
    if (n.y > 0.3) { vec2 v = swell(s, lay.zw); n = normalize(vec3(n.x / n.y - v.x, 1.0, n.z / n.y - v.y)); }
    return e > 0.0;
  }
  vec2 tilt = n.y > 0.3 ? -n.xz / n.y : vec2(0.0);
  float k = max(0.2, dot(tilt, ray.xz) - ray.y), far = lay.y / k, a = 0.0, Fa = F, b = -1.0, Fb = 0.0;
  for (int i = 1; i <= uSeek; i++) {
    float d = far * float(i) / float(uSeek);
    s = shore(lay.zw + ray.xz * d); F = lay.y - k * d - T * edge(s, T, e, u);
    if (F < 0.0) { b = d; Fb = F; break; }
    a = d; Fa = F;
  }
  if (b < 0.0) return false;
  for (int i = 0; i < 3; i++) {
    float d = mix(a, b, clamp(Fa / (Fa - Fb), 0.08, 0.92));
    s = shore(lay.zw + ray.xz * d); h = edge(s, T, e, u); F = lay.y - k * d - T * h;
    if (F < 0.0) { b = d; Fb = F; } else { a = d; Fa = F; }
  }
  s = shore(lay.zw + ray.xz * b); h = edge(s, T, e, u);
  if (e <= 0.0) return false;
  t += b;
  float D = dot(s.yz, s.yz) + ${f(4 * CURVE)} * e, w = (${f(EDGE[0])} + ${f(EDGE[1])} * T) * max(uRim, 1e-3);
  vec2 v = u < 1.0 ? s.yz * T * (1.0 - u) / max(h, 0.05) / w * (dot(s.yz, s.yz) + ${f(2 * CURVE)} * e) / (D * sqrt(D)) : vec2(0.0);
  v += swell(s, lay.zw + ray.xz * b);
  n = normalize(vec3(-tilt.x - v.x, 1.0, -tilt.y - v.y));
  return true;
}
`
/** 広い所は薄く、縁に近い所と粒の寄った所は厚い */
export const depthOf = (phi: number): number =>
  RESIDUE.rim * (1 - RESIDUE.dip * ease(DIP[0], DIP[1], phi - SHORE)) + RESIDUE.swell * ease(SWELL[0], SWELL[1], phi)

/** 丸めの段差の逆。支えの肩の高さを毎回探さず、表から引く */
export const shoulder = (() => {
  const T = new Float64Array(513)
  for (let i = 0; i <= 512; i++) {
    let a = -LOOK.roundWidth, b = LOOK.roundWidth
    for (let k = 0; k < 24; k++) { const m = (a + b) / 2; if (step5(m) < i / 512) a = m; else b = m }
    T[i] = (a + b) / 2
  }
  return (v: number): number => { const x = Math.min(511.999, Math.max(0, v * 512)), i = Math.floor(x); return mix(T[i]!, T[i + 1]!, x - i) }
})()

/** 塊の面から浮かせる高さ。縁が面に欠けて見えるのを防ぐ */
export const FLOAT = 0.012

/** 点から四角いマスまでの距離 */
const apart = (x: number, z: number, c: number, W: number): number => { const cx = c % W, cz = (c / W) | 0; return Math.hypot(Math.max(cx - x, x - cx - 1, 0), Math.max(cz - z, z - cz - 1, 0)) }

/** 液が載る面の、マスの境目からの高さ。塊の丸い肩と、塊どうしの溝を含む。揺れは含まない */
export class Bed {
  readonly n: number
  readonly base: Float32Array
  /** 溝と肩をならした面までの高さ。液はこの分だけ厚く溜まり、上面が下の凹凸を写さない */
  readonly fill: Float32Array

  /** beds は同じ高さで支える塊ごとのマス。床なら null */
  constructor(readonly res: number, beds: readonly (readonly V3[])[] | null) {
    const W = WIDE, n = (this.n = res * W + 1)
    this.base = new Float32Array(n * n); this.fill = new Float32Array(n * n)
    if (!beds) return
    const S = new Float64Array(n * W), hole: number[] = [], has = new Set(beds.flatMap(b => b.map(c => c[2] * WIDE + c[0])))
    for (let c = 0; c < CELLS; c++) if (!has.has(c)) hole.push(c)
    for (let i = 0; i < n; i++) for (let c = 0; c < W; c++) S[i * W + c] = step5(i / res - c) - step5(i / res - c - 1)
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      let a = 0, d = 9
      for (const bed of beds) { let s = 0; for (const c of bed) s += S[ix * W + c[0]]! * S[iz * W + c[2]]!; a = Math.max(a, s) }
      for (const c of hole) d = Math.min(d, apart(ix / res, iz / res, c, W))
      // 塊の間の溝は液が満たし、空いた側の肩では縁に沿って垂れる
      const low = mix(-RESIDUE.lip, -RESIDUE.groove, ease(0, 0.16, d))
      this.base[iz * n + ix] = Math.max(low, a > ISO + 1e-3 ? shoulder(1 - ISO / a) : -9)
    }
    const flat = this.base.map(v => Math.max(-RESIDUE.groove, v)), t = new Float32Array(n * n)
    for (let k = 0; k < Math.round(res * res / 16); k++) {
      t.set(flat)
      for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
        let s = 0
        for (let q = -1; q <= 1; q++) for (let p = -1; p <= 1; p++) s += t[Math.min(n - 1, Math.max(0, iz + q)) * n + Math.min(n - 1, Math.max(0, ix + p))]!
        flat[iz * n + ix] = s / 9
      }
    }
    for (let o = 0; o < n * n; o++) this.fill[o] = Math.min(RESIDUE.groove, Math.max(-0.4 * RESIDUE.rim, 0.92 * (flat[o]! - this.base[o]!)))
  }

}

/** 面を張る範囲を、縁の線より少し外まで取る幅。正確な縁は画素ごとに切る */
export const SKIRT = 0.07

/**
 * 高さごとの、液の濃さの地図。粒を足し合わせ、ならしてから読む。
 * 液膜と残液がこの同じ地図を使うので、受け渡しで輪郭が動かない。
 */
export class Field {
  readonly n: number
  readonly X: Float64Array
  /** 足し合わせたままの濃さ。シェーダーへはこれと、その差分を渡す */
  readonly raw: Float32Array
  /** ならした濃さと、その傾き。シェーダーが読む値と同じになる */
  readonly phi: Float32Array; readonly gx: Float32Array; readonly gz: Float32Array
  /** 液が広がってよい所 0..1 */
  readonly mask: Float32Array
  private t0: Float32Array; private t1: Float32Array

  constructor(readonly res: number) {
    const n = (this.n = res * WIDE + 1), f = () => new Float32Array(n * n)
    this.X = Float64Array.from({ length: n }, (_, i) => i / res)
    this.raw = f(); this.phi = f(); this.gx = f(); this.gz = f(); this.mask = f().fill(1); this.t0 = f(); this.t1 = f()
  }

  /** free はマスごとの空き具合。塞がったマスへはふちだけが入り、箱の壁の手前で止まる */
  bound(free: ArrayLike<number>): void {
    const { n, X, mask: m } = this, reach = RESIDUE.creep
    m.fill(0)
    for (let c = 0; c < CELLS; c++) {
      const w = free[c]!, cx = colOf(c), cz = rowOf(c)
      if (w <= 0) continue
      for (let iz = 0; iz < n; iz++) {
        const z = X[iz]!, dz = Math.max(cz - z, z - cz - 1, 0)
        if (dz >= reach) continue
        for (let ix = 0; ix < n; ix++) {
          const x = X[ix]!, dx = Math.max(cx - x, x - cx - 1, 0), d = Math.hypot(dx, dz)
          if (d < reach) m[iz * n + ix] = Math.max(m[iz * n + ix]!, w * ease(reach, 0, d))
        }
      }
    }
    // 壁ぎわ
    for (let i = 0; i < n; i++) { const w = ease(-0.02, 0.1, Math.min(X[i]!, WIDE - X[i]!)); if (w < 1) for (let k = 0; k < n; k++) { m[i * n + k]! *= w; m[k * n + i]! *= w } }
  }

  clear(): void { this.raw.fill(0) }
  /** 粒を一つ足す。link があれば、つながっていないマスどうしでは混ざらない */
  splat(x: number, z: number, r: number, a: number, link?: ArrayLike<number>, from = 0): void {
    const { n, res, raw } = this, i2 = 1 / (r * r), W = WIDE, last = W - 1
    a *= RESIDUE.gain
    const x0 = Math.max(0, Math.ceil((x - r) * res)), x1 = Math.min(n - 1, Math.floor((x + r) * res)), z1 = Math.min(n - 1, Math.floor((z + r) * res))
    for (let iz = Math.max(0, Math.ceil((z - r) * res)); iz <= z1; iz++) {
      const dz = iz / res - z, cz = from + Math.min(last, (iz / res) | 0) * W
      for (let ix = x0; ix <= x1; ix++) {
        const dx = ix / res - x, t = 1 - (dx * dx + dz * dz) * i2
        if (t > 0) raw[iz * n + ix]! += (link ? a * link[cz + Math.min(last, (ix / res) | 0)]! : a) * t * t * t
      }
    }
  }
  /** 塞がれた所を除いてならし、傾きを求める。near は塞がりの効き 0..1 */
  settle(near = 1): void {
    const { n, res, raw, phi, gx, gz, mask, t0, t1 } = this, all = n * n, h = res / 2
    for (let o = 0; o < all; o++) raw[o]! *= 1 - near + near * mask[o]!
    for (let iz = 0; iz < n; iz++) for (let ix = 0, o = iz * n; ix < n; ix++, o++) {
      const a = raw[ix ? o - 1 : o]!, b = raw[ix < n - 1 ? o + 1 : o]!
      t0[o] = (a + 4 * raw[o]! + b) / 6; t1[o] = (b - a) * h
    }
    for (let iz = 0; iz < n; iz++) for (let ix = 0, o = iz * n; ix < n; ix++, o++) {
      const u = iz ? o - n : o, v = iz < n - 1 ? o + n : o
      phi[o] = (t0[u]! + 4 * t0[o]! + t0[v]!) / 6; gx[o] = (t1[u]! + 4 * t1[o]! + t1[v]!) / 6; gz[o] = (t0[v]! - t0[u]!) * h
    }
  }
  read(a: Float32Array, x: number, z: number): number {
    const { n, res } = this, u = Math.min(n - 1.001, Math.max(0, x * res)), v = Math.min(n - 1.001, Math.max(0, z * res)), i = Math.floor(u), j = Math.floor(v), o = j * n + i
    return mix(mix(a[o]!, a[o + 1]!, u - i), mix(a[o + n]!, a[o + n + 1]!, u - i), v - j)
  }
}

/** 一段のマスあたりに置ける粒と、隣り合う粒の組の数 */
const GRAINS = 87.5, PAIRS = 2048
const H = 0.44, CELL = 0.5, LEVELS = 7

/** 粒が動く場。すべてマスの番号(z*4+x)で引く */
export type Ground = {
  /** 支えがあるか、塊がどれだけ塞いでいるか */
  firm: Uint8Array; solid: Float32Array
  /** 塞がれたときに逃げる先のマス。なければ -1 */
  exit: Int8Array
  /** 二つのマスの液がつながっているか [マス×マス] */
  link: Float32Array
}
export type Mood = {
  /** 寄り集まる強さ、詰まったときに押し返す強さ、近づきすぎない強さ、粘り、抵抗 */
  pull: number; push: number; near: number; visc: number; drag: number
}

/**
 * 液を粗い粒で動かす。粒は描かず、重なりの濃さから一枚の面を作る。
 * 重い粘りの中で寄り合うので、近い液だまりは合わさり、細い所はくびれて切れる。
 */
export class Swarm {
  n = 0
  readonly most = GRAINS * CELLS | 0
  private readonly side = Math.ceil(WIDE / CELL)
  readonly x = new Float32Array(this.most); readonly z = new Float32Array(this.most)
  /** 前の刻みの位置と濃さ。描画はこの間を結ぶ */
  readonly px = new Float32Array(this.most); readonly pz = new Float32Array(this.most); readonly pa = new Float32Array(this.most)
  readonly vx = new Float32Array(this.most); readonly vz = new Float32Array(this.most)
  /** 濃さ、向かう濃さ、半径 */
  readonly amp = new Float32Array(this.most); readonly aim = new Float32Array(this.most); readonly size = new Float32Array(this.most)
  /** 消え終える刻み */
  readonly die = new Float32Array(this.most)
  readonly lv = new Uint8Array(this.most); readonly col = new Uint8Array(this.most); readonly wave = new Uint16Array(this.most)
  /** まわりの詰まり具合と、落ち着く詰まり具合 */
  readonly rho = new Float32Array(this.most); readonly rest = new Float32Array(this.most)
  /** 水っぽさ。0なら Mood の粘りと抵抗のまま、1なら RESIDUE.thin の値になる */
  readonly thin = new Float32Array(this.most)
  private near = new Float32Array(this.most)
  /** いまいるマス。一刻みの間は変わらない */
  private cell = new Uint8Array(this.most)
  private head = new Int16Array(this.side * this.side * LEVELS); private next = new Int16Array(this.most)
  private pair = new Int16Array(PAIRS * CELLS * 2); private dir = new Float32Array(PAIRS * CELLS * 3)

  add(x: number, z: number, lv: number, col: number, size: number, amp: number, die: number, wave = 0): number {
    if (this.n >= this.most) return -1
    const i = this.n++
    this.x[i] = this.px[i] = x; this.z[i] = this.pz[i] = z; this.vx[i] = this.vz[i] = 0
    this.amp[i] = this.pa[i] = amp; this.aim[i] = 1; this.size[i] = size; this.die[i] = die
    this.lv[i] = lv; this.col[i] = col; this.wave[i] = wave; this.rho[i] = 0; this.rest[i] = RESIDUE.dense0; this.thin[i] = 0
    return i
  }
  drop(i: number): void {
    const l = --this.n
    if (i !== l) for (const a of [this.x, this.z, this.px, this.pz, this.pa, this.vx, this.vz, this.amp, this.aim, this.size, this.die, this.lv, this.col, this.wave, this.rho, this.rest, this.thin]) a[i] = a[l]!
  }

  /** dt 秒だけ進める。at(level) がその高さの場を返す */
  step(dt: number, at: (lv: number) => Ground | null, mood: Mood): void {
    const { n, x, z, vx, vz, amp, lv, rho, rest, thin, near, head, next, pair, dir, cell, side: SIDE } = this, all = CELLS, full = PAIRS * all - 1, less = (RESIDUE.thin.visc - mood.visc) / 2, light = RESIDUE.thin.drag - mood.drag
    head.fill(-1)
    for (let i = 0; i < n; i++) {
      const b = (lv[i]! * SIDE + Math.min(SIDE - 1, Math.max(0, (z[i]! / CELL) | 0))) * SIDE + Math.min(SIDE - 1, Math.max(0, (x[i]! / CELL) | 0))
      next[i] = head[b]!; head[b] = i; rho[i] = near[i] = 0; cell[i] = cellOf(x[i]!, z[i]!)
    }
    let m = 0
    for (let i = 0; i < n; i++) {
      const cx = Math.min(SIDE - 1, Math.max(0, (x[i]! / CELL) | 0)), cz = Math.min(SIDE - 1, Math.max(0, (z[i]! / CELL) | 0)), g = at(lv[i]!)
      for (let bz = Math.max(0, cz - 1); bz <= Math.min(SIDE - 1, cz + 1); bz++) for (let bx = Math.max(0, cx - 1); bx <= Math.min(SIDE - 1, cx + 1); bx++)
        for (let j = head[(lv[i]! * SIDE + bz) * SIDE + bx]!; j >= 0; j = next[j]!) {
          if (j >= i || m >= full) continue
          let dx = x[j]! - x[i]!, dz = z[j]! - z[i]!
          const d2 = dx * dx + dz * dz
          if (d2 >= H * H) continue
          if (g && g.link[cell[i]! * all + cell[j]!]! < 0.5) continue
          let d = Math.sqrt(d2)
          if (d < 1e-4) { dx = jitter(i, j) - 0.5; dz = jitter(j, i) - 0.5; d = Math.hypot(dx, dz) || 1 }
          const w = 1 - Math.sqrt(d2) / H
          pair[m * 2] = i; pair[m * 2 + 1] = j; dir[m * 3] = dx / d; dir[m * 3 + 1] = dz / d; dir[m * 3 + 2] = w; m++
          rho[i]! += amp[j]! * w * w; rho[j]! += amp[i]! * w * w
          near[i]! += amp[j]! * w * w * w; near[j]! += amp[i]! * w * w * w
        }
    }
    const P = (i: number): number => { const r = rho[i]! - rest[i]!; return r > 0 ? mood.push * r : mood.pull * r }
    for (let k = 0; k < m; k++) {
      const i = pair[k * 2]!, j = pair[k * 2 + 1]!, w = dir[k * 3 + 2]!
      const p = ((P(i) + P(j)) * w + mood.near * (near[i]! + near[j]!) * w * w) * dt, ux = dir[k * 3]! * p, uz = dir[k * 3 + 1]! * p
      const c = Math.min(0.45, (mood.visc + less * (thin[i]! + thin[j]!)) * w * dt), ax = (vx[j]! - vx[i]!) * c, az = (vz[j]! - vz[i]!) * c
      vx[i]! += (ax - ux) * amp[j]!; vz[i]! += (az - uz) * amp[j]!
      vx[j]! -= (ax - ux) * amp[i]!; vz[j]! -= (az - uz) * amp[i]!
    }
    const R = RESIDUE.wall, far = WIDE - R
    for (let i = 0; i < n; i++) {
      const g = at(lv[i]!)
      let kx = 0, kz = 0
      if (g) {
        const c = cell[i]!, s = g.solid[c]!, e = g.exit[c]!
        if (s > 0.02 && e >= 0) {
          // 塊が載ってくるところから、いちばん近い空きへ押し出される
          const ex = colOf(e) - colOf(c), ez = rowOf(e) - rowOf(c)
          kx = ex * RESIDUE.squeeze * s; kz = ez * RESIDUE.squeeze * s
        }
      }
      const keep = Math.exp(-(mood.drag + light * thin[i]!) * dt)
      vx[i]! *= keep; vz[i]! *= keep
      const top = 5, l = Math.hypot(vx[i]!, vz[i]!), q = l > top ? top / l : 1
      vx[i]! *= q; vz[i]! *= q
      x[i]! += (vx[i]! + kx) * dt; z[i]! += (vz[i]! + kz) * dt
      if (x[i]! < R) { x[i] = R; vx[i] = Math.max(0, vx[i]!) } else if (x[i]! > far) { x[i] = far; vx[i] = Math.min(0, vx[i]!) }
      if (z[i]! < R) { z[i] = R; vz[i] = Math.max(0, vz[i]!) } else if (z[i]! > far) { z[i] = far; vz[i] = Math.min(0, vz[i]!) }
    }
  }
}
export const cellOf = (x: number, z: number): number => { const W = WIDE; return Math.min(W - 1, Math.max(0, z | 0)) * W + Math.min(W - 1, Math.max(0, x | 0)) }
