// 実際のゲーム音と曲を重ねた試聴素材を録る。npm run dev を動かしてから:
//   npm run bgm -- [出力先のフォルダ=review/bgm] [solo|duel|両方なら省略]
// 本番の画面を実時間で動かし、効果音の出口と曲の出口を別々に、加工せずに書き取る。音量は初期設定(音量80・BGM25)のまま。
//   solo  ひとり用。ふつうに落とす → そっと → 手を止める → 消去 → つなぎ目(24.8秒)を手を止めて聞く
//   duel  自動対戦。板の落下と消去を挟み、つなぎ目(24.8秒)を遊びながら越える
// 出力は 重ねたもの(.wav) と、起きたことの時刻・大きさの記録(.json)。STEMS=1 で効果音だけ・曲だけも残す
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
const out = process.argv[2] ?? 'review/bgm', which = process.argv[3], URL = process.env.URL ?? 'http://localhost:5178/', SR = 48000, SEC = 52
mkdirSync(out, { recursive: true })

function wav(file, L, R) {
  const h = Buffer.alloc(44), d = Buffer.alloc(L.length * 4)
  for (let i = 0; i < L.length; i++) { d.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i])) * 32767), i * 4); d.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i])) * 32767), i * 4 + 2) }
  h.write('RIFF', 0); h.writeUInt32LE(36 + d.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22)
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(d.length, 40)
  writeFileSync(file, Buffer.concat([h, d]))
}

