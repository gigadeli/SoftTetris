import { GLITTER, LOOK } from '../tuning'
import { SINK } from './dents'
import { GLITTER_GLSL } from './glitter'
import { RIM_GLSL, WIDE_GLSL } from './liquid'

/** 全パスで共通のスタジオ、台座、光の計算。色は線形空間。 */
export const COMMON = /* glsl */ `
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp sampler3D;
${WIDE_GLSL}
uniform vec3 uCam;
uniform mat4 uViewProj;
uniform vec3 uRayX, uRayY, uRayZ;   // 画面 → 光線
uniform vec2 uRes;
uniform vec2 uDepthRange;           // 視距離の [始点, 幅]
uniform float uPxPerUnit;
uniform mat4 uLightMat;
uniform sampler2D uLightMap;
uniform sampler3D uVol;
uniform float uGuide;
uniform float uWall;   // 箱の壁の濃さ 0..1
uniform vec2 uStudio;               // 照明の向き(cos, sin)。視点の基準方位に合わせて回す

#define PI 3.14159265
/** lo より小さければ1、hi より大きければ0。smoothstep は両端を逆順にすると結果が未定義なので、下り坂は必ずこれで書く */
float fall(float lo, float hi, float x) { return 1.0 - smoothstep(lo, hi, x); }
vec2 fall(vec2 lo, vec2 hi, vec2 x) { return 1.0 - smoothstep(lo, hi, x); }
const vec3 KEY_DIR = normalize(vec3(-0.40, 1.0, -0.62));   // 奥の左上から手前へ抜ける光
const float FLOOR_Y = -0.10;

vec3 rayDir(vec2 uv) { return normalize(uRayZ + uRayX * (uv.x * 2.0 - 1.0) + uRayY * (uv.y * 2.0 - 1.0)); }
vec2 project(vec3 p) { vec4 c = uViewProj * vec4(p, 1.0); return c.xy / c.w * 0.5 + 0.5; }

vec2 octEncode(vec3 n) {
  n /= abs(n.x) + abs(n.y) + abs(n.z);
  vec2 e = n.z >= 0.0 ? n.xy : (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
  return e * 0.5 + 0.5;
}
vec3 octDecode(vec2 e) {
  e = e * 2.0 - 1.0;
  vec3 n = vec3(e, 1.0 - abs(e.x) - abs(e.y));
  float t = max(-n.z, 0.0);
  n.x += n.x >= 0.0 ? -t : t;
  n.y += n.y >= 0.0 ? -t : t;
  return normalize(n);
}
/** 番号の上の桁に、融け合った面の見えなさを載せる */
float idOf(uvec4 g) { return float(g.w & 255u); }
float seamOf(uvec4 g) { return float(g.w >> 8u) / 255.0; }
struct Hit { vec3 n; float t; float id; };
Hit unpackHit(uvec4 g) {
  return Hit(octDecode(vec2(g.xy) / 65535.0), uDepthRange.x + float(g.z) / 65535.0 * uDepthRange.y, idOf(g));
}
uvec4 packHit(vec3 n, float t, float id, float seam) {
  return uvec4(uvec2(octEncode(n) * 65535.0 + 0.5), uint(clamp((t - uDepthRange.x) / uDepthRange.y, 0.0, 1.0) * 65535.0 + 0.5), uint(id + 0.5) | (uint(clamp(seam, 0.0, 1.0) * 255.0 + 0.5) << 8u));
}

float hash12(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise2(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
float sdRound2(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r; }
vec3 rainbow(float t) { return clamp(0.5 + 0.5 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67))), 0.0, 1.0); }

// ---- スタジオの面光源。箱から有限の距離に置き、表面の位置によって映り込みがずれる ----
float panel(vec3 P, vec3 R, vec3 c, vec3 u, vec3 v, vec2 half_, float soft, float corner) {
  vec3 n = cross(u, v);
  float dn = dot(R, n), t = dot(c - P, n) / dn;
  if (t <= 0.0) return 0.0;
  vec3 h = P + R * t - c;
  float s = max(soft * t, 0.02);
  float d = sdRound2(vec2(dot(h, u), dot(h, v)), half_, corner);
  return fall(-s, s, d) * smoothstep(0.0, 0.08, abs(dn));
}
void aim(vec3 dir, float dist, out vec3 c, out vec3 u, out vec3 v) {
  dir = normalize(dir);
  c = vec3(uWide * 0.5, 1.5, uWide * 0.5) + dir * dist;
  u = normalize(cross(vec3(0, 1, 0), dir));
  v = cross(dir, u);
}
vec3 panels(vec3 P, vec3 R, float rough) {
  vec3 c, u, v, sum = vec3(0.0);
  mat2 turn = mat2(uStudio.x, uStudio.y, -uStudio.y, uStudio.x);
  P.xz = turn * (P.xz - uWide * 0.5) + uWide * 0.5; R.xz = turn * R.xz;
  float s = rough * 0.55;
  // 主光。通常視点の上面に映る、左奥の大きな白い面
  aim(vec3(-0.52, 0.62, -0.68), 13.0, c, u, v);
  float a = panel(P, R, c, u, v, vec2(1.9, 2.0), s + 0.012, 0.6);
  sum += vec3(1.0, 0.985, 0.97) * a * (0.86 + 0.14 * smoothstep(-2.0, 2.0, dot(P + R * 13.0 - c, v))) * 50.0;
  // 右奥の細長い面
  aim(vec3(0.62, 0.42, -0.70), 13.0, c, u, v);
  sum += vec3(0.96, 0.97, 1.0) * panel(P, R, c, u, v, vec2(0.7, 4.2), s, 0.4) * 24.0;
  // 箱を回した先でも上面に光が乗る、向きごとに形の違う面
  aim(vec3(-0.72, 0.60, 0.42), 13.0, c, u, v);
  sum += vec3(1.0, 0.97, 0.95) * panel(P, R, c, u, v, vec2(1.5, 3.0), s + 0.05, 0.9) * 19.0;
  aim(vec3(0.40, 0.62, 0.72), 13.0, c, u, v);
  sum += vec3(1.0) * panel(P, R, c, u, v, vec2(3.4, 1.5), s + 0.05, 0.9) * 19.0;
  aim(vec3(0.76, 0.60, -0.36), 13.0, c, u, v);
  sum += vec3(0.98, 0.98, 1.0) * panel(P, R, c, u, v, vec2(2.0, 2.4), s + 0.05, 0.9) * 17.0;
  // 真上から見たときの、少し外れた細い面
  aim(vec3(-0.16, 1.0, -0.10), 13.0, c, u, v);
  sum += vec3(1.0) * panel(P, R, c, u, v, vec2(1.5, 0.75), s + 0.05, 0.6) * 13.0;
  return sum;
}

vec3 backdrop(vec3 rd) {
  float h = clamp(rd.y * 0.9 + 0.62, 0.0, 1.0);
  vec3 low = vec3(0.68, 0.56, 0.84), high = vec3(0.80, 0.72, 0.92);
  float side = 0.5 + 0.5 * dot(normalize(rd.xz + 1e-4), normalize(vec2(-0.6, -0.7)));
  return mix(low, high, h) * (0.93 + 0.12 * side);
}
/** 反射に映る周囲。下は台座の明るい照り返し */
vec3 surroundings(vec3 R) {
  vec3 up = mix(vec3(0.72, 0.64, 0.86), vec3(1.05, 1.0, 1.1), smoothstep(-0.1, 0.9, R.y));
  vec3 down = vec3(0.86, 0.80, 0.92);
  return mix(down, up, smoothstep(-0.25, 0.2, R.y));
}

vec4 volume(vec3 p) { return textureLod(uVol, (p + vec3(1.0, 1.0, 1.0)) / vec3(uWide + 2.0, 11.0, uWide + 2.0), 0.0); }

/** 光の地図: ゼリーを通った光の色。ぼかしの差分で縁の暗さと中央の集光を足す */
vec3 throughLight(vec3 p, float blur) {
  vec4 q = uLightMat * vec4(p, 1.0);
  vec2 uv = q.xy * 0.5 + 0.5;
  vec4 a = vec4(0.0), b = textureLod(uLightMap, uv, blur + 2.2);
  vec2 px = exp2(blur) / vec2(textureSize(uLightMap, 0));
  a += textureLod(uLightMap, uv, blur) * 0.4;
  a += textureLod(uLightMap, uv + px * vec2(1, 1), blur) * 0.15;
  a += textureLod(uLightMap, uv + px * vec2(-1, 1), blur) * 0.15;
  a += textureLod(uLightMap, uv + px * vec2(1, -1), blur) * 0.15;
  a += textureLod(uLightMap, uv + px * vec2(-1, -1), blur) * 0.15;
  a = max(a, 0.0); b = max(b, 0.0);
  float focus = clamp((a.w - b.w) * 0.95, -0.35, 1.1);
  return exp(-a.rgb * 0.70) * (1.0 - 0.36 * smoothstep(0.0, 1.2, a.w)) * (1.0 + focus);
}

/** 台座の上面。接触影、透過光の色だまり、ケースの縁が作る虹色 */
vec3 pedestalTop(vec3 p, float detail) {
  float grain = detail * (noise2(p.xz * 95.0) - 0.5) * 0.045 + detail * (noise2(p.xz * 31.0) - 0.5) * 0.02;
  vec3 base = vec3(0.90, 0.875, 0.945) * (1.0 + grain);
  vec3 key = throughLight(p, 1.6);
  float near = volume(vec3(p.x, 0.12, p.z)).w;
  vec4 up = volume(vec3(p.x, 0.75, p.z)) * 0.6 + volume(vec3(p.x, 1.7, p.z)) * 0.4;
  float ao = (1.0 - 0.52 * near - 0.30 * up.w) * (1.0 - 0.38 * smoothstep(0.15, 0.75, near));
  // 接地した縁のすぐ外に、重さを感じる細い影を落とす
  key *= 1.0 - 0.42 * smoothstep(0.10, 0.62, near);
  vec3 tint = exp(-(volume(vec3(p.x, 0.3, p.z)).rgb * 4.0) * 0.45);
  float d = sdRound2(p.xz - uWide * 0.5, vec2(uWide * 0.5 + 0.11), 0.24);
  float inside = fall(-0.02, 0.02, d);
  // 壁を通る光はわずかに弱まり、縁の外に細い影を落とす
  float wall = 1.0 - 0.10 * uWall * exp(-d * d * 60.0);
  vec3 c = base * (key * 0.56 * wall + tint * ao * 0.34);
  // アクリルの底面の縁で分かれた光。光の抜ける手前側に強く出る
  vec2 q = p.xz - uWide * 0.5;
  float front = smoothstep(-0.5, 2.2, dot(q, normalize(vec2(0.45, 0.62))));
  float along = abs(q.x) > abs(q.y) ? q.y : q.x;
  float patch_ = 0.35 + 0.65 * smoothstep(0.35, 0.75, noise2(vec2(along * 1.1 + 3.7, 1.3)));
  float e = d - 0.10;
  vec3 disp = rainbow(e * 3.6 + along * 0.24 + 0.05) * exp(-e * e * 26.0);
  c += (disp - 0.18 * exp(-e * e * 26.0)) * 0.26 * uWall * front * patch_ * key;
  if (inside > 0.0 && uGuide > 0.0) {
    vec2 g = abs(fract(p.xz + 0.5) - 0.5);
    vec2 w = vec2(0.012) + 0.6 / uPxPerUnit;
    vec2 l = fall(w * 0.4, w * 1.6, g) * step(0.05, p.xz) * step(p.xz, vec2(uWide - 0.05));
    // 奥行きの軸だけ色と点線で区別する
    float dash = smoothstep(0.35, 0.45, abs(fract(p.z * 4.0) - 0.5));
    c = mix(c, vec3(0.50, 0.36, 0.72), l.x * (0.20 + 0.22 * dash) * uGuide * inside);
    c = mix(c, vec3(0.62, 0.52, 0.78), l.y * 0.20 * uGuide * inside);
  }
  return c;
}

/** 屈折して抜けた光線が見る先 */
vec3 worldBehind(vec3 ro, vec3 rd) {
  float t = max((FLOOR_Y - ro.y) / min(rd.y, -0.02), 0.0);
  vec3 p = ro + rd * t;
  float far = max(smoothstep(1.6, 2.4, max(abs(p.x - uWide * 0.5), abs(p.z - uWide * 0.5)) - uWide * 0.5), step(-0.02, rd.y));
  return mix(pedestalTop(p, 0.0), backdrop(rd), far);
}
`

