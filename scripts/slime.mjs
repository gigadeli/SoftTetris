// 液体になる過程と、消えた後の余韻を撮る。npm run dev を動かしてから:
//   node scripts/slime.mjs land  出力先の頭 [normal|low|corner|floor] [画質]           … 着地の 直前/接触/最大圧縮/戻り/静止
//   node scripts/slime.mjs clear 出力先の頭 [場面=sample] [front|side|top] [画質] [時刻] … 時刻は消去の開始からの ms。r を付けると、上の塊を放してからの ms
//   node scripts/slime.mjs film 出力先.webm sample|next|mouse|phone … 画面のボタンや指の動きも含めて、実時間で音ごと録る。つなぎも早回しもしない
//     sample: 見本の一手を、最後の液が消えるまで  next: 連鎖の後、残液の上で次のピースを動かして落とす  mouse・phone: 操作の例(指は端末の入力を模したもの)
//   URL=http://localhost:5179/ を付けると、別の版を同じ条件で撮る
import { writeFileSync } from 'node:fs'
import { hush, open } from './scenes.mjs'
const [mode = 'clear', out = 'slime-', scene = mode === 'land' ? 'normal' : 'sample', a3 = 'front', a4 = 'high', list = '0,150,300,450,r1000,r3000,r5000,r6500'] = process.argv.slice(2)
if (mode === 'film') { await film(process.argv[3] ?? 'slime.webm', process.argv[4] ?? 'sample'); process.exit() }
const quality = mode === 'land' ? (a3 === 'front' ? 'high' : a3) : a4
const { b, p } = await open({ width: +(process.env.W ?? 1200), height: +(process.env.H ?? 900), quality })
await hush(p)
const shot = async name => { await p.waitForTimeout(100); await p.screenshot({ path: `${out}${name}.png` }) }

if (mode === 'land') {
  await p.evaluate(kind => {
    const t = window.toron
    t.show('toy'); window.byHand(); t.toy.setup(kind); window.go(90)
    window.press = () => Math.max(0, ...[...t.stage.world.bodies.values()].map(b => b.press))
    t.toy.drop()
    let hit = false
    const old = t.onContacts; t.onContacts = c => { hit ||= c.some(q => q.phase === 'begin' && q.approach > 0.8) }
    for (let i = 0; i < 400 && !hit; i++) window.go(1)
    t.onContacts = old
  }, scene)
  let at = 1
  // 接触の始まりからの120 Hz刻み。最大圧縮と戻りは見本の実測に合わせた固定の時刻で、版の間でそろえる
  for (const [name, step] of [['1contact', 1], ['2press', 8], ['3rebound', 20], ['4settle', 40], ['5rest', 170]]) {
    await p.evaluate(n => window.go(n), step - at); at = step
    await shot(name)
  }
} else {
  await p.evaluate(async ([name, eye]) => {
    const t = window.toron
    window.fixed = true; window.byHand()
    await window.setup(name, eye)
    window.go(160)
    t.game.supply = () => { t.game.phase = 'idle' }
    t.game.release(false)
    for (let i = 0; i < 400 && t.game.phase !== 'squeeze'; i++) window.go(1)
  }, [scene, a3])
  let at = 0
  for (const q of list.split(',')) {
    const n = Math.round((q[0] === 'r' ? 450 + +q.slice(1) : +q) * 0.12)
    await p.evaluate(n => window.go(n), n - at); at = n
    await shot(q[0] === 'r' ? 'r' + q.slice(1) : q.padStart(3, '0'))
  }
}
await b.close()

