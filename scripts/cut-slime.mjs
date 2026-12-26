// CC0のスライム録音から、着地の主音・粘り・気泡・擦れ・糸・粒の集まりを切り出す。ffmpeg が必要。
// 出どころと使った区間は handoff/slime-mix/SOURCES.md。ここの表と同じ順に並べてある。
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const root = new URL('../', import.meta.url), SR = 48000
const SRC = { 680446: 'handoff/slime-mix/sources/680446.mp3', 433823: 'handoff/slime-mix/sources/433823.mp3', 666969: 'handoff/melt/sources/666969.mp3', 850226: 'handoff/melt/sources/850226.mp3' }
/** [出力名, 出典, 探し始める秒, 長さ秒, 低域を切るHz, 高域を丸めるHz, 引き始めの割合] */
const CUTS = [
  // 着地の主音。低く丸い音の、立ち上がりから短く
  ['hit-1', 680446, 24.100, 0.150, 60, 1500, 0.45], ['hit-2', 680446, 32.560, 0.170, 50, 1500, 0.45], ['hit-3', 680446, 100.900, 0.170, 50, 1500, 0.45],
  ['hit-4', 680446, 167.100, 0.150, 50, 1700, 0.30], ['hit-5', 680446, 43.590, 0.170, 50, 1500, 0.30], ['hit-6', 680446, 155.050, 0.190, 50, 1500, 0.35], ['hit-7', 680446, 169.800, 0.150, 50, 1700, 0.25],
  // 離れ始めの粘り。1〜3はそっと、4〜6はふつう
  ['stick-1', 666969, 26.120, 0.120, 160, 3300, 0.5], ['stick-2', 850226, 13.440, 0.130, 160, 3000, 0.5], ['stick-3', 666969, 68.215, 0.120, 160, 3000, 0.5],
  ['stick-4', 666969, 24.745, 0.130, 160, 3300, 0.5], ['stick-5', 666969, 57.170, 0.190, 160, 3000, 0.5], ['stick-6', 666969, 53.960, 0.190, 160, 3000, 0.5],
  // 空気が一粒抜ける
  ['bubble-1', 680446, 130.920, 0.105, 90, 3200, 0.6], ['bubble-2', 680446, 35.235, 0.070, 90, 3200, 0.6], ['bubble-3', 680446, 225.445, 0.055, 90, 3000, 0.5], ['bubble-4', 680446, 104.495, 0.060, 90, 3000, 0.5],
  // 密着したままずれる、湿った擦れ
  ['rub-1', 433823, 4.440, 0.190, 250, 3000, 0.45], ['rub-2', 666969, 60.920, 0.130, 250, 3000, 0.45], ['rub-3', 666969, 12.545, 0.190, 250, 3000, 0.45], ['rub-4', 433823, 2.930, 0.170, 250, 3000, 0.45],
  // 細い糸が切れる
  ['snap-1', 433823, 1.685, 0.030, 220, 3600, 0.4], ['snap-2', 433823, 3.190, 0.030, 220, 3600, 0.4], ['snap-3', 666969, 21.753, 0.030, 220, 3600, 0.4], ['snap-4', 433823, 9.525, 0.030, 220, 3600, 0.4],
  // 広い面で空気を巻き込んだ、不規則な粒のひとかたまり。間隔はそのまま残す
  ['crush-1', 680446, 117.090, 0.300, 110, 2800, 0.6], ['crush-2', 680446, 63.610, 0.260, 110, 2800, 0.7], ['crush-3', 666969, 57.495, 0.420, 140, 2800, 0.6], ['crush-4', 680446, 117.775, 0.260, 110, 2800, 0.6],
  // 置いていない間の、ごく小さな音。小さな気泡が抜ける、ぬれた面がわずかに剥がれる、水分が動く
  ['pop-1', 680446, 226.650, 0.090, 140, 2400, 0.4], ['pop-2', 680446, 41.855, 0.080, 140, 2400, 0.4], ['pop-3', 680446, 9.575, 0.050, 140, 2600, 0.4], ['pop-4', 680446, 105.345, 0.095, 140, 2400, 0.4],
  ['lift-1', 850226, 18.640, 0.130, 180, 2400, 0.45], ['lift-2', 666969, 50.345, 0.110, 180, 2200, 0.45], ['lift-3', 850226, 7.905, 0.150, 180, 2200, 0.45], ['lift-4', 666969, 58.375, 0.080, 180, 2200, 0.45],
  ['ooze-1', 680446, 218.890, 0.180, 130, 1800, 0.35], ['ooze-2', 680446, 5.645, 0.200, 130, 1800, 0.35], ['ooze-3', 680446, 140.785, 0.130, 130, 1800, 0.35], ['ooze-4', 680446, 25.045, 0.210, 130, 1800, 0.35],
]
const cache = {}
const read = id => (cache[id] ??= (() => {
  const b = execFileSync('ffmpeg', ['-v', 'error', '-i', fileURLToPath(new URL(SRC[id], root)), '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 28 })
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length))
})())
/** 2次の高域・低域通過(Q=0.7) */
function pass(x, hz, high) {
  const w = 2 * Math.PI * hz / SR, c = Math.cos(w), al = Math.sin(w) / 1.4, a0 = 1 + al
  const b1 = (high ? -(1 + c) : 1 - c) / a0, b0 = Math.abs(b1) / 2, a1 = -2 * c / a0, a2 = (1 - al) / a0
  let p = 0, q = 0, u = 0, v = 0
  return x.map(s => { const y = b0 * s + b1 * p + b0 * q - a1 * u - a2 * v; q = p; p = s; v = u; u = y; return y })
}
/** 耳に残る大きさ。低い所と高い所を軽く見た、全エネルギーの平方根 */
const heard = x => Math.sqrt(pass(pass(x, 220, true), 5000, false).reduce((s, v) => s + v * v, 0) / SR)

