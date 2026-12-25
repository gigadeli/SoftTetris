// 本番と同じ物理と発音経路で、聴き比べ用の音を書き出す。npm run dev を動かしてから:
//   npm run listen -- [出力先=listen.wav] [ふつうの回数=10] [そっとの回数=10] [配合の上書きJSON]
// 音量はゲームの初期設定(80%)のまま。正規化や補正はしない。
import { chromium } from 'playwright-core'
import { writeFileSync } from 'node:fs'
const [out = 'listen.wav', normal = 10, low = 10, mix = '{}'] = process.argv.slice(2)
const b = await chromium.launch({ channel: 'chrome', headless: true })
const p = await b.newPage()
p.on('pageerror', e => { console.error(e.message); process.exitCode = 1 })
await p.goto('http://localhost:5178/src/app/icons.ts')
const r = await p.evaluate(async ({ normal, low, mix }) => {
  const [{ JellyAudio, AUDIO }, { World }, { SoftBody }, { TOY }] = await Promise.all([
    import('/src/audio/engine.ts'), import('/src/physics/world.ts'), import('/src/physics/body.ts'), import('/src/app/toy.ts')])
  Object.assign(AUDIO, mix)
  const GAP = 1.5, plan = [...Array(normal).fill('normal'), ...Array(low).fill('low'), 'floor', 'corner', 'clear']
  const ctx = new OfflineAudioContext(2, Math.ceil(48000 * (plan.length * GAP + 0.5)), 48000)
  const az = Math.PI / 6
  const au = new JellyAudio(([px, , pz]) => {
    const x = px - 2, z = pz - 2
    return { pan: Math.max(-1, Math.min(1, (x * Math.cos(az) - z * Math.sin(az)) / 2.4)), depth: Math.max(0, Math.min(1, 0.5 - (x * Math.sin(az) + z * Math.cos(az)) / 5)) }
  })
  await au.attach(ctx)
  // 使い終えた声を実時間で切り離すタイマーが、書き出しより先に動かないようにする
  const later = window.setTimeout
  window.setTimeout = () => 0
  const marks = []
  plan.forEach((kind, i) => {
    marks.push(kind)
    if (kind === 'clear') { au.dissolve(i, 1, i * GAP + 0.6); return }
    const s = TOY[kind], w = new World()
    s.base.forEach((q, n) => w.add(new SoftBody(n + 1, q.cells, q.color)))
    for (let n = 0; n < 240; n++) w.step()
    w.drain()
    const e = w.add(new SoftBody(9, s.cells, 0, s.pivot))
    e.setPose([e.pivot[0], e.pivot[1] + s.gap, e.pivot[2]], [0, 0, 0, 1]); e.drop(e.pivot[1])
    // 落下の長さによらず、着地が GAP ごとに並ぶようにする
    const at = i * GAP + 0.6 - Math.sqrt(2 * s.gap / 24)
    for (let n = 1; n <= 170; n++) { w.step(); au.feed(w.drain(), Math.max(0, at + n / 120)) }
    for (const v of [...au.voices.values()]) au.close(v, 0.1, at + 171 / 120)
    au.voices.clear()
  })
  const buf = await ctx.startRendering()
  window.setTimeout = later
  const L = buf.getChannelData(0), R = buf.getChannelData(1), o = new Int16Array(L.length * 2)
  for (let i = 0; i < L.length; i++) { o[i * 2] = Math.max(-1, Math.min(1, L[i])) * 32767; o[i * 2 + 1] = Math.max(-1, Math.min(1, R[i])) * 32767 }
  let s = ''; const u = new Uint8Array(o.buffer)
  for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768))
  return { pcm: btoa(s), marks, stats: au.stats.map(q => ({ t: +q.ctxSec.toFixed(3), power: +q.power.toFixed(2), take: q.takes, peels: q.peels ?? 0 })) }
}, { normal: +normal, low: +low, mix: JSON.parse(mix) })
await b.close()
const pcm = Buffer.from(r.pcm, 'base64'), h = Buffer.alloc(44)
h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22)
h.writeUInt32LE(48000, 24); h.writeUInt32LE(192000, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
writeFileSync(out, Buffer.concat([h, pcm]))
r.marks.forEach((k, i) => { const v = r.stats.filter(s => s.t > i * 1.5 + 0.3 && s.t < i * 1.5 + 1.8); console.log(`${(i * 1.5 + 0.6).toFixed(2)}秒`, k, v.map(s => `強さ${s.power} 実音${'ABCDE'[s.take]} 離れ際${s.peels}`).join(' / ')) })
