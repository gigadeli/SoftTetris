// 触れ続けたときの融け合いと、離れるところを撮る。npm run dev を動かしてから:
//   node scripts/knead.mjs stills 出力先の頭 [場面=pair,same,side,three,apart] [秒=0,0.5,2,5,10] [front|top] [画質]
//   node scripts/knead.mjs part   出力先の頭 [part|melt] [なじませる秒=8] [front|top] [刻み=0,24,40,46,48,52,60,90] … 刻みは消去の開始から(1/60秒)
//   node scripts/knead.mjs film   出力先.webm … 落として10秒なじませ、続けて、なじんだ面が離れるところを、実時間で音ごと録る。つなぎも早回しもしない
import { writeFileSync } from 'node:fs'
import { hush, open } from './scenes.mjs'
const [mode = 'stills', out = 'knead-', kinds = mode === 'part' ? 'part' : 'pair,same,side,three,apart', list = mode === 'part' ? '8' : '0,0.5,2,5,10', eye = 'front', last] = process.argv.slice(2)
const film = mode === 'film', { b, p } = await open({ width: film ? 1200 : 640, height: film ? 900 : 560, dpr: film ? 1 : 1.5, quality: mode === 'stills' ? (last ?? 'high') : 'high', args: film ? ['--auto-accept-this-tab-capture'] : [] })
await hush(p)
await p.evaluate(async () => { window.Knead = (await import('/src/app/knead.ts')).Knead })
const shot = async name => { await p.waitForTimeout(60); await p.screenshot({ path: `${out}${name}.png` }) }

if (mode === 'stills') {
  await p.evaluate(() => window.byHand())
  for (const kind of kinds.split(',')) for (const sec of list.split(',')) {
    // 時刻を決めてから、止めたまま形と色だけを追いつかせる
    await p.evaluate(([kind, sec, eye]) => {
      const t = window.toron, k = new window.Knead(t, kind), r = t.view.rig; k.age(+sec); r.top = eye === 'top'; r.snap()
      for (let i = 0; i < 90; i++) t.view.render(1 / 60, 1)
      window.go(sec === '0' ? 1 : 40)
    }, [kind, sec, eye])
    await shot(`${kind}-${eye}-${sec}`)
  }
} else if (mode === 'part') {
  await p.evaluate(([kind, sec, eye]) => {
    window.byHand()
    const t = window.toron, k = new window.Knead(t, kind), r = t.view.rig; k.age(+sec)
    r.top = eye === 'top'; if (kind === 'part') { r.frameHalf = 1.15; r.frameLow = 0.7; r.frameTop = 3.5; r.frameX = 2; r.frameZ = 2.4 } r.snap(); window.go(60)
    let on = false; const h = t.stage.handle.bind(t.stage); t.stage.handle = (e, g) => { on ||= e.type === 'clear'; h(e, g) }
    k.melt(); for (let i = 0; i < 400 && !on; i++) window.go(1)
  }, [kinds, list, eye])
  let at = 0
  for (const n of (last ?? '0,24,40,46,48,52,60,90').split(',').map(Number)) { await p.evaluate(n => window.go(n), (n - at) * 2); at = n; await shot(`${kinds}-${eye}-${String(n).padStart(3, '0')}`) }
} else {
  await p.evaluate(async ([w, h]) => {
    const t = window.toron, a = t.audio
    await a.start()
    const tap = a.ctx.createMediaStreamDestination(); a.master.connect(tap)
    a.leadSec = () => 0   // 録画に端末の出力遅れは乗らない
    t.show('toy'); t.toy.setup('normal'); t.view.rig.snap()
    for (const id of ['hud', 'dock', 'toybar']) { const e = document.getElementById(id); if (e) e.style.visibility = 'hidden' }   // 場所は残す。消すと構図の計算が変わる
    const s = await navigator.mediaDevices.getDisplayMedia({ preferCurrentTab: true, audio: false, video: { frameRate: 60, width: w, height: h } })
    s.addTrack(tap.stream.getAudioTracks()[0])
    const parts = [], rec = new MediaRecorder(s, { mimeType: 'video/webm;codecs=vp9,opus', videoBitsPerSecond: 26e6, audioBitsPerSecond: 256e3 })
    rec.ondataavailable = e => parts.push(e.data)
    window.cut = () => new Promise(done => { rec.onstop = async () => { const u = new Uint8Array(await new Blob(parts).arrayBuffer()); let x = ''; for (let i = 0; i < u.length; i += 32768) x += String.fromCharCode(...u.subarray(i, i + 32768)); done(btoa(x)) }; rec.stop() })
    rec.start(); t.frameTimes.length = 0
  }, [1200, 900])
  await p.waitForTimeout(900); await p.evaluate(() => window.toron.toy.drop()); await p.waitForTimeout(11000)
  await p.evaluate(() => { const t = window.toron, k = (window.k = new window.Knead(t, 'part')), r = t.view.rig; k.age(8); r.frameHalf = 1.6; r.frameLow = -0.1; r.frameTop = 4; r.snap() })
  await p.waitForTimeout(1200); await p.evaluate(() => window.k.melt()); await p.waitForTimeout(5000)
  const f = await p.evaluate(() => { const q = window.toron.frameTimes.slice(1).sort((a, b) => a - b); return { 枚数: q.length, 中央値: q[q.length >> 1], 間隔99: q[Math.floor(q.length * 0.99)], 最大: q.at(-1), 音: [...window.toron.audio.stats.map(s => s.name), ...window.toron.audio.fines.map(s => s.name)] } })
  writeFileSync(out, Buffer.from(await p.evaluate(() => window.cut()), 'base64')); console.log(JSON.stringify(f))
}
await b.close()