export const FULLSCREEN_VERT = /* glsl */ `
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`

export const BACKGROUND_FRAG = COMMON + /* glsl */ `
in vec2 vUv;
out vec4 outColor;
float slab(vec3 p) {
  vec3 q = p - vec3(uWide * 0.5, FLOOR_Y - 1.6, uWide * 0.5);
  vec2 d = vec2(sdRound2(q.xz, vec2(uWide * 0.5 + 1.75), 0.55), abs(q.y) - 1.6) + 0.16;
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0)) - 0.16;
}
void main() {
  vec3 rd = rayDir(vUv);
  vec3 col = backdrop(rd);
  // 奥の下側は台座の照り返しでほのかに明るい
  float t = max(0.0, uDepthRange.x);
  float hit = -1.0, best = 1e3;
  for (int i = 0; i < 48; i++) {
    float d = slab(uCam + rd * t);
    best = min(best, d);
    if (d < 0.0015) { hit = t; break; }
    t += d;
    if (t > 90.0) break;
  }
  if (hit > 0.0) {
    vec3 p = uCam + rd * hit;
    vec2 e = vec2(0.004, 0.0);
    vec3 n = normalize(vec3(slab(p + e.xyy) - slab(p - e.xyy), slab(p + e.yxy) - slab(p - e.yxy), slab(p + e.yyx) - slab(p - e.yyx)));
    vec3 top = pedestalTop(p, 1.0);
    vec3 side = vec3(0.80, 0.76, 0.90) * (0.62 + 0.30 * clamp(dot(n, normalize(vec3(0.75, 0.2, 0.45))), 0.0, 1.0)) * (0.80 + 0.20 * smoothstep(-2.6, 0.0, p.y));
    side *= 1.0 + (noise2(vec2(p.x + p.z, p.y) * 80.0) - 0.5) * 0.04;
    float k = smoothstep(0.25, 0.92, n.y);
    vec3 c = mix(side, top, k);
    // 丸めた縁に沿う光
    c += vec3(0.16) * smoothstep(0.35, 0.72, n.y) * fall(0.80, 0.99, n.y);
    vec3 r = reflect(rd, n);
    c += panels(p, r, 0.75) * 0.006;
    col = c;
  } else {
    col = mix(col, vec3(0.86, 0.80, 0.93), 0.35 * exp(-max(best, 0.0) * 1.6));
  }
  outColor = vec4(col, 1.0);
}
`