async function record(mode) {
  const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu', '--autoplay-policy=no-user-gesture-required'] })
  const p = await b.newPage({ viewport: { width: 640, height: 520 } })
  p.on('pageerror', e => { console.error(e.message); process.exitCode = 1 })
  await p.goto(URL + (mode === 'duel' ? '?battle' : '')); await p.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 60000 })
  if (mode === 'duel') { await p.selectOption('#arena [name=skill]', 'idle'); await p.selectOption('#arena [name=hold]', '0') }
  const r = await p.evaluate(async ({ mode, SR, SEC }) => {
    const t = window.toron, a = t.audio, wait = ms => new Promise(q => setTimeout(q, ms))
    await a.start(); while (!a.pours.length || a.bank.size < 40) await wait(50)
    const ctx = a.ctx
    if (ctx.sampleRate !== SR) throw new Error(`音の出口が ${ctx.sampleRate} Hz`)
    // 4つの道(効果音の左右、曲の左右)を、届いた順に書き取る。currentFrame は、まれに同じ値が続いてから1つ飛ぶので、置き場所には使わず、ずれの確認だけに使う
    const code = `registerProcessor('tap', class extends AudioWorkletProcessor { process(i) { const z = new Float32Array(128); this.n = (this.n ?? currentFrame - 128) + 128; this.port.postMessage([this.n, currentFrame - this.n, i[0][0] ?? z, i[0][1] ?? i[0][0] ?? z, i[1][0] ?? z, i[1][1] ?? i[1][0] ?? z]); return true } })`
    await ctx.audioWorklet.addModule(window.URL.createObjectURL(new Blob([code], { type: 'text/javascript' })))
    const tap = new AudioWorkletNode(ctx, 'tap', { numberOfInputs: 2, numberOfOutputs: 1 }), N = SR * SEC, pcm = [0, 1, 2, 3].map(() => new Float32Array(N))
    let zero = -1, wrote = 0, slip = 0, early = []
    const keep = ([f, off, ...c]) => { if (f < zero || f + 128 > zero + N) return; slip = off; c.forEach((x, k) => pcm[k].set(x, f - zero)); wrote += 128 }
    // 頭の時刻が決まるまでに届いた分は、取っておく
    tap.port.onmessage = ({ data }) => { if (zero < 0) early.push(data); else { for (const d of early.splice(0)) keep(d); keep(data) } }
    a.master.connect(tap, 0, 0); a.tunes.connect(tap, 0, 1); tap.connect(ctx.destination)
    const marks = [], now = () => +(ctx.currentTime - zero / SR).toFixed(2)
    const mark = what => marks.push([now(), what])
    const seen = a.stats, hold = async () => { while (t.game.phase !== 'hold' || t.game.isReleasing) await wait(8) }, until = async s => { while (now() < s) await wait(8) }
    /** 最下段の1か所だけを空けた盤面を足し、次の一手で1面そろうようにする */
    const nearly = () => {
      const g = t.game, put = (c, ...cells) => { const b = g.board.add(cells, c); t.stage.place(b.id, b.cells, b.color) }, sq = (x, z) => [[x, 0, z], [x + 1, 0, z], [x, 0, z + 1], [x + 1, 0, z + 1]]
      for (const id of [...g.board.blobs.keys()]) { g.board.blobs.delete(id); t.stage.world.remove(id); t.view.drop(id) }
      put(1, ...sq(2, 0)); put(3, ...sq(0, 2)); put(mode === 'duel' ? 6 : 4, ...sq(2, 2)); g.hold('square', 0, { x: 0, z: 0 })
    }
    const drop = async (at, low, what, set) => { await hold(); set?.(); await until(at); t.game.release(low); mark(what) }
    document.getElementById('play').click(); while (!a.bgm.state.playing) await wait(4)
    zero = Math.ceil((a.bgm.voice.at * SR) / 128) * 128
    const place = (shape, x, z) => () => t.game.hold(shape, 0, { x, z }), ell = place('elbow', 1, 1)
    if (mode === 'solo') {
      await drop(3, false, 'ふつうに落とす', ell); await drop(6.5, false, 'ふつうに落とす', place('square', 0, 0)); await drop(10, true, 'そっと置く', place('line', 0, 3)); await drop(13.5, true, 'そっと置く', place('line', 2, 0))
      await hold(); mark('手を止める'); await until(30)
      await drop(30.5, false, 'そろえて消す', nearly); await drop(36, false, 'ふつうに落とす', ell); await drop(39.5, true, 'そっと置く', place('square', 2, 2)); await hold(); mark('手を止める')
    } else {
      await drop(2.5, false, '落とす', ell); await hold(); t.game.receive(3); await drop(6, false, '落とす(板が3枚来る)', place('line', 0, 0)); await drop(11, false, '落とす', place('square', 0, 2)); await drop(14, false, 'そろえて消す', nearly)
      await drop(18.5, false, '落とす', ell); await hold(); t.game.receive(2); await drop(22, false, '落とす(板が2枚来る)', place('square', 0, 0)); await drop(26.5, false, '落とす', place('line', 2, 3)); await drop(30, false, 'そろえて消す', nearly)
      await drop(34.5, true, 'そっと置く', ell); await hold(); t.game.receive(3); await drop(38, false, '落とす(板が3枚来る)', place('square', 2, 0)); await drop(43, false, 'そろえて消す', nearly)
    }
    marks.push([24.8, '曲のつなぎ目']); if (24.8 + 24 < SEC) marks.push([48.8, '曲のつなぎ目'])
    await until(SEC + 0.4)
    const b64 = x => { const u = new Uint8Array(x.buffer); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s) }, at = v => +(v - zero / SR).toFixed(2)
    return { pcm: pcm.map(b64), 抜け: N - wrote, ずれ: slip, 記録: marks.sort((x, y) => x[0] - y[0]), 着地: seen.filter(q => q.id >= 0 && q.power > 0.06).map(q => [at(q.ctxSec), q.name, +q.power.toFixed(2)]), 溶ける音: a.melts.map(q => at(q.ctxSec)), 待機の音: a.idles.map(q => [at(q.ctxSec), q.name]) }
  }, { mode, SR, SEC })
  await b.close()
  const [fl, fr, ml, mr] = r.pcm.map(s => { const q = Buffer.from(s, 'base64'); return new Float32Array(q.buffer.slice(q.byteOffset, q.byteOffset + q.length)) }), add = (x, y) => x.map((v, i) => v + y[i]), L = add(fl, ml), R = add(fr, mr)
  // 曲が鳴り出したあとに、1ブロックまるごとの無音があれば、書き取りの失敗か、曲の途切れ
  r.穴 = []; for (let i = SR; i < ml.length; i += 128) if (ml.subarray(i, i + 128).every(v => v === 0)) r.穴.push(+(i / SR).toFixed(3))
  const peak = (...c) => { let m = 0; for (const x of c) for (const v of x) m = Math.max(m, Math.abs(v)); return +m.toFixed(3) }
  delete r.pcm; r.山 = { 合わせて: peak(L, R), 効果音: peak(fl, fr), 曲: peak(ml, mr) }
  const name = join(out, mode === 'solo' ? 'solo-jelly-cafe' : 'duel-prism-rally')
  wav(`${name}.wav`, L, R)
  if (process.env.STEMS) { wav(`${name}-fx.wav`, fl, fr); wav(`${name}-song.wav`, ml, mr) }
  writeFileSync(`${name}.json`, JSON.stringify(r, null, 1))
  console.log(name, JSON.stringify(r.山), `抜け ${r.抜け} ずれ ${r.ずれ} 穴 ${r.穴.length}`, `着地 ${r.着地.length} 溶ける音 ${r.溶ける音.length} 待機の音 ${r.待機の音.length}`)
  if (r.抜け || r.ずれ || r.穴.length) { console.error('書き取りに抜けかずれがある'); process.exitCode = 1 }
}
await Promise.all((which ? [which] : ['solo', 'duel']).map(record))
