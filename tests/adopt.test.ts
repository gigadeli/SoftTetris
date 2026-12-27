import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adopt, KEY, load } from '../src/app/store'

const OLD = 'https://toron-91g.pages.dev/'
let box: Map<string, string>
beforeEach(() => { box = new Map(); vi.stubGlobal('localStorage', { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => { box.set(k, v) } }) })
afterEach(() => { vi.unstubAllGlobals() })
const carry = (o: unknown): string => '#carry=' + encodeURIComponent(typeof o === 'string' ? o : JSON.stringify(o))

describe('引っ越す前の住所からの引き継ぎ', () => {
  it('初めて開いた端末には、記録も設定も移る', () => {
    expect(adopt(carry({ bestScore: 1230, bestScore5: 400, bestChain: 3, volume: 0.3, wide: 5, guided: true }), OLD)).toBe(true)
    expect(load()).toMatchObject({ bestScore: 1230, bestScore5: 400, bestChain: 3, volume: 0.3, wide: 5, guided: true, muted: false })
  })
  it('すでに遊んだ端末では、記録は高いほうを残し、設定は替えない', () => {
    box.set(KEY, JSON.stringify({ bestScore: 500, bestCleared: 9, volume: 0.6, wide: 4 }))
    adopt(carry({ bestScore: 1230, bestCleared: 2, bestScore5: 70, volume: 0.1, wide: 5 }), OLD)
    expect(load()).toMatchObject({ bestScore: 1230, bestCleared: 9, bestScore5: 70, volume: 0.6, wide: 4 })
  })
  it.each(['', 'https://example.com/', 'https://toron-91g.pages.dev.example.com/', 'https://1954f2b6.toron-91g.pages.dev/', 'http://toron-91g.pages.dev/', 'こわれた住所'])('よそ(%s)から来たものは受け取らず、住所からは消す', from => {
    box.set(KEY, JSON.stringify({ bestScore: 500 })); expect(adopt(carry({ bestScore: 99999 }), from)).toBe(true); expect(load().bestScore).toBe(500)
  })
  it.each(['{', '[]', 'null', '7', '"文字"'])('読めない中身(%s)では、何も書かない', text => { expect(adopt(carry(text), OLD)).toBe(true); expect(box.size).toBe(0) })
  it('%の並びが壊れていても止まらない', () => { expect(adopt('#carry=%E3%81', OLD)).toBe(true); expect(box.size).toBe(0) })
  it('壊れた値は、読むときと同じに直してから移す', () => { adopt(carry({ bestScore: -5, volume: 9, wide: 7, quality: 'x', bestChain: 2.8 }), OLD); expect(load()).toMatchObject({ bestScore: 0, volume: 1, wide: 4, quality: 'auto', bestChain: 2 }) })
  it('ふつうに開いたときは、何もしない', () => { for (const h of ['', '#', '#ほか']) expect(adopt(h, OLD)).toBe(false); expect(box.size).toBe(0) })
  it('保存できない端末でも止まらない', () => { vi.stubGlobal('localStorage', { getItem() { throw new Error() }, setItem() { throw new Error() } }); expect(adopt(carry({ bestScore: 5 }), OLD)).toBe(true) })
})