// ---- ゼリーの表裏 ----
export const JELLY_VERT = SINK + /* glsl */ `
in vec3 rest;
in float wet;                       // 溶けた液膜だけが持つ。負になった所は、もう退いて乾いている
in vec4 lay;                        // 液だけが持つ [厚み。上面だけが正, 高さ, 位置xz]。ふつうの塊では先頭が0
in vec3 raw; in vec3 seam;          // ふつうの塊だけが持つ。丸める前の位置と、その軸を向く合わせ目の見えなさ
uniform float uSink;
out vec3 vPos; out vec3 vNor; out vec3 vRest; out vec4 vLay; out vec3 vRaw; out vec3 vSeam;
void main() {
  vNor = normal; vRest = rest; vLay = lay; vRaw = raw; vSeam = seam;
  vPos = sink(position, vNor, uSink);
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}
`
export const GBUFFER_FRAG = COMMON + RIM_GLSL + /* glsl */ `
in vec3 vPos; in vec3 vNor; in vec3 vRest; in vec4 vLay; in vec3 vRaw; in vec3 vSeam;
uniform float uId;
uniform int uMode;                  // 0: 手前の1層目, 1: 続く層の表, 2: 裏
uniform usampler2D uPrevFront, uPrevBack;
layout(location = 0) out uvec4 outHit;
void main() {
  float t = distance(vPos, uCam);
  vec3 n = normalize(vNor);
  if (vLay.x != 0.0 && !rim(n, t, (vPos - uCam) / t, vLay)) discard;
  ivec2 px = ivec2(gl_FragCoord.xy);
  // 触れ合う面の上だけ、マスの境目の座標が整数にそろう。外側の面には及ぼさない
  vec3 flat_ = step(abs(vRaw - round(vRaw)), vec3(1e-3)) * vSeam;
  float seam_ = max(flat_.x, max(flat_.y, flat_.z));
  if (uMode == 1) {
    uvec4 f = texelFetch(uPrevFront, px, 0);
    if (f.w == 0u) discard;
    if (idOf(f) == uId) {
      uvec4 b = texelFetch(uPrevBack, px, 0);
      if (b.w == 0u || t <= unpackHit(b).t + 0.03) discard;
    } else if (t <= unpackHit(f).t + (max(vSeam.x, max(vSeam.y, vSeam.z)) > 0.0 ? -0.03 : 0.004)) discard;   // 融け合った面どうしはわずかに重なっている
  } else if (uMode == 2) {
    uvec4 f = texelFetch(uPrevFront, px, 0);
    if (idOf(f) != uId || t <= unpackHit(f).t) discard;
  }
  // 型から抜いたゼリーの、ごく浅いうねり。静止形状に貼りつき、変形と一緒に動く
  vec3 w = vRest * vec3(7.1, 6.3, 6.7);
  n = normalize(n + 0.011 * vec3(sin(w.y + 1.7 * sin(w.z)), sin(w.z + 1.3 * sin(w.x)), sin(w.x + 1.5 * sin(w.y))));
  outHit = packHit(n, t, uId, seam_);
}
`

/** 液の色の地図。高さごとに吸収、続いて散乱が並ぶ */
const DYE_GLSL = WIDE_GLSL + /* glsl */ `
uniform mediump sampler2DArray uPool;
vec3 dyeAt(vec2 p, float layer) { float g = float(textureSize(uPool, 0).x); return textureLod(uPool, vec3((clamp(p / uWide, 0.0, 1.0) * (g - 1.0) + 0.5) / g, layer), 0.0).rgb; }
vec3 dye(vec2 p, float lv) { return dyeAt(p, lv) * 4.0; }
vec3 milk(vec2 p, float lv) { return dyeAt(p, lv + 7.0); }
`

/** 光源から見た厚み。表を引き、裏を足すと通過距離になる */
export const LIGHTMAP_VERT = SINK + /* glsl */ `
in vec4 lay;
uniform mat4 uLightMat; uniform float uSink;
out float vD; out vec4 vLay;
void main() { vec3 n = normal; vLay = lay; vec4 p = uLightMat * vec4(sink(position, n, uSink), 1.0); vD = p.z; gl_Position = vec4(p.xy, 0.0, 1.0); }
`
export const LIGHTMAP_FRAG = /* glsl */ `
precision highp float; precision highp int;
` + RIM_GLSL + DYE_GLSL + /* glsl */ `
in float vD; in vec4 vLay;
uniform vec3 uAbsorb; uniform float uFade, uSpan, uDense, uStain;
out vec4 outColor;
void main() {
  float s = (gl_FrontFacing ? -1.0 : 1.0) * vD * uSpan * uFade;
  vec3 a = uAbsorb;
  if (vLay.x != 0.0) {
    // 縁を画素ごとに切ると表と裏が釣り合わないので、液になったら上面だけで厚みを数える
    float e, u, h = max(0.0, edge(shore(vLay.zw), abs(vLay.x), e, u));
    s = mix(s, vLay.x > 0.0 && vLay.y > 0.97 * vLay.x ? vLay.x * h * 1.2423 : 0.0, uBody);
    a = mix(a, dye(vLay.zw, uLevel), uStain);
  }
  outColor = vec4(a * uDense * s, s);
}
`

