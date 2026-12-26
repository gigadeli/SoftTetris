import { centre, type Bond, type Core } from '../physics/bonds'
import type { SoftBody } from '../physics/body'
import { FUSE, MELT } from '../tuning'
import { revolve } from './melt'

const clamp = (x: number): number => Math.min(1, Math.max(0, x))
const mix = (a: number, b: number, k: number): number => a + (b - a) * k

/** 引き離された面の間に張る、首や糸の一本。lo と hi は根元で、一方の色からもう一方の色へ移る */
export type Thread = { lo: number[]; hi: number[]; from: SoftBody; to: SoftBody; dense: number }

/** いま描く首と糸。太い首が一つと、広く触れていた面には、先に切れる細い糸を添える */
export function strands(cores: readonly Core[], all: readonly Bond[], max: number): { bond: Bond; core: Core; thick: number; early: number }[] {
  const out: { bond: Bond; core: Core; thick: number; early: number }[] = []
  for (const core of cores) if (core.root.a.body && core.root.b.body && core.strength > 0.03) out.push({ bond: core.root, core, thick: 1, early: 1 })
  for (const core of cores) {
    if (core.snapped >= 0 || core.strength < 0.3) continue
    let n = 0
    for (const b of all) if (b.core === core && b !== core.root && b.state === 'part' && b.a.body && b.b.body && n < 2) { n++; out.push({ bond: b, core, thick: 0.5 - 0.12 * n, early: 0.82 - 0.2 * n }) }
  }
  return out.slice(0, max)
}

/** 形を作る。描くものがなければ null */
export function draw(m: { pos: Float32Array; nor: Float32Array }, s: ReturnType<typeof strands>[number], alpha: number): Thread | null {
  const { bond: b, core: c } = s, A = b.a.body!, B = b.b.body!
  const p = foot(b, 0, alpha), q = foot(b, 1, alpha), flip = q[1]! < p[1]!
  const lo = flip ? q : p, hi = flip ? p : q, len = Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!)
  if (len < 0.012) return null
  const reach = c.reach * s.early, e = clamp(len / reach)
  // 切れたあとの経過。細い糸は、伸びが限りを超えた分だけ戻る
  const cut = s.early < 1 ? clamp((len / reach - 1) / 0.3) : c.snapped < 0 ? 0 : clamp(c.snapped / FUSE.recoil)
  if (cut >= 1) return null
  const r0 = mix(FUSE.neck[0], FUSE.neck[1], c.strength) * s.thick, mid = r0 * (1 - 0.7 * e ** 0.8), pinch = clamp((e - 0.75) / 0.25), back = 1 - (1 - cut) ** 2.2
  const flare = Math.min(0.13, len * 0.5) * (0.4 + 0.6 * s.thick) * (1 - back * 0.7), dip = Math.min(0.03, len * 0.3), L = [0, 1, 2].map(i => (hi[i]! - lo[i]!) / len)
  const from = (k: number): number => {
    if (cut === 0) return mix(-dip, len + dip, k)
    // 二つに分かれた先が、それぞれの根元へ縮む
    const half = len * 0.5 * (1 - back)
    return k < 0.5 ? mix(-dip, half, k * 2) : mix(len - half, len + dip, k * 2 - 1)
  }
  revolve(m, 0, k => lo[0]! + L[0]! * from(k), k => lo[2]! + L[2]! * from(k),
    k => {
      const g = Math.abs(k - 0.5) * 2, root = flare * g ** 5
      if (cut === 0) return mid * (1 - 0.75 * pinch * Math.exp(-(((k - 0.5) / 0.16) ** 2))) + root
      return (mid * (1 + back) * Math.sqrt(clamp(g * 4)) + 0.022 * Math.exp(-(((g - 0.16) / 0.1) ** 2)) * (1 - back)) * clamp(g * 9) + root
    },
    k => lo[1]! + L[1]! * from(k))
  return { lo, hi, from: flip ? B : A, to: flip ? A : B, dense: mix(1.5, MELT.dropDense, back) }
}

function foot(b: Bond, side: 0 | 1, alpha: number): number[] {
  const s = side ? b.b : b.a, p = [0, 0, 0], body = s.body
  if (!body) return centre(b)
  for (let i = 0; i < 4; i++) for (let k = 0; k < 3; k++) { const o = s.near[i]! * 3 + k; p[k]! += (body.tick0[o]! + (body.x[o]! - body.tick0[o]!) * alpha) / 4 }
  return p
}