const only = process.argv.slice(2)   // 名前の頭を渡すと、それだけを切り出す
for (const [name, id, at, len, low, high, keep] of CUTS) {
  if (only.length && !only.some(q => name.startsWith(q))) continue
  const src = read(id), pre = Math.round(SR * 0.05), a = Math.round(at * SR), n = Math.round(len * SR)
  const wide = pass(pass(Float64Array.from(src.subarray(a - pre, a + n + SR * 0.05)), low, true), high, false).slice(pre)
  // 山の手前で -14 dB を越えた所を触れた瞬間とし、4 ms の余白を残す
  const w = Math.round(SR * 0.0015), env = i => { let m = 0; for (let k = 0; k < w; k++) m = Math.max(m, Math.abs(wide[i + k] ?? 0)); return m }
  let top = 0
  for (let i = 0; i < n; i++) top = Math.max(top, Math.abs(wide[i]))
  let on = 0
  while (on < n * 0.6 && env(on) < top * 0.2) on++
  const from = Math.max(0, on - Math.round(SR * 0.004)), x = wide.slice(from, from + n), hold = Math.round(n * keep), fadeIn = SR * 0.002
  for (let i = 0; i < x.length; i++) x[i] *= Math.min(1, i / fadeIn) * (i < hold ? 1 : (0.5 + 0.5 * Math.cos(Math.PI * (i - hold) / (x.length - hold))) ** 1.5)
  const loud = heard(x), peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0), k = Math.min(0.9 / peak, 0.02 / loud)
  const out = Buffer.alloc(44 + x.length * 2)
  out.write('RIFF', 0); out.writeUInt32LE(36 + x.length * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22)
  out.writeUInt32LE(SR, 24); out.writeUInt32LE(SR * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(x.length * 2, 40)
  x.forEach((v, i) => out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v * k)) * 32767), 44 + i * 2))
  writeFileSync(new URL(`src/assets/audio/${name}.wav`, root), out)
  console.log(name.padEnd(9), id, `${(at + from / SR).toFixed(3)} s`, `${Math.round(x.length / 48)} ms`, `山 ${(20 * Math.log10(peak * k)).toFixed(1)} dB`, `大きさ ${(loud * k).toFixed(4)}`)
}
