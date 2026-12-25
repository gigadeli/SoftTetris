// 消える層を撮る。npm run dev を動かしてから:
//   node scripts/melt.mjs stills 出力先の頭 [場面=sample] [視点=front|side|top] [画質=high]  … 消去の開始から 0/150/300/450/600 ms
//   node scripts/melt.mjs video  出力先.webm [場面,場面,…]                                … 実時間の画面と、ゲームが出している音
//   LATENCY=100 を付けると、出力が100 ms遅れる端末とみなし、本番の先読み予約を通した音をその遅れで録る(画と音の合い方の確認用)
import { chromium } from 'playwright-core'
import { readFileSync, writeFileSync } from 'node:fs'
const [mode = 'stills', out = 'melt-', scenes = 'sample', eye = 'front', quality = 'high', list = '0,150,300,450,600'] = process.argv.slice(2)
const url = process.env.URL ?? 'http://localhost:5178/'
const cases = JSON.parse(readFileSync(new URL('../handoff/cases.json', import.meta.url), 'utf8')).drops
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu', '--autoplay-policy=no-user-gesture-required'] })
const p = await b.newPage({ viewport: { width: +(process.env.W ?? 1200), height: +(process.env.H ?? 900) } })
p.on('pageerror', e => { console.error(e.message); process.exitCode = 1 })
p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log(m.type(), m.text().slice(0, 400)) })
await p.addInitScript(q => localStorage.setItem('toron.v1', JSON.stringify({ quality: q })), quality)
await p.goto(url + '?lab&seed=4')
await p.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 })
await p.evaluate(() => { document.getElementById('lab')?.remove() })

await p.evaluate(cases => {
  const t = window.toron
  /** 見本: 赤に沈む水色で2段目がそろう。右手前と左に穴、上には水色の腕と紫が残る */
  const sample = {
    blobs: [
      [[[1, 0, 3], [2, 0, 3]], 1], [[[0, 0, 3]], 3], [[[1, 0, 2], [2, 0, 2]], 5], [[[3, 0, 2], [3, 0, 1]], 2], [[[0, 0, 1], [1, 0, 1], [2, 0, 1]], 4], [[[0, 0, 0], [1, 0, 0]], 3], [[[2, 0, 0], [3, 0, 0]], 1],
      [[[2, 1, 3], [3, 1, 3], [3, 1, 2]], 3], [[[0, 1, 3], [0, 1, 2]], 2], [[[1, 1, 2], [2, 1, 2]], 1], [[[3, 1, 1], [3, 2, 1]], 4], [[[0, 1, 1], [1, 1, 1], [0, 1, 0]], 5], [[[2, 1, 1]], 2], [[[1, 1, 0], [2, 1, 0], [3, 1, 0]], 3],
    ],
    shape: 'elbow', goal: [[1, 1, 3], [1, 2, 3], [2, 2, 3]],
  }
  const of = c => {
    const blobs = []
    c.layers.forEach((L, y) => L.forEach((row, z) => { for (let x = 0; x < 4; x++) if (row[x] === '#') {
      const cells = [[x, y, z]]; if (row[x + 1] === '#') cells.push([++x, y, z])
      blobs.push([cells, blobs.length % 6])
    } }))
    return { blobs, shape: c.shape, goal: c.local.map(v => [v[0] + c.originXZ[0], v[1] + c.expected.landingY, v[2] + c.originXZ[1]]) }
  }
  const all = { sample, ...Object.fromEntries(cases.map(c => [c.id, of(c)])) }
  const key = a => a.map(v => v.join()).sort().join(' ')
  window.setup = async (name, eye = 'front') => {
    const { ROTATIONS } = window.shapes ??= await import('/src/game/shapes.ts').catch(() => ({ ROTATIONS: null }))
    const c = all[name]
    t.startGame(3)
    const g = t.game, st = t.stage
    for (const [cells, color] of c.blobs) { const q = g.board.add(cells, color); st.place(q.id, q.cells, q.color) }
    const back = g.drain(), goal = key(c.goal)
    find: for (const mat of ROTATIONS) for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) {
      g.hold(c.shape, 0, { mat, x, z }); const last = g.drain(), q = g.target()
      if (q && key(q.cells) === goal) { g.drain = () => { delete g.drain; return [...back, ...last] }; break find }
    }
    const rig = t.view.rig, high = Math.max(...c.blobs.flatMap(q => q[0]).concat(c.goal).map(v => v[1])) + 1
    rig.frameTop = high + (window.wide ?? 0.5); rig.frameLow = -0.35; rig.frameHalf = 2.2
    window.frameHeld = () => { rig.frameTop = high + (window.wide ?? 0.5) }
    const guides = t.guides
    if (window.fixed) t.guides = function () { guides.call(this); window.frameHeld() }
    rig.top = eye === 'top'
    if (eye === 'side') { rig.base = 0; window.low = true }
    rig.snap()
  }
}, cases)

if (mode === 'stills') {
  await p.evaluate(() => { window.fixed = true })
  for (const id of ['hud', 'dock', 'toybar']) await p.evaluate(id => { document.getElementById(id).style.visibility = 'hidden' }, id)
  await p.evaluate(async ([name, eye]) => {
    const t = window.toron
    t.speed = 0; t.acc = 0.99 / 120
    // 見た目だけの時計も手で進め、撮影の待ち時間が画に混ざらないようにする
    const draw = t.view.render.bind(t.view)
    t.view.render = (_, a) => draw(0, a)
    window.go = n => { for (let i = 0; i < n; i++) { t.advance(); draw(1 / 120, 0.99) } }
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
