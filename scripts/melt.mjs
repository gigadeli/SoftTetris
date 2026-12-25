// 消える層を撮る。npm run dev を動かしてから:
//   node scripts/melt.mjs stills 出力先の頭 [場面=sample] [視点=front|side|top] [画質=high]  … 消去の開始から 0/150/300/450/600 ms
//   node scripts/melt.mjs video  出力先.webm [場面,場面,…]                                … 実時間の画面と、ゲームが出している音
//   LATENCY=100 を付けると、出力が100 ms遅れる端末とみなし、本番の先読み予約を通した音をその遅れで録る(画と音の合い方の確認用)
import { writeFileSync } from 'node:fs'
import { hush, open } from './scenes.mjs'
const [mode = 'stills', out = 'melt-', scenes = 'sample', eye = 'front', quality = 'high', list = '0,150,300,450,600'] = process.argv.slice(2)
const { b, p } = await open({ width: +(process.env.W ?? 1200), height: +(process.env.H ?? 900), quality })

if (mode === 'stills') {
  await p.evaluate(() => { window.fixed = true })
  await hush(p)
  await p.evaluate(async ([name, eye]) => {
    const t = window.toron
    window.byHand()
    await window.setup(name, eye)
    window.go(160)
    t.game.release(false)
    for (let i = 0; i < 400 && t.game.phase !== 'squeeze'; i++) window.go(1)
  }, [scenes, eye])
  let at = 0
  for (const ms of list.split(',').map(Number)) {
    const n = Math.round(ms * 0.12)
    await p.evaluate(n => window.go(n), n - at); at = n
    await p.waitForTimeout(120)
    await p.screenshot({ path: `${out}${String(ms).padStart(3, '0')}.png` })
  }
} else {
  const { data, marks } = await p.evaluate(async ([names, late]) => {
    const t = window.toron, wait = ms => new Promise(r => setTimeout(r, ms))
    window.wide = 2.4; window.fixed = true
    await t.audio.start()
    const tap = t.audio.ctx.createMediaStreamDestination(), marks = [], handle = t.stage.handle.bind(t.stage)
    // 録画には端末の出力遅れが乗らない。遅れを与えないときは、先回りの分だけ音が早くならないよう0にする
    if (late) {
      const d = t.audio.ctx.createDelay(1); d.delayTime.value = late / 1000
      Object.defineProperty(t.audio, 'latencyMs', { get: () => late })
      t.audio.master.connect(d).connect(tap)
    } else { t.audio.leadSec = () => 0; t.audio.master.connect(tap) }
    t.stage.handle = (e, g) => { handle(e, g); if (e.type === 'clear') marks.push(t.audio.now) }
    await window.setup(names[0])
    const s = t.canvas.captureStream(60); s.addTrack(tap.stream.getAudioTracks()[0])
    const rec = new MediaRecorder(s, { mimeType: 'video/webm;codecs=vp9,opus', videoBitsPerSecond: 24e6, audioBitsPerSecond: 256e3 }), parts = []
    rec.ondataavailable = e => parts.push(e.data)
    rec.start()
    for (const n of names) {
      await window.setup(n); await wait(1100)
      t.game.release(false)
      const g = t.game
      while (g.phase === 'hold') await wait(5)
      while (!['supply', 'hold', 'over'].includes(g.phase)) await wait(10)
      g.supply = () => { g.phase = 'idle' }
      await wait(900)
    }
    await new Promise(r => { rec.onstop = r; rec.stop() })
    const u = new Uint8Array(await new Blob(parts).arrayBuffer())
    let x = ''; for (let i = 0; i < u.length; i += 32768) x += String.fromCharCode(...u.subarray(i, i + 32768))
    return { data: btoa(x), marks: t.audio.melts.filter(m => m.cut === undefined).map((m, i) => ({ 先に予約: Math.round((marks[i] - m.ctxSec) * 1000), 画に対する聞こえ始め: Math.round((m.ctxSec - marks[i]) * 1000 + late) })) }
  }, [scenes.split(','), +(process.env.LATENCY ?? 0)])
  console.log('溶ける音(ms)', JSON.stringify(marks))
  writeFileSync(out, Buffer.from(data, 'base64'))
}
await b.close()
