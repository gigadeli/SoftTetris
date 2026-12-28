// 試聴用の曲から、つなぎ目のない配信用ファイルを作る。要 ffmpeg。
//   npm run audio:bgm -- [原音のフォルダ=review/bgm-demos]
// 原音は24秒で切れていて、末尾の響きが途中で途切れる。曲そのものには手を入れず、次の並びで書き出す。
//   0〜24秒   原音のまま
//   24〜25秒  原音の先頭1秒に、末尾の響きの続きを重ねたもの。続きは RING 秒で消える
// 続きが消えたあとは、頭の1秒と終わりの1秒が同じ波形になる。src/tuning.ts の BGM.loopFrom はその中に置くので、
// 復号の仕方で先頭が数十ミリ秒ずれるブラウザでも、つなぎ目は合う。
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const from = process.argv[2] ?? 'review/bgm-demos', out = new URL('../src/assets/bgm/', import.meta.url)
const SR = 48000, SONG = 24 * SR, HEAD = 1 * SR, RING = 0.6 * SR, ORDER = 1200, LEARN = 0.6 * SR, KBPS = 160
/** [原音, 配信名, 響きが 1/e になる秒] */
const SONGS = [['02-Jelly-Cafe.wav', 'jelly-cafe', 0.2], ['03-Prism-Rally.wav', 'prism-rally', 0.12]]

/** 直前の波形から、そのまま響き続けたときの続きを推定する(Burg法の線形予測) */
function carryOn(x, n) {
  const N = x.length, f = Float64Array.from(x), b = Float64Array.from(x), a = new Float64Array(ORDER + 1), keep = new Float64Array(ORDER + 1)
  a[0] = 1
  for (let m = 1; m <= ORDER; m++) {
    let num = 0, den = 0
    for (let i = m; i < N; i++) { num += f[i] * b[i - 1]; den += f[i] * f[i] + b[i - 1] * b[i - 1] }
    const k = den ? (-2 * num) / den : 0
    keep.set(a)
    for (let i = 1; i <= m; i++) a[i] = keep[i] + k * keep[m - i]
    for (let i = N - 1; i >= m; i--) { const u = f[i], v = b[i - 1]; f[i] = u + k * v; b[i] = v + k * u }
  }
  const y = new Float64Array(ORDER + n)
  y.set(x.subarray(N - ORDER))
  for (let i = ORDER; i < y.length; i++) { let s = 0; for (let j = 1; j <= ORDER; j++) s -= a[j] * y[i - j]; y[i] = s }
  return y.subarray(ORDER)
}

const tmp = mkdtempSync(join(tmpdir(), 'bgm-'))
for (const [src, name, fall] of SONGS) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', join(from, src), '-f', 'f32le', '-ac', '2', '-ar', String(SR), '-'], { maxBuffer: 1 << 28 })
  const x = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))
  if (x.length !== SONG * 2) throw new Error(`${src} の長さが24秒ではない: ${x.length / 2 / SR}`)
  const y = new Float32Array((SONG + HEAD) * 2)
  y.set(x); y.set(x.subarray(0, HEAD * 2), SONG * 2)
  for (const ch of [0, 1]) {
    const tail = carryOn(Float64Array.from({ length: LEARN }, (_, i) => x[(SONG - LEARN + i) * 2 + ch]), RING)
    for (let i = 0; i < RING; i++) y[(SONG + i) * 2 + ch] += tail[i] * Math.exp(-i / SR / fall) * Math.cos((Math.PI / 2) * (i / RING)) ** 2
  }
  const pcm = join(tmp, 'x.f32'), to = new URL(`${name}.mp3`, out)
  writeFileSync(pcm, Buffer.from(y.buffer))
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'f32le', '-ar', String(SR), '-ac', '2', '-i', pcm, '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', `${KBPS}k`, process.platform === 'win32' ? to.pathname.slice(1) : to.pathname])
  console.log(name, `${(statSync(to).size / 1024).toFixed(0)} KB`)
}
rmSync(tmp, { recursive: true })
