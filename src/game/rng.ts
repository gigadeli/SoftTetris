import type { ShapeName } from './shapes'

/** mulberry32。ゲーム進行と音色・色で別々のインスタンスを使う。 */
export class Rng {
  private s: number
  constructor(seed: number) { this.s = seed >>> 0 }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0
    let t = this.s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  int(n: number): number { return Math.floor(this.next() * n) }
  shuffle<T>(a: T[]): T[] {
    for (let i = a.length - 1; i > 0; i--) {
      const j = this.int(i + 1);
      [a[i], a[j]] = [a[j]!, a[i]!]
    }
    return a
  }
}

const BAG: readonly ShapeName[] = ['bar', 'bar', 'elbow', 'elbow', 'square', 'corner', 'twist', 'line', 'ell', 'tee', 'zig']

/** 小さな形を多めに入れた袋を混ぜて順に出す */
export class Bag {
  private queue: ShapeName[] = []
  constructor(private rng: Rng) {}
  next(): ShapeName {
    if (this.queue.length === 0) this.queue = this.rng.shuffle([...BAG])
    return this.queue.shift()!
  }
}
