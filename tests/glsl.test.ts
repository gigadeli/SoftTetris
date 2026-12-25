import { describe, expect, it } from 'vitest'
import * as G from '../src/render/glsl'

/** 呼び出しの引数を、入れ子のかっこを保って切り出す */
function calls(src: string, name: string): string[][] {
  const out: string[][] = []
  for (const m of src.matchAll(new RegExp(`\\b${name}\\s*\\(`, 'g'))) {
    const args = ['']
    for (let i = m.index + m[0].length, d = 0; i < src.length; i++) {
      const c = src[i]!
      if (c === ')' && d-- === 0) break
      if (c === '(') d++
      if (c === ',' && d === 0) args.push(''); else args[args.length - 1] += c
    }
    out.push(args.map(a => a.trim()))
  }
  return out
}
/** 出てくる変数は、実際に取り得る正の幅をいくつか当てはめて大小を見る */
const POSITIVE = { aa: [0.05, 0.4, 1.6], s: [1e-4, 0.02, 0.5], w: [0.01, 0.045], uTop: [6.15] }
function values(expr: string, v: Record<string, number>): number {
  const js = expr.replace(/vec[234]\(([^,()]+)\)/g, '($1)')
  return new Function(...Object.keys(v), `return (${js})`)(...Object.values(v)) as number
}

describe('GLSL', () => {
  const all = Object.entries(G).filter((e): e is [string, string] => typeof e[1] === 'string')
  it('smoothstep と fall の両端は、必ず小さいほうが先で幅がある', () => {
    let seen = 0
    for (const [name, src] of all) for (const fn of ['smoothstep', 'fall']) for (const [lo, hi, x] of calls(src, fn)) {
      if (/^(float|vec2) /.test(lo!) || x === 'x' && lo === 'lo') continue   // fall 自身の定義
      for (let i = 0; i < 3; i++) {
        const v = Object.fromEntries(Object.entries(POSITIVE).map(([k, a]) => [k, a[i % a.length]!]))
        expect(values(hi!, v), `${name}: ${fn}(${lo}, ${hi}, …)`).toBeGreaterThan(values(lo!, v))
      }
      seen++
    }
    expect(seen).toBeGreaterThan(30)
  })
  it('検査そのものが、逆順を見つけられる', () => {
    const [a] = calls('float k = smoothstep(1.0 + aa, 1.0 - aa, length(q - vec2(1, 2)));', 'smoothstep')
    expect(a).toHaveLength(3)
    expect(values(a![1]!, { aa: 0.1 })).toBeLessThan(values(a![0]!, { aa: 0.1 }))
  })
})