async function film(out, what) {
  const phone = what === 'phone', size = phone ? [390, 844] : what === 'sample' ? [1200, 900] : [1280, 800], dpr = phone ? 2 : 1, real = phone || what === 'mouse'
  const { b, p } = await open({ width: size[0], height: size[1], dpr, touch: phone, lab: real ? null : true, args: ['--auto-accept-this-tab-capture'] })
  const wait = ms => p.waitForTimeout(ms), hold = () => p.waitForFunction(() => window.toron.game.phase === 'hold', null, { timeout: 9000 })
  const dry = () => p.waitForFunction(() => !window.toron.view.residue.busy, null, { timeout: 20000 })
  if (real) await p.evaluate(() => { const { startGame } = window.toron; window.toron.startGame = function (seed = 11) { startGame.call(this, seed) } })   // 撮り直しても同じ順番で出る
  // 録画には写らないので、カーソルと指の位置を描き足す
  await p.evaluate(phone => {
    const m = document.createElement('div')
    m.style.cssText = `position:fixed;left:0;top:0;z-index:99;pointer-events:none;opacity:0;transition:opacity .15s;${phone ? 'width:46px;height:46px;margin:-23px;border-radius:50%;background:rgba(70,50,110,.28);border:2px solid rgba(255,255,255,.85);box-sizing:border-box' : ''}`
    if (!phone) m.innerHTML = '<svg width="26" height="30" viewBox="0 0 26 30"><path d="M3 2v21l5.4-4.6 3.5 8 4-1.8-3.5-7.8 7.1-.6z" fill="#fff" stroke="#3a2856" stroke-width="1.8" stroke-linejoin="round"/></svg>'
    document.body.append(m)
    const at = e => { m.style.transform = `translate(${e.clientX}px,${e.clientY}px)` }
    addEventListener('pointermove', e => { at(e); if (!phone) m.style.opacity = 1 }, true)
    addEventListener('pointerdown', e => { at(e); m.style.opacity = 1; if (!phone) m.firstChild.style.transform = 'scale(.84)' }, true)
    for (const t of ['pointerup', 'pointercancel']) addEventListener(t, () => { if (phone) m.style.opacity = 0; else m.firstChild.style.transform = '' }, true)
  }, phone)
  if (!real) await p.evaluate(async ([n, wide]) => { window.wide = wide; window.fixed = n === 'sample'; await window.setup(n === 'sample' ? n : 'cascade', 'front', { frame: n === 'sample' }) }, [what, 1.5])
  if (what === 'sample') {
    await hush(p); await p.addStyleTag({ content: '#hud{display:none!important}' })
    // 着地と液が大きく写るように寄る。持っている姿も上に入れる
    await p.evaluate(() => { const r = window.toron.view.rig, keep = () => { r.pad.bottom = r.pad.top = 0; r.frameTop = 3.7; r.frameLow = -0.4; r.frameHalf = 1.9 }; window.frameHeld = keep; window.closeup = () => { keep(); r.snap() }; keep() })
  }
  await p.evaluate(async ([w, h]) => {
    const t = window.toron, a = t.audio
    await a.start()
    const tap = a.ctx.createMediaStreamDestination(); a.master.connect(tap)
    a.leadSec = () => 0   // 録画に端末の出力遅れは乗らないので、先回りの分だけ音が早くならないようにする
    const s = await navigator.mediaDevices.getDisplayMedia({ preferCurrentTab: true, audio: false, video: { frameRate: 60, width: w, height: h } })
    s.addTrack(tap.stream.getAudioTracks()[0])
    const parts = [], rec = new MediaRecorder(s, { mimeType: 'video/webm;codecs=vp9,opus', videoBitsPerSecond: 26e6, audioBitsPerSecond: 256e3 })
    rec.ondataavailable = e => parts.push(e.data)
    window.cut = () => new Promise(done => { rec.onstop = async () => { const u = new Uint8Array(await new Blob(parts).arrayBuffer()); let x = ''; for (let i = 0; i < u.length; i += 32768) x += String.fromCharCode(...u.subarray(i, i + 32768)); done(btoa(x)) }; rec.stop() })
    rec.start(); window.closeup?.(); t.frameTimes.length = 0
  }, size.map(v => v * dpr))
  const cdp = phone ? await p.context().newCDPSession(p) : null, send = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
  const soft = t => t * t * (3 - 2 * t)
  let mx = size[0] * 0.62, my = size[1] * 0.62
  const go = async (x, y, ms = 420) => { const x0 = mx, y0 = my, n = Math.round(ms / 16); for (let i = 1; i <= n; i++) { const k = soft(i / n); await p.mouse.move(x0 + (x - x0) * k, y0 + (y - y0) * k); await wait(12) } mx = x; my = y }
  const drag = async ([x0, y0], [x1, y1], ms = 650) => {
    if (!phone) { await go(x0, y0); await p.mouse.down(); await wait(90); await go(x1, y1, ms); await wait(120); await p.mouse.up(); return }
    await send('touchStart', x0, y0); await wait(80)
    const n = Math.round(ms / 16); for (let i = 1; i <= n; i++) { const k = soft(i / n); await send('touchMove', x0 + (x1 - x0) * k, y0 + (y1 - y0) * k); await wait(12) }
    await wait(120); await send('touchEnd')
  }
  const push = async q => {
    const r = await p.locator(q).boundingBox(), x = r.x + r.width / 2, y = r.y + r.height / 2
    if (phone) { await send('touchStart', x, y); await wait(90); await send('touchEnd') } else { await go(x, y); await p.mouse.down(); await wait(80); await p.mouse.up() }
  }
  const spot = (x, z, y = 0) => p.evaluate(([x, z, y]) => { const c = window.toron.view.rig.cam, v = c.position.clone().set(x, y, z).project(c); return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight] }, [x, z, y])
  const act = k => push(`[data-do=${k}]`)

  if (what === 'sample') {
    await wait(1200)
    await p.evaluate(() => { const g = window.toron.game; g.release(false); const enter = setInterval(() => { if (g.phase !== 'hold') { g.supply = () => { g.phase = 'idle' }; clearInterval(enter) } }, 5) })
    await p.waitForFunction(() => window.toron.view.residue.busy, null, { timeout: 9000 }); await dry(); await wait(1000)
  } else if (what === 'next') {
    await wait(700); await act('drop')
    await p.waitForFunction(() => window.toron.game.bestChain === 2, null, { timeout: 9000 })
    const [x, y] = await spot(2.2, 2.2); if (!phone) await go(x, y, 300)
    await hold(); await drag([x, y], await spot(1.4, 1.6), 420); await act('drop')
    await wait(400); await hold()
    await act('spin'); await drag(await spot(2, 2.4), await spot(3, 2.6), 480); await wait(150); await act('gentle')
    await wait(500); await hold(); await dry(); await wait(900)
  } else {
    const [W, H] = size, low = phone ? 645 : 640
    await wait(900); await push('#play'); await hold(); await wait(700)
    await drag(await spot(2, 2), await spot(0.8, 3)); await wait(250)
    await act('spin'); await wait(350); await act('tilt'); await wait(400); await act('drop'); await wait(700); await hold(); await wait(350)
    // 空いた列を一押しして、そこへ移す
    const [x, y] = await spot(3.5, 1.5)
    if (phone) { await send('touchStart', x, y); await wait(70); await send('touchEnd') } else { await go(x, y); await p.mouse.down(); await wait(70); await p.mouse.up() }
    await wait(500); await act('roll'); await wait(350); await act('gentle'); await wait(900); await hold(); await wait(300)
    // 箱の外を払って見る向きを変え、続けて落とす
    await drag([W * 0.16, low], [W * 0.16 + 130, low], 450); await wait(900)
    await drag(await spot(2, 2), await spot(2, 3.4)); await act('drop'); await wait(1500)
  }
  const data = await p.evaluate(() => window.cut()), f = await p.evaluate(() => { const all = window.toron.frameTimes.slice(1), f = all.slice().sort((a, b) => a - b); let at = 0; const late = all.map(d => [at += d, d]).filter(q => q[1] > 25).map(q => `${(q[0] / 1000).toFixed(2)}秒に${q[1].toFixed(0)}`); return `${late.length ? `25ms超 ${late.join('、')} / ` : ''}${f.length}枚 中央${f[f.length >> 1].toFixed(1)} 95%${f[Math.floor(f.length * .95)].toFixed(1)} 最長${f.at(-1).toFixed(0)}ms` })
  writeFileSync(out, Buffer.from(data, 'base64')); console.log(what, '録っている間の描画間隔', f)
  await b.close()
}
