/** 折れ点を通り、行き過ぎも逆戻りもしない滑らかな曲線 */
export function curve(keys: readonly (readonly [number, number])[]): (x: number) => number {
  const n = keys.length, d = keys.slice(1).map((k, i) => (k[1] - keys[i]![1]) / (k[0] - keys[i]![0]))
  const m = keys.map((_, i) => (i === 0 || i === n - 1 ? 0 : d[i - 1]! * d[i]! <= 0 ? 0 : (2 * d[i - 1]! * d[i]!) / (d[i - 1]! + d[i]!)))
  return x => {
    if (x <= keys[0]![0]) return keys[0]![1]
    if (x >= keys[n - 1]![0]) return keys[n - 1]![1]
    let i = 0
    while (x > keys[i + 1]![0]) i++
    const h = keys[i + 1]![0] - keys[i]![0], t = (x - keys[i]![0]) / h, u = 1 - t
    return keys[i]![1] * (1 + 2 * t) * u * u + m[i]! * h * t * u * u + keys[i + 1]![1] * t * t * (3 - 2 * t) - m[i + 1]! * h * t * t * u
  }
}
