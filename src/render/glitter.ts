import { GLITTER } from '../tuning'

const f = (n: number): string => n.toFixed(4), v3 = (a: readonly number[]): string => `vec3(${a.map(f).join(', ')})`

/**
 * じゃまの板のラメ。ゼリーの中に、向きのちがう薄い箔を散らす。
 * 箔は板の元の形に対して置くので、板と一緒にたわみ、表面を滑らない。
 */
export const GLITTER_GLSL = /* glsl */ `
uniform int uFlakes;                // 箔を探すマスの数の上限。0なら描かない
uniform int uFine;                  // 細かい箔も描くか
// 箔を置く格子を板の面から傾ける。そろえたままだと、粒が列に見える
const mat3 FLAKE_TURN = mat3(0.8138, 0.4410, -0.3785, -0.4698, 0.8826, 0.0180, 0.3420, 0.1632, 0.9254);
float flakeHash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
vec3 flakeRand(vec3 c) { return vec3(flakeHash(c + 1.7), flakeHash(c.yzx + 23.1), flakeHash(c.zxy + 57.9)); }

/** 光の道に沿ってマスを1つずつ渡り、最初に当たる箔を探す。g は [1マスの分割数, 密度, 半径]。当たれば t を縮める */
bool flakeHit(vec3 o, vec3 dir, vec3 g, float salt, inout float t, inout vec3 n, inout float id) {
  vec3 p = o * g.x, d = dir * g.x, c = floor(p), s = sign(d), inv = 1.0 / max(abs(d), vec3(1e-5)), side = (s * (c - p) + s * 0.5 + 0.5) * inv;
  for (int i = 0; i < uFlakes; i++) {
    vec3 k = c + salt;
    if (flakeHash(k) < g.y) {
      vec3 m = normalize(flakeRand(k + 11.0) - 0.5), q = c + 0.5 + (flakeRand(k) - 0.5) * 0.34;
      float dm = dot(d, m), t1 = dot(q - p, m) / (abs(dm) < 1e-4 ? 1e-4 : dm);
      // 横を向いた箔は線に見えるので、傾くほど小さくする
      float r = g.z * smoothstep(0.22, 0.68, abs(dm) / length(d));
      if (t1 > 0.0 && t1 < t && r > 0.02) {
        vec3 a = p + d * t1 - q, u = normalize(cross(m, abs(m.y) < 0.8 ? vec3(0, 1, 0) : vec3(1, 0, 0)));
        vec2 e = abs(vec2(dot(a, u), dot(a, cross(m, u))));
        if (max(e.y, e.x * 0.866 + e.y * 0.5) < r) { t = t1; n = m; id = flakeHash(k + 5.0); return true; }
      }
    }
    vec3 to = step(side.xyz, side.yzx) * step(side.xyz, side.zxy);
    if (dot(to, side) > t) return false;
    side += to * inv; c += to * s;
  }
  return false;
}

/** 箔の散った体の色。M は、いまの形から板の元の形へ戻す行列 */
vec3 glitter(vec3 body, vec3 P, vec3 T, float len, mat4 M, vec3 absorb, float sigS, float amount) {
  mat3 R = mat3(M);
  vec3 o = FLAKE_TURN * (M * vec4(P, 1.0)).xyz, d = FLAKE_TURN * (R * T), n = vec3(0.0);
  float t = min(len, ${f(GLITTER.reach)}), id = 0.0;
  // 細かい箔を省くときは、その分だけ大きい箔を増やす
  bool hit = flakeHit(o, d, ${v3(GLITTER.big)} * vec3(1.0, uFine == 1 ? 1.0 : 1.7, 1.0), 7.0, t, n, id);
  if (uFine == 1 && flakeHit(o, d, ${v3(GLITTER.fine)}, 131.0, t, n, id)) hit = true;
  if (!hit) return body;
  n = normalize(transpose(R) * (transpose(FLAKE_TURN) * n));
  if (dot(n, T) > 0.0) n = -n;
  vec3 at = P + T * t, r = reflect(T, n), L = lightAt(at, vec3(0.25));
  vec3 hue = mix(vec3(0.75), 0.5 + 0.5 * cos(6.2831853 * (id * 0.55 + abs(dot(n, T)) * 1.3 + vec3(0.0, 0.33, 0.67))), 0.85);
  // 光の向きに合った箔だけが強く光り、ほかは暗く沈む
  float glint = pow(max(0.0, dot(r, vec3(-0.349, 0.848, 0.399))), 7.0) * 2.4 + pow(fract(id * 17.3), 9.0) * 1.6;
  vec3 c = hue * (L * 0.16 + surroundings(r) * 0.34 + panels(at, r, 0.30) * 0.35 + glint * (0.35 + 0.65 * L)) * exp(-absorb * t * 0.62);
  return mix(body, c, exp(-sigS * t * 0.45) * amount);
}
`

/**
 * いまの粒子の位置から、板の元の形へ戻す行(3×4)を求める。たわみは平均の傾きと伸びで近似する。
 * 元の形の原点は板の角に取り、作り直された同じ形の板でも箔が飛ばないようにする。
 */
export function unbend(X: ArrayLike<number>, x: ArrayLike<number>, x0: ArrayLike<number> = x, alpha = 1, out = new Float64Array(12)): Float64Array<ArrayBuffer> {
  const n = X.length / 3, A = [0, 0, 0], a = [0, 0, 0], lo = [Infinity, Infinity, Infinity], F = new Float64Array(9), C = new Float64Array(9)
  const at = (i: number): number => x0[i]! + (x[i]! - x0[i]!) * alpha
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const o = i * 3 + k; A[k]! += X[o]! / n; a[k]! += at(o) / n; lo[k] = Math.min(lo[k]!, X[o]!) }
  for (let i = 0; i < n; i++) for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) {
    const Y = X[i * 3 + k]! - A[k]!
    F[r * 3 + k]! += (at(i * 3 + r) - a[r]!) * Y; C[r * 3 + k]! += (X[i * 3 + r]! - A[r]!) * Y
  }
  // 元の形 = C F⁻¹ (いまの形)
  const G = inverse(F)
  if (!G) return out
  for (let r = 0; r < 3; r++) {
    for (let k = 0; k < 3; k++) out[r * 4 + k] = C[r * 3]! * G[k]! + C[r * 3 + 1]! * G[3 + k]! + C[r * 3 + 2]! * G[6 + k]!
    out[r * 4 + 3] = A[r]! - lo[r]! - (out[r * 4]! * a[0]! + out[r * 4 + 1]! * a[1]! + out[r * 4 + 2]! * a[2]!)
  }
  return out
}

function inverse(m: Float64Array): Float64Array | null {
  const [a, b, c, d, e, f, g, h, i] = m as unknown as [number, number, number, number, number, number, number, number, number]
  const A = e * i - f * h, B = f * g - d * i, D = d * h - e * g, det = a * A + b * B + c * D
  if (!(Math.abs(det) > 1e-9)) return null
  return new Float64Array([A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, D, b * g - a * h, a * e - b * d].map(v => v / det))
}