/** 1層ぶんのゼリーを、奥の画像の上に重ねる */
export const SHADE_FRAG = COMMON + DYE_GLSL + /* glsl */ `
in vec2 vUv;
uniform usampler2D uFront, uBack;
uniform sampler2D uBehind;
uniform usampler2D uFrontN, uBackN;  // 一つ奥の層。融け合った相手の中へ道を続けるために読む
uniform sampler2D uBehindN;         // その層を重ねる前の画
uniform int uNext, uTop;
uniform sampler2D uBlobs;           // [吸収 rgb, 表示濃度] [散乱 rgb, 反射の強さ] [潰れ, 色の濃縮, 隣と溶け合う度合い, 液の高さ+1と色の地図の割合]
                                    // [混色の地図のずれ xyz, 縦の倍率。0なら使わず、負なら首] [首の向き÷長さ, もう一方の塊。首でなければ先頭がラメの濃さ]
                                    // [ラメの板を元の形へ戻す 3×4 の行列]
uniform sampler3D uMixA, uMixS;     // 混ざった色 [吸収/4, 有無] [散乱, つなぎ目からの近さ]
uniform int uMarch, uLightSteps, uTouch;
out vec4 outColor;

const float IOR = ${LOOK.ior.toFixed(3)};
const float SCATTER = ${LOOK.scatter.toFixed(3)};

/** 融け合った色。その場所の地図があれば own をそこへ寄せ、つなぎ目からの近さを返す */
float tint(vec3 p, vec4 m, inout vec3 absorb, inout vec3 milk_) {
  vec3 q = (p * vec3(1.0, m.w, 1.0) - m.xyz) / vec3(uWide, 6.0, uWide);
  vec4 a = textureLod(uMixA, q, 0.0), s = textureLod(uMixS, q, 0.0);
  float k = smoothstep(0.02, 0.3, a.w);
  if (k > 0.0) { absorb = mix(absorb, a.rgb * 4.0 / a.w, k); milk_ = mix(milk_, s.rgb / a.w, k); }
  return s.w;
}

/** 体内の1点に届く光。周囲のゼリーも含めて通ってきた厚みで色づく */
vec3 lightAt(vec3 p, vec3 absorb) {
  vec3 od = vec3(0.0), ou = vec3(0.0);
  float st = 1.9 / float(uLightSteps);
  float g = 0.0, gu = 0.0;
  for (int i = 0; i < uLightSteps; i++) {
    float s = (float(i) + 0.55) * st;
    vec4 a = volume(p + KEY_DIR * s);
    od += a.rgb * 4.0 * st; g += a.w * st;
    vec4 c = volume(p + vec3(0.12, 1.0, 0.18) * s);
    ou += c.rgb * 4.0 * st; gu += c.w * st;
  }
  // 多重散乱で光は奥まで回るため、減衰は単純な指数より緩やかにする
  vec3 key = (exp(-od * 0.72) * 0.86 + exp(-od * 0.16) * 0.14) * mix(1.0, 0.28, smoothstep(0.2, 1.7, g));
  vec3 sky = exp(-ou * 0.42) * mix(1.0, 0.42, smoothstep(0.2, 1.8, gu));
  // 白い台座からの照り返し。底に近いほど内側が灯る
  vec4 b1 = volume(p + vec3(0.30, -0.55, 0.45));
  float low = exp(-max(p.y, 0.0) * 1.25);
  vec3 bounce = exp(-b1.rgb * 4.0 * 0.22) * low * (1.0 - 0.35 * b1.w);
  return key * vec3(1.0, 0.985, 0.95) * 0.98 + sky * vec3(0.84, 0.82, 1.0) * 0.24 + bounce * vec3(1.0, 0.95, 0.98) * 0.80;
}

${GLITTER_GLSL}
/**
 * 隣のゼリーと触れ合う境目。画面上の近い画素から、相手の表面までの実際の距離を測る。
 * 戻り値: xyz=相手の法線の合計(膜の丸み用)、w=影の濃さ
 */
vec4 touching(vec3 P, float id, ivec2 px, float reach) {
  vec4 sum = vec4(0.0);
  float shade = 0.0;
  // 採る向きを画素ごとに回し、採取点の並びが筋になって見えるのを防ぐ
  float spin = 6.28318 * fract(52.9829189 * fract(dot(vec2(px), vec2(0.06711056, 0.00583715))));
  float off = fract(spin * 1.618);
  for (int i = 0; i < 20; i++) {
    float a = float(i) * 2.39996 + spin, r = reach * sqrt((float(i) + off) / 20.0);
    ivec2 q = px + ivec2(round(vec2(cos(a), sin(a)) * r * uPxPerUnit));
    uvec4 g = texelFetch(uFront, clamp(q, ivec2(0), ivec2(uRes) - 1), 0);
    if (g.w == 0u || idOf(g) == id) continue;
    Hit h = unpackHit(g);
    float d = distance(uCam + rayDir((vec2(q) + 0.5) / uRes) * h.t, P);
    // 溶けた液とは境目がなじむので、影も膜の丸みも作らない
    float apart = 1.0 - texelFetch(uBlobs, ivec2(int(h.id), 2), 0).z;
    shade += max(0.0, 1.0 - d / reach) * apart;
    float m = max(0.0, 1.0 - d / ${LOOK.film.toFixed(3)}) * apart;
    sum += vec4(h.n * m, m);
  }
  return vec4(sum.xyz * min(1.0, sum.w) / max(sum.w, 1e-3), 1.0 - exp(-shade * 0.95));
}

/** 塊の元の色と、混色の地図の引き方 */
struct Tone { vec3 absorb; vec3 milk; vec4 map; };
/** 体の中を通る道。split から先は、融け合った相手の中 */
struct Way { vec3 P; vec3 N; vec3 T; vec3 S; vec3 Ne; float len; float split; float sb; };

/** 体の中を進んで裏へ抜ける光の色 */
vec3 inside(Way w, vec3 absorb, vec3 milk_, float sigS, float fade, float dense, Tone a, Tone b, bool mapped, sampler2D scene) {
  vec3 P = w.P, T = w.T, S = w.S, Ne = w.Ne;
  float len = w.len, sb = w.sb;
  if (dot(T, Ne) < 0.0) Ne = normalize(Ne - T * (dot(T, Ne) - 0.05));
  vec3 outDir = refract(T, -Ne, IOR);
  float tir = dot(outDir, outDir) < 0.01 ? 1.0 : 0.0;
  if (tir > 0.5) outDir = normalize(mix(reflect(T, Ne), T, 0.35));
  // 臨界角の手前からなだらかに切り替え、境目の筋を出さない
  float grazing = fall(0.68, 0.86, dot(T, Ne)) * (1.0 - sb);
  outDir = normalize(mix(outDir, T, sb)); tir *= 1.0 - sb;

  // --- 奥の色。ゼリーの濁りで厚いほどぼける ---
  vec2 uvB = project(S + outDir * mix(0.45, 0.02, sb));
  float lod = clamp(log2(max(1.0, uPxPerUnit * (0.012 + ${LOOK.haze.toFixed(3)} * min(len, 1.6)) * fade * (1.0 - 0.6 * sb))), 0.0, 6.5);
  vec2 edge = smoothstep(vec2(0.0), vec2(0.06), uvB) * fall(vec2(0.94), vec2(1.0), uvB);
  vec3 behind = textureLod(scene, clamp(uvB, 0.002, 0.998), lod).rgb;
  behind = mix(worldBehind(S, outDir), behind, edge.x * edge.y);
  // 裏面を抜けた先に面光源があれば、内側が明るく灯る
  vec3 lamp = min(panels(S, outDir, 0.55), 9.0) * 0.10 * (1.0 - tir) * (1.0 - sb);

  // --- 体の中を進みながら散乱光を集める ---
  vec3 trans = vec3(1.0), glow = vec3(0.0), sumA = vec3(0.0), sumS = vec3(0.0);
  float ds = len / float(uMarch);
  vec3 sigT = max(absorb * 0.85 + sigS, 1e-4), here = milk_;
  for (int i = 0; i < uMarch; i++) {
    float t = ds * (float(i) + 0.5);
    vec3 p = P + T * t;
    if (mapped) {
      // 色の筋は表面の模様ではなく、体の中まで続く
      vec3 c = t < w.split ? a.absorb : b.absorb; here = t < w.split ? a.milk : b.milk;
      tint(p, t < w.split ? a.map : b.map, c, here);
      c *= fade * dense; sigT = max(c * 0.85 + sigS, 1e-4);
      sumA += c; sumS += here;
    }
    vec3 L = lightAt(p, absorb);
    vec3 stepT = exp(-sigT * ds);
    glow += trans * (1.0 - stepT) / sigT * sigS * here * L;
    trans *= stepT;
  }
  // 表に見える色を主に、奥の色を混ぜたものを、この画素の体の色とする
  if (mapped) { absorb = mix(absorb, sumA / float(uMarch), 0.6); milk_ = mix(milk_, sumS / float(uMarch), 0.5); }
  // 前方散乱で失われきらない分は、色のついた光として奥から届く
  vec3 soft = exp(-absorb * 0.95 * len) * (1.0 - exp(-sigS * len));
  vec3 body = glow * 0.90 + behind * (trans + soft * 0.22) + lamp * milk_ * exp(-absorb * 0.5 * len);
  // 光の入る側は深く沈み、抜ける側には体の色に染まった光が溜まる。面の向きではなく、体の中の位置で決める
  vec3 mid = P + T * min(len * 0.4, 0.42);
  vec4 before = volume(mid + KEY_DIR * 0.5), after = volume(mid - KEY_DIR * 0.5);
  float pool = smoothstep(0.25, 0.95, before.w) * (1.0 - after.w), deep = (1.0 - before.w) * after.w;
  body *= 1.0 - ${LOOK.shade.toFixed(3)} * deep * fade;
  body += ${LOOK.ember.toFixed(3)} * pool * fade * milk_ * exp(-before.rgb * 4.0 * 0.14);
  // 縁では内側で全反射し、自分の色が濃く沈む
  vec3 inner = milk_ * milk_ * lightAt(P - w.N * 0.25, absorb) * 0.62;
  return mix(body, inner, max(grazing * 0.30, tir * 0.30) * fade);
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  uvec4 gf = texelFetch(uFront, px, 0);
  if (gf.w == 0u) { outColor = vec4(texelFetch(uBehind, px, 0).rgb, 1.0); return; }
  Hit f = unpackHit(gf);
  vec3 rd = rayDir(vUv);
  vec3 P = uCam + rd * f.t;
  vec4 mA = texelFetch(uBlobs, ivec2(int(f.id), 0), 0), mS = texelFetch(uBlobs, ivec2(int(f.id), 1), 0);
  vec4 mP = texelFetch(uBlobs, ivec2(int(f.id), 2), 0);
  vec4 mM = texelFetch(uBlobs, ivec2(int(f.id), 3), 0);
  vec3 plainA = mA.rgb, plainS = mS.rgb;
  // 一番手前に見える合わせ目は、重ねた縁がのぞいたもの。外側の面として扱う
  float close_ = 0.0, sf = uTop == 1 ? 0.0 : seamOf(gf), sb = 0.0;
  if (mM.w > 0.0) close_ = tint(P - f.n * 0.05, mM, mA.rgb, mS.rgb);
  else if (mM.w < 0.0) {
    // 首と糸。根元にそれぞれの色を残し、伸びた中ほどでなじむ
    vec4 g = texelFetch(uBlobs, ivec2(int(f.id), 4), 0);
    float k = smoothstep(0.18, 0.82, dot(P - mM.xyz, g.xyz));
    mA.rgb = mix(mA.rgb, texelFetch(uBlobs, ivec2(int(g.w), 0), 0).rgb, k);
    mS.rgb = mix(mS.rgb, texelFetch(uBlobs, ivec2(int(g.w), 1), 0).rgb, k);
  }
  if (mP.w >= 1.0) {
    // 液の色は塊ごとではなく、場所ごとに決まる
    float lv = floor(mP.w) - 1.0, k = fract(mP.w) / 0.999;
    mA.rgb = mix(mA.rgb, dye(P.xz, lv), k);
    mS.rgb = mix(mS.rgb, milk(P.xz, lv), k);
  }
  // 溶けて薄くなった膜は、厚みが減った分だけ色を濃く集める。ふだんは1
  vec3 absorb = mA.rgb * mA.w * mP.y;
  float sigS = SCATTER * mA.w * mP.y;

  vec3 N = f.n;
  // 面が真正面を向くと、丸めの誤差で1をわずかに超える。1から引いて pow に渡すと画素が壊れ、ぼかしで黒い四角に広がる
  float cosV = min(1.0, -dot(rd, N));
  if (cosV < 0.02) { N = normalize(N - rd * (0.02 - cosV)); cosV = 0.02; }

  float press = mP.x;
  vec4 touch = uTouch == 1 ? touching(P, f.id, px, ${LOOK.touch.toFixed(3)} * (1.0 + ${LOOK.touchPress.toFixed(3)} * smoothstep(0.02, 0.30, press) * 2.0)) * min(1.0, mA.w * 1.4) * (1.0 - mP.z) * (1.0 - close_) * (1.0 - sf) : vec4(0.0);

  // --- 表で曲がり、同じ塊の裏で抜ける ---
  uvec4 gb = texelFetch(uBack, px, 0);
  bool closed = idOf(gb) == f.id;
  float d0 = closed ? unpackHit(gb).t - f.t : 0.35;
  // 融け合った相手から続けて入ってきた光は、合わせ目では曲がらない
  vec3 T = normalize(mix(refract(rd, N, 1.0 / IOR), rd, sf));
  vec3 S = P + T * d0, Ne = closed ? unpackHit(gb).n : -N;
  if (closed) sb = seamOf(gb);
  else if (uNext == 1) {
    // 合わせ目の縁では自分の裏が薄すぎて拾えない。すぐ奥が融け合った面なら、そこへ続ける
    sb = seamOf(texelFetch(uFrontN, px, 0));
    if (sb > 0.0) { d0 = 0.02; S = P + T * d0; }
  }
  float len = d0;
  for (int i = 0; i < 2; i++) {
    ivec2 q = clamp(ivec2(project(S) * uRes), ivec2(0), ivec2(uRes) - 1);
    uvec4 g = texelFetch(uBack, q, 0);
    if (idOf(g) != f.id) break;
    Hit h = unpackHit(g);
    vec3 B = uCam + rayDir((vec2(q) + 0.5) / uRes) * h.t;
    len = clamp(dot(B - P, T), 0.02, d0 * 2.0 + 0.4);
    S = P + T * len; Ne = h.n; sb = seamOf(g);
  }
  bool mapped = mM.w > 0.0 && mP.w < 1.0;
  Way w = Way(P, N, T, S, Ne, len, 1e3, sb);
  vec3 body = inside(w, absorb, mS.rgb, sigS, mA.w, mP.y, Tone(plainA, plainS, mM), Tone(plainA, plainS, mM), mapped, uBehind);
  // 融け合った相手へ抜ける光は、合わせ目で止めず、相手の裏まで一つの体として進める
  if (sb > 0.01 && uNext == 1) {
    ivec2 q = clamp(ivec2(project(S) * uRes), ivec2(0), ivec2(uRes) - 1);
    uvec4 g = texelFetch(uFrontN, q, 0), b = texelFetch(uBackN, q, 0);
    if (g.w > 0u && idOf(g) != f.id && idOf(b) == idOf(g) && abs(unpackHit(g).t - distance(S, uCam)) < 0.08) {
      float id2 = idOf(g), more = 0.0, sb2 = 0.0;
      vec3 S2 = S, N2 = Ne;
      for (int i = 0; i < 3; i++) {
        Hit h = unpackHit(b);
        vec3 B = uCam + rayDir((vec2(q) + 0.5) / uRes) * h.t;
        more = clamp(dot(B - S, T), 0.0, 3.0); S2 = S + T * more; N2 = h.n; sb2 = seamOf(b);
        q = clamp(ivec2(project(S2) * uRes), ivec2(0), ivec2(uRes) - 1);
        b = texelFetch(uBackN, q, 0);
        if (idOf(b) != id2) break;
      }
      vec4 a2 = texelFetch(uBlobs, ivec2(int(id2), 0), 0), s2 = texelFetch(uBlobs, ivec2(int(id2), 1), 0), m2 = texelFetch(uBlobs, ivec2(int(id2), 3), 0);
      Way w2 = Way(P, N, T, S2, N2, len + more, len, sb2);
      body = mix(body, inside(w2, absorb, mS.rgb, sigS, mix(mA.w, a2.w, 0.5), mP.y, Tone(plainA, plainS, mM), Tone(a2.rgb, s2.rgb, m2), mapped, uBehindN), sb);
    }
  }

  // --- じゃまの板のラメ ---
  float flakes = mM.w < 0.0 ? 0.0 : texelFetch(uBlobs, ivec2(int(f.id), 4), 0).x;
  if (flakes > 0.0) {
    ivec2 at = ivec2(int(f.id), 5);
    mat4 M = transpose(mat4(texelFetch(uBlobs, at, 0), texelFetch(uBlobs, at + ivec2(0, 1), 0), texelFetch(uBlobs, at + ivec2(0, 2), 0), vec4(0, 0, 0, 1)));
    // 現れるときは、黒い地が濃くなるのに合わせて見せる
    body = glitter(body, P, T, len, M, absorb, sigS, flakes * mA.w * mA.w);
  }

  // --- 表面の濡れた反射 ---
  // 触れ合う境目は濡れた膜でつながる。相手の面へなだらかに向きを変え、細い光が溜まる
  vec3 F = normalize(N + touch.xyz * 0.9);
  F = normalize(F - rd * max(0.0, dot(rd, F) + 0.12));
  float film = min(1.0, length(touch.xyz) * 3.0);
  vec3 R = reflect(rd, F);
  body *= mix(vec3(1.0), mS.rgb * 0.42 + 0.05, touch.w * 0.85);
  float fres = 0.0222 + 0.9778 * pow(1.0 - clamp(-dot(rd, F), 0.02, 1.0), 5.0);
  fres = mix(fres, 0.40, smoothstep(0.35, 1.0, fres) * 0.55);
  float occ = volume(P + R * 0.42 + N * 0.12).w * 0.55 + volume(P + R * 0.95 + N * 0.1).w * 0.5;
  float open_ = exp(-occ * 1.5) * (1.0 - 0.8 * touch.w);
  vec3 sharp = panels(P, R, 0.05), silk = panels(P, R, 0.42);
  vec3 spec = (surroundings(R) * 0.85 * mix(0.10, 1.0, open_) * mix(1.0, 0.55, fall(-0.5, 0.1, R.y)) + mix(sharp * 0.80 + silk * 0.20, silk * 0.8, film) * open_) * fres;
  // 平らに広がった液では面光源がそのまま広く映る。色が隠れない強さに抑え、丸い縁の光は残す
  if (mP.w >= 1.0) spec = mix(spec, spec / (1.0 + 1.15 * dot(spec, vec3(0.333))), fall(0.05, 0.45, length(N.xz)) * mP.z);
  // 合わせ目の内側の面は、光を返さない
  float shine = mS.w * (1.0 - sf);
  vec3 col = body * (1.0 - fres * shine) + spec * shine;
  if (flakes > 0.0) col += vec3(${GLITTER.rim.map(v => v.toFixed(3)).join(', ')}) * flakes * mA.w * pow(1.0 - cosV, 2.5) * (1.0 - sf);
  // 消えかけの塊は、屈折の輪郭も残さず奥へ溶ける
  col = mix(texelFetch(uBehind, px, 0).rgb, col, smoothstep(0.0, 0.22, mA.w));
  outColor = vec4(col, 1.0);
}
`

