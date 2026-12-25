// 原音 jelly-landing.wav から、着地の5素材と、表面が離れる5素材をモノラルで切り出す。
// 着地の範囲は handoff/cases.json の rawAudio(終了位置は含まない)。離れ際は着地の約0.3秒後に録れている小さな粒。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const root = new URL('../', import.meta.url)
const { rawAudio } = JSON.parse(readFileSync(new URL('handoff/cases.json', root), 'utf8'))
const src = readFileSync(new URL('jelly-landing.wav', root))
let off = 12, fmt, data
while (off + 8 <= src.length) {
  const id = src.toString('ascii', off, off + 4), len = src.readUInt32LE(off + 4)
  if (id === 'fmt ') fmt = { ch: src.readUInt16LE(off + 10), sr: src.readUInt32LE(off + 12), bits: src.readUInt16LE(off + 22) }
  if (id === 'data') data = src.subarray(off + 8, Math.min(src.length, off + 8 + len))
  off += 8 + len + (len & 1)
}
if (fmt.sr !== rawAudio.sampleRate || fmt.bits !== 16) throw new Error('想定外の音声形式')
mkdirSync(new URL('src/assets/audio/', root), { recursive: true })
const PEELS = [{ start: 596, end: 700 }, { start: 2030, end: 2112 }, { start: 3474, end: 3560 }, { start: 4926, end: 5016 }, { start: 916, end: 960 }]
/** ふだんは原音の音量のまま。loud を渡すと、小さな素材の量子化を避けつつ、耳に残る大きさ(全エネルギー)をそろえる */
function cut(s, name, loud) {
  const a = Math.round(s.start * fmt.sr / 1000), n = Math.round(s.end * fmt.sr / 1000) - a
  const x = new Float64Array(n)
  for (let i = 0; i < n; i++) for (let c = 0; c < fmt.ch; c++) x[i] += data.readInt16LE(((a + i) * fmt.ch + c) * 2) / fmt.ch
  if (loud) {
    const top = x.reduce((m, v) => Math.max(m, Math.abs(v)), 1), power = Math.sqrt(x.reduce((m, v) => m + v * v, 0) / fmt.sr)
    const k = Math.min(0.9 * 32768 / top, loud * 32768 / power), f = Math.round(fmt.sr * 0.003)
    for (let i = 0; i < n; i++) x[i] *= k * Math.min(1, i / f, (n - 1 - i) / f)
  }
  const out = Buffer.alloc(44 + n * 2)
  out.write('RIFF', 0); out.writeUInt32LE(36 + n * 2, 4); out.write('WAVEfmt ', 8)
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22)
  out.writeUInt32LE(fmt.sr, 24); out.writeUInt32LE(fmt.sr * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34)
  out.write('data', 36); out.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x[i]))), 44 + i * 2)
  writeFileSync(new URL(`src/assets/audio/${name}.wav`, root), out)
  console.log(name, n, 'samples')
}
rawAudio.segments.forEach((s, k) => cut(s, 'abcde'[k]))
PEELS.forEach((s, k) => cut(s, `peel${k + 1}`, 0.009))