// ---- 気泡 ----
export const BUBBLE_VERT = SINK + /* glsl */ `
in float size; in float blob; in float sunk;
uniform vec3 uCam; uniform float uPxPerUnit; uniform float uCamDist;
out float vT; flat out float vBlob; out float vPx;
void main() {
  vec3 n = vec3(0.0, 1.0, 0.0), p = sink(position, n, sunk);
  vT = distance(p, uCam); vBlob = blob;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  vPx = size * 2.0 * uPxPerUnit * uCamDist / vT;
  gl_PointSize = max(vPx, 1.5) + 2.0;
}
`
export const BUBBLE_FRAG = COMMON + /* glsl */ `
in float vT; flat in float vBlob; in float vPx;
uniform usampler2D uFront;
out vec4 outColor;
void main() {
  float alpha = 1.0;
  if (vBlob > 0.5) {
    uvec4 g = texelFetch(uFront, ivec2(gl_FragCoord.xy), 0);
    if (abs(idOf(g) - vBlob) > 0.5) discard;
    float dep = vT - unpackHit(g).t;
    if (dep < 0.0) discard;
    alpha = exp(-dep * 1.9) * smoothstep(0.05, 0.35, dot(unpackHit(g).n, normalize(uCam - (uCam + rayDir(gl_FragCoord.xy / uRes) * vT))));
  }
  float s = max(vPx, 1.5) + 2.0;
  vec2 q = (gl_PointCoord * 2.0 - 1.0) * s / max(vPx, 1.5);
  float r = length(q), aa = 2.4 / max(vPx, 1.5);
  float disc = fall(1.0 - aa, 1.0 + aa, r);
  float ring = disc * smoothstep(0.62, 0.95, r);
  float spot = fall(0.05, 0.30 + aa, length(q - vec2(-0.34, -0.40)));
  float under = fall(0.2, 0.75, length(q - vec2(0.26, 0.42))) * disc;
  vec3 light = vec3(1.0) * (spot * 1.25 + under * 0.22 + ring * 0.30) * alpha;
  float dark = ring * smoothstep(-0.6, 0.7, -q.y + q.x * 0.4) * 0.42 * alpha;
  outColor = vec4(light, dark);
}
`

// ---- ケース ----
export const CASE_VERT = /* glsl */ `
out vec3 vPos; out vec3 vNor;
void main() { vPos = (modelMatrix * vec4(position, 1.0)).xyz; vNor = normal; gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0); }
`
export const CASE_FRAG = COMMON + /* glsl */ `
in vec3 vPos; in vec3 vNor;
uniform float uFrontSide; uniform vec2 uEye; uniform float uTop;
uniform sampler2D uBehind;
uniform usampler2D uFront;
out vec4 outColor;
void main() {
  vec2 q = vPos.xz - uWide * 0.5;
  // 視点に近い壁と遠い壁を分け、ゼリーの奥と手前に描く
  vec2 o = abs(q.x) > abs(q.y) ? vec2(sign(q.x), 0.0) : vec2(0.0, sign(q.y));
  float side = dot(o, uEye) > 0.0 ? 1.0 : 0.0;
  if (abs(side - uFrontSide) > 0.5) discard;
  vec3 V = normalize(vPos - uCam);
  vec3 N = normalize(vNor);
  if (dot(N, V) > 0.0) N = -N;
  float c = clamp(-dot(N, V), 0.0, 1.0);
  float f = 0.04 + 0.96 * pow(1.0 - c, 5.0);
  vec3 R = reflect(V, N);
  float ax = max(abs(vNor.x), max(abs(vNor.y), abs(vNor.z)));
  float bend = fall(0.93, 0.998, ax);          // 角と縁の丸み
  float lid = smoothstep(uTop - 0.10, uTop - 0.03, vPos.y);
  float foot = fall(-0.05, 0.03, vPos.y);
  float rim = max(bend, max(lid, foot));
  vec3 lights = panels(vPos, R, 0.05);
  vec3 refl = surroundings(R) * f * mix(0.30, 1.0, rim) + min(lights, 12.0) * f * mix(0.10, 0.9, rim);
  vec2 uv = project(vPos + refract(V, N, 1.0 / 1.49) * 0.25 * rim);
  vec3 through = textureLod(uBehind, clamp(uv, 0.0, 1.0), 1.5).rgb;
  // 縁の中で光が折り返してできる細い明暗
  float phase = lid > 0.5 ? vPos.y * 60.0 : dot(vNor.xz, vec2(3.0, -2.4)) * 2.6;
  float streak = 0.5 + 0.5 * sin(phase + c * 7.0);
  vec3 edge = through * mix(0.70, 1.0, streak) + vec3(0.92, 0.90, 1.0) * mix(0.05, 0.34, streak * streak);
  edge += (rainbow(c * 1.4 + (vPos.x - vPos.z) * 0.13) - 0.4) * (0.07 + 0.26 * foot) * rim;
  // 手前の縦の角は輪郭だけを残し、奥のゼリーの色を隠さない
  float corner = bend * (1.0 - lid) * (1.0 - foot) * uFrontSide;
  // ゼリーに重なるところでは、壁の白さも引いて色を濁らせない。輪郭で線が切れて見えないよう、まわりの画素でなだらかにする
  float over_ = 0.0;
  if (uFrontSide > 0.5) {
    for (int i = 0; i < 8; i++) {
      float an = float(i) * 2.39996, r = 0.13 * uPxPerUnit * sqrt((float(i) + 0.5) / 8.0);
      over_ += texelFetch(uFront, clamp(ivec2(gl_FragCoord.xy + vec2(cos(an), sin(an)) * r), ivec2(0), ivec2(uRes) - 1), 0).w > 0u ? 0.125 : 0.0;
    }
  }
  float a = mix(0.022, 0.62, rim) * (1.0 - 0.62 * corner) * (1.0 - 0.6 * over_ * corner);
  refl *= (1.0 - 0.55 * corner) * (1.0 - over_ * mix(0.65, 0.85, corner) * (1.0 - lid));
  vec3 plain = vec3(0.90, 0.87, 0.97);
  vec3 col = mix(plain, edge, rim) * a + refl;
  // 色はアルファを掛けた形で重ねる。反射も含めて一緒に薄め、0で背景そのものに戻す
  outColor = vec4(col, a) * uWall;
}
`

// ---- 着地の目安 ----
export const GUIDE_VERT = /* glsl */ `
in vec3 iPos; in vec4 iEdge; in vec4 iInfo;   // iInfo: [種別 0=着地点 1=数字 2=z一定の壁 3=x一定の壁 4=枠の外の印, 文字, 濃さ, 向き]。2以上は [種別, 幅, 奥行き]
out vec2 vUv; out vec3 vPos; flat out vec4 vEdge; flat out vec4 vInfo;
void main() {
  vUv = position.xy; vEdge = iEdge; vInfo = iInfo;
  vec2 q = position.xy;
  if (iInfo.x > 1.5) q *= iInfo.yz;
  vPos = iPos + (iInfo.x > 3.5 || iInfo.x < 1.5 ? vec3(q.x, 0.0, q.y) : iInfo.x > 2.5 ? vec3(0.0, q.y, q.x) : vec3(q, 0.0));
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}
`
export const GUIDE_FRAG = COMMON + /* glsl */ `
in vec2 vUv; in vec3 vPos; flat in vec4 vEdge; flat in vec4 vInfo;
uniform usampler2D uFront; uniform sampler2D uDigits; uniform vec3 uTint; uniform float uTime; uniform float uShow; uniform float uValid;
out vec4 outColor;
void main() {
  float t = distance(vPos, uCam);
  uvec4 g = texelFetch(uFront, ivec2(gl_FragCoord.xy), 0);
  float hidden = g.w > 0u && unpackHit(g).t < t - 0.05 ? 1.0 : 0.0;
  float a = 0.0; vec3 c = uTint;
  if (vInfo.x > 3.5) { a = uValid > 0.5 ? 0.62 : 0.32; c = uTint * uTint * 0.7; }
  else if (vInfo.x < 0.5 || vInfo.x > 1.5) {
    vec2 px = fwidth(vUv);
    float w = 0.045, e = 0.0, s = max(px.x * 1.2, 1e-4);
    vec4 d = vec4(vUv.x, 1.0 - vUv.x, vUv.y, 1.0 - vUv.y);
    for (int i = 0; i < 4; i++) if (vEdge[i] > 0.5) e = max(e, fall(w - s, w + s, d[i]));
    float dash = uValid > 0.5 ? 1.0 : step(0.5, fract((vUv.x + vUv.y) * 4.0));
    // 白い床でも同じ色のゼリーの上でも読めるよう、濃い線の内側に白い線を添える
    float in_ = 0.0;
    for (int i = 0; i < 4; i++) if (vEdge[i] > 0.5) in_ = max(in_, fall(w * 1.75 - s, w * 1.75 + s, d[i]));
    in_ = max(0.0, in_ - e);
    a = max(max(e * 0.92, in_ * 0.75) * dash, uValid > 0.5 ? 0.24 : 0.10);
    c = mix(mix(uTint, uTint * uTint * 0.55, e), vec3(1.0), in_);
    a *= mix(1.0, 0.62, hidden);
    if (vInfo.x < 0.5 && vInfo.y > 0.5) a *= 0.42;   // 狙っているだけの列は控えめに
  } else {
    vec2 q = vUv - 0.5;
    float s = sin(vInfo.w), k = cos(vInfo.w);
    q = vec2(k * q.x + s * q.y, -s * q.x + k * q.y) / 0.42 + 0.5;
    if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) discard;
    // どの色のゼリーの上でも読めるよう、濃い数字のまわりを淡く抜く。黒い板の上では白黒を入れ替える
    bool dark = vEdge.x > 0.5;
    vec2 t = vec2((vInfo.y + q.x) / 7.0, 1.0 - q.y);
    float ink = texture(uDigits, t).a, halo = smoothstep(0.02, 0.45, textureLod(uDigits, t, 3.0).a) * (dark ? 0.85 : 0.55);
    a = max(ink, halo) * vInfo.z * mix(1.0, 0.35, hidden);
    c = dark ? mix(vec3(0.02, 0.012, 0.03), vec3(1.0), ink) : mix(vec3(1.0), vec3(0.13, 0.07, 0.26), ink);
  }
  a *= uShow;
  outColor = vec4(c * a, a);
}
`

export const TONE_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D uSrc; uniform float uExposure; uniform float uVeil;
out vec4 outColor;
vec3 neutral(vec3 c) {
  const float s = 0.8 - 0.04, d = 0.15;
  float x = min(c.r, min(c.g, c.b));
  c -= x < 0.08 ? x - 6.25 * x * x : 0.04;
  float p = max(c.r, max(c.g, c.b));
  if (p < s) return c;
  float k = 1.0 - s, n = 1.0 - k * k / (p + k - s);
  c *= n / p;
  return mix(c, vec3(n), 1.0 - 1.0 / (d * (p - n) + 1.0));
}
vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec3 c = textureLod(uSrc, vUv, 0.0).rgb * uExposure;
  vec2 q = vUv - 0.5;
  c *= 1.0 - 0.16 * smoothstep(0.35, 0.85, length(q));
  c = mix(c, vec3(0.80, 0.72, 0.90), uVeil);
  c = toSRGB(clamp(neutral(c), 0.0, 1.0));
  outColor = vec4(c, dot(c, vec3(0.299, 0.587, 0.114)));
}
`

/** 縁のぎざつきを消しながら画面の解像度へ落とす */
export const FXAA_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D uSrc; uniform vec2 uTexel;
out vec4 outColor;
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main() {
  vec4 m = texture(uSrc, vUv);
  float nw = texture(uSrc, vUv + uTexel * vec2(-1, 1)).a, ne = texture(uSrc, vUv + uTexel * vec2(1, 1)).a;
  float sw = texture(uSrc, vUv + uTexel * vec2(-1, -1)).a, se = texture(uSrc, vUv + uTexel * vec2(1, -1)).a;
  float lo = min(m.a, min(min(nw, ne), min(sw, se))), hi = max(m.a, max(max(nw, ne), max(sw, se)));
  vec3 c = m.rgb;
  if (hi - lo > max(0.03, hi * 0.08)) {
    vec2 d = vec2((nw + ne) - (sw + se), (nw + sw) - (ne + se));
    float r = max((nw + ne + sw + se) * 0.03125, 0.0078);
    d = clamp(d / (min(abs(d.x), abs(d.y)) + r), -6.0, 6.0) * uTexel;
    vec3 a = 0.5 * (texture(uSrc, vUv + d * (1.0 / 3.0 - 0.5)).rgb + texture(uSrc, vUv + d * (2.0 / 3.0 - 0.5)).rgb);
    vec4 e1 = texture(uSrc, vUv - d * 0.5), e2 = texture(uSrc, vUv + d * 0.5);
    vec3 b = a * 0.5 + 0.25 * (e1.rgb + e2.rgb);
    float l = dot(b, vec3(0.299, 0.587, 0.114));
    c = l < lo || l > hi ? a : b;
  }
  outColor = vec4(c + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}
`
