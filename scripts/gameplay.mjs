// 得点・箱の壁・残液・二度押しの比較素材を作る。npm run dev を動かしてから:
//   node scripts/gameplay.mjs wall 出力先/          … 箱の壁を 0/25/50/100 で撮り比べる。OLD=http://localhost:5179/ に変更前の版を渡すと、100が変更前と、0が壁なしの基準と一致するかも画素で確かめる
//   node scripts/gameplay.mjs score 出力先/         … 得点例の画面、一時停止、結果の画面
//   node scripts/gameplay.mjs residue 出力先.webm 場面 … 残液を実時間で録る(場面は sample・two-at-once・cascade・rear-corner)。URL= で版を替える
//   node scripts/gameplay.mjs still 出力先の頭 場面   … 残液を、放してからの同じ時刻で撮る
//   node scripts/gameplay.mjs hand 出力先.webm mouse|phone … 二度押しで落とす操作。指は端末の入力を模したもの
import { writeFileSync } from 'node:fs'
import { hush, open } from './scenes.mjs'
const [mode = 'wall', out = 'review/gameplay/', what = 'sample'] = process.argv.slice(2)

/** 残液の値を変更前にそろえる。壁だけを見比べるため */
const OLD_LIQUID = { tighten: 0.9, rippleSpeed: 2.6, thin: { visc: 9, drag: 9, rim: 0.105, over: 0.3 } }

/** 変更前の版から、壁の描画と、壁が台座へ落とす影・虹色を取り除いた基準 */
async function bare(p) {
  await p.route('**/render/glsl.ts*', async r => {
    const a = await r.fetch(), text = await a.text(), made = text.replace('1.0 - 0.10 * exp(-d * d * 60.0)', '1.0').replace('* 0.26 * front * patch_ * key', '* 0.0 * front * patch_ * key')
    if (made.length === text.length) throw new Error('基準を作れない')
    await r.fulfill({ response: a, body: made })
  })
}

async function wall() {
  const views = { 斜め: [0, false], 逆側: [2, false], 真上: [0, true] }, old = process.env.OLD, rows = []
  /** 一つの版で、全部の向きと濃さを撮る。残液が残っている場面まで同じ刻みで進める */
  const shoot = async (url, walls, how) => {
    const { b, p } = await open({ width: 900, height: 760, url, before: how === 'bare' ? bare : undefined }), pics = {}
    await p.addStyleTag({ content: 'body>:not(canvas){opacity:0!important}' })
    for (const scene of ['構え', '残液中']) {
      await p.evaluate(async ([liquid, wet]) => {
        const t = window.toron, { RESIDUE } = await import('/src/tuning.ts'); Object.assign(RESIDUE, liquid)
        window.wide = 3.2; window.fixed = true; window.byHand()
        // 画面の更新に合わせた繰り返しを止め、手で進めた分だけを描く。待った長さで画が変わらない
        window.requestAnimationFrame = () => 0; await new Promise(r => setTimeout(r, 80))
        performance.now = () => 1e6   // 1枚の持ち時間で区切る計算も、機械の速さで進む量が変わらないようにする
        await window.setup('sample', 'front'); window.go(160)
        if (wet) { t.game.supply = () => { t.game.phase = 'idle' }; t.game.release(false); for (let i = 0; i < 400 && t.game.phase !== 'squeeze'; i++) window.go(1); window.go(54 + 120) }
        window.hold = t.advance; t.advance = () => {}; window.look = (turn, top, w) => { const v = t.view; v.rig.turn = turn; v.rig.top = top; v.rig.snap(); if ('wall' in v) v.wall = w; t.guides(); window.frameHeld(); v.rig.snap(); window.go(40) }; window.thaw = () => { t.advance = window.hold }
      }, [OLD_LIQUID, scene === '残液中'])
      for (const [name, [turn, top]] of Object.entries(views)) for (const w of walls) {
        await p.evaluate(([how, turn, top, w]) => { if (how === 'bare') window.toron.view.caseScene.visible = false; window.look(turn, top, w / 100) }, [how, turn, top, w])
        await p.waitForTimeout(60); pics[`${scene}-${name}-${w}`] = await p.screenshot()
      }
      await p.evaluate(() => window.thaw())
    }
    return { b, p, pics }
  }
  // 予告や陰りは描いた回数だけ進むので、どの版も同じ順で同じ枚数を撮り、要る画だけを比べる
  const steps = [0, 25, 50, 100], now = await shoot(undefined, steps)
  for (const scene of ['構え', '残液中']) for (const name of Object.keys(views)) {
    const list = [0, 25, 50, 100].map(w => [`${w}`, now.pics[`${scene}-${name}-${w}`].toString('base64')])
    writeFileSync(`${out}wall-${scene}-${name}.jpg`, await sheet(now.b, list, 900, 760))
  }
  if (old) {
    const [before, none] = [await shoot(old, steps), await shoot(old, steps, 'bare')]
    for (const k of Object.keys(before.pics).filter(k => k.endsWith('-100'))) rows.push([`100 と変更前 ${k}`, await differ(now.p, now.pics[k], before.pics[k])])
    for (const k of Object.keys(none.pics).filter(k => k.endsWith('-0'))) rows.push([`0 と壁なしの基準 ${k}`, await differ(now.p, now.pics[k], none.pics[k])])
    // 比べ方そのものが、壁の有無を見分けられること
    rows.push(['参考: 0 と 100', await differ(now.p, now.pics['構え-斜め-0'], now.pics['構え-斜め-100'])])
    if (rows.at(-1)[1].n < 20000) throw new Error('壁の有無が画に出ていない。比べ方が壊れている')
    for (const [k, d] of rows) console.log(k, `違う画素 ${d.n} 最大の差 ${d.max}/255`)
    writeFileSync(`${out}wall-diff.json`, JSON.stringify(Object.fromEntries(rows), null, 1))
    await before.b.close(); await none.b.close()
  }
  await now.b.close()
}
/** 見出しを付けて横に並べる */
async function sheet(b, list, w, h) {
  const p = await b.newPage({ viewport: { width: list.length * w, height: h } })
  await p.setContent(`<style>*{margin:0}body{display:flex;font:600 30px sans-serif;color:#3a2856}div{position:relative;width:${w}px}b{position:absolute;left:24px;top:18px}</style>${list.map(([t, d]) => `<div><img src="data:image/png;base64,${d}" width=${w}><b>${t}</b></div>`).join('')}`)
  await p.waitForFunction(() => [...document.images].every(i => i.complete)); const s = await p.screenshot({ type: 'jpeg', quality: 90 }); await p.close(); return s
}
const differ = (p, a, b) => p.evaluate(async ([a, b]) => {
  const read = async s => { const i = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob()), c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data }
  const [x, y] = [await read(a), await read(b)]; let n = 0, max = 0
  for (let i = 0; i < x.length; i += 4) { const d = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2])); if (d) n++; max = Math.max(max, d) }
  return { n, max }
}, [a.toString('base64'), b.toString('base64')])

async function score() {
  for (const [name, w, h, touch] of [['pc', 1280, 800, false], ['phone', 390, 844, true]]) {
    const { b, p } = await open({ width: w, height: h, touch, dpr: touch ? 2 : 1, lab: null }), shot = q => p.screenshot({ path: `${out}score-${name}-${q}.jpg`, type: 'jpeg', quality: 90 })
    // 自己ベストのある所から始める
    await p.evaluate(() => { Object.assign(window.toron.saved, { bestScore: 480, bestCleared: 3, bestChain: 2, guided: true }) })
    await p.evaluate(() => window.toron.startGame()); await p.waitForFunction(() => window.toron.game.phase === 'hold'); await p.keyboard.press('Space')
    await p.waitForFunction(() => window.toron.game.score === 10 && window.toron.game.phase === 'hold'); await p.waitForTimeout(400); await shot('1置いて10点')
    const board = [['.###', '####', '####', '####'], ['####', '####', '####', '###.'], ['####', '####', '####', '###.'], ['#...', '....', '....', '....']]
    await p.evaluate(async layers => {
      const t = window.toron, { ROTATIONS } = await import('/src/game/shapes.ts'); t.startGame(); const g = t.game
      layers.forEach((L, y) => L.forEach((row, z) => { for (let x = 0; x < 4; x++) if (row[x] === '#') { const c = [[x, y, z]]; if (row[x + 1] === '#') c.push([++x, y, z]); const q = g.board.add(c, (x + z + y) % 6); t.stage.place(q.id, q.cells, q.color) } }))
      const back = g.drain()
      find: for (const mat of ROTATIONS) { g.hold('bar', 0, { mat, x: 3, z: 3 }); const last = g.drain(), c = g.target()?.cells; if (c && c.every(v => v[0] === 3 && v[2] === 3)) { g.drain = () => { delete g.drain; return [...back, ...last] }; break find } }
    }, board)
    await p.waitForTimeout(700); await shot('2そろう前')
    await p.keyboard.press('Space')
    await p.waitForFunction(() => window.toron.game.score === 410); await p.waitForTimeout(250); await shot('3同時2面で410点')
    await p.waitForFunction(() => window.toron.game.score === 610); await p.waitForTimeout(250); await shot('4連鎖で610点')
    await p.waitForFunction(() => window.toron.game.phase === 'hold'); await p.keyboard.press('Escape'); await p.waitForTimeout(500); await shot('5一時停止')
    await p.keyboard.press('Escape'); await p.evaluate(() => window.toron.finish()); await p.waitForTimeout(1200); await shot('6結果')
    await b.close()
  }
}

async function still() {
  const { b, p } = await open({ width: 1000, height: 760 })
  await hush(p)
  await p.evaluate(async name => {
    const t = window.toron; window.fixed = true; window.byHand(); await window.setup(name, 'front'); window.go(160)
    t.game.supply = () => { t.game.phase = 'idle' }; t.game.release(false)
    for (let i = 0; i < 400 && t.game.phase !== 'squeeze'; i++) window.go(1)
  }, what)
  let at = 0
  // 消去の開始からのtick(27で放し、29で残液へ替わる)と、放してからの秒
  for (const [name, tick] of [['27t', 27], ['28t', 28], ['29t', 29], ['30t', 30], ...[0.25, 1, 3, 5, 6.1].map(s => [`${s}s`, 27 + s * 60])]) {
    await p.evaluate(n => window.go(n), Math.round(tick * 2) - at); at = Math.round(tick * 2); await p.waitForTimeout(80); await p.screenshot({ path: `${out}${name}.png` })
  }
  await b.close()
}

/** 画面を、つながず早回しもせずに録る */
async function record(p, w, h, sound = true) {
  await p.evaluate(async ([w, h, sound]) => {
    const t = window.toron, a = t.audio; await a.start(); a.leadSec = () => 0
    const s = await navigator.mediaDevices.getDisplayMedia({ preferCurrentTab: true, audio: false, video: { frameRate: 60, width: w, height: h } })
    if (sound) { const tap = a.ctx.createMediaStreamDestination(); a.master.connect(tap); s.addTrack(tap.stream.getAudioTracks()[0]) }
    const parts = [], rec = new MediaRecorder(s, { mimeType: 'video/webm;codecs=vp9,opus', videoBitsPerSecond: 14e6 })
    rec.ondataavailable = e => parts.push(e.data)
    window.cut = () => new Promise(done => { rec.onstop = async () => { const u = new Uint8Array(await new Blob(parts).arrayBuffer()); let x = ''; for (let i = 0; i < u.length; i += 32768) x += String.fromCharCode(...u.subarray(i, i + 32768)); done(btoa(x)) }; rec.stop() })
    rec.start(); t.frameTimes.length = 0
  }, [w, h, sound])
}
async function finish(p, b) {
  writeFileSync(out, Buffer.from(await p.evaluate(() => window.cut()), 'base64'))
  console.log(mode, what, await p.evaluate(() => { const all = window.toron.frameTimes.slice(1), f = all.slice().sort((a, b) => a - b); let at = 0; const late = all.map(d => [at += d, d]).filter(q => q[1] > 25).map(q => `${(q[0] / 1000).toFixed(2)}秒に${q[1].toFixed(0)}ms`); return `${late.length ? `25ms超 ${late.join('、')} / ` : ''}${f.length}枚 間隔 中央${f[f.length >> 1].toFixed(1)} 95%${f[Math.floor(f.length * .95)].toFixed(1)} 最長${f.at(-1).toFixed(0)}ms` }))
  await b.close()
}

async function residue() {
  const { b, p } = await open({ width: 960, height: 720, args: ['--auto-accept-this-tab-capture'] })
  await hush(p); await p.evaluate(async name => { window.fixed = true; window.wide = 1.2; await window.setup(name, 'front') }, what)
  await record(p, 960, 720); await p.waitForTimeout(900)
  await p.evaluate(() => { const g = window.toron.game; g.release(false); const k = setInterval(() => { if (g.phase !== 'hold') { g.supply = () => { g.phase = 'idle' }; clearInterval(k) } }, 5) })
  await p.waitForFunction(() => window.toron.view.residue.busy, null, { timeout: 9000 }); await p.waitForFunction(() => !window.toron.view.residue.busy, null, { timeout: 20000 }); await p.waitForTimeout(600)
  await finish(p, b)
}

async function hand() {
  const phone = what === 'phone', [w, h] = phone ? [390, 844] : [1280, 800], dpr = phone ? 2 : 1
  const { b, p } = await open({ width: w, height: h, dpr, touch: phone, lab: null, args: ['--auto-accept-this-tab-capture'] }), wait = ms => p.waitForTimeout(ms)
  await p.evaluate(() => { const { startGame } = window.toron; window.toron.startGame = function (s = 11) { startGame.call(this, s) } })
  // 録画に写らないカーソルと指を描き足す
  await p.evaluate(phone => {
    const m = document.createElement('div'), css = 'position:fixed;left:0;top:0;z-index:99;pointer-events:none;'
    m.style.cssText = css + (phone ? 'opacity:0;width:46px;height:46px;margin:-23px;border-radius:50%;background:rgba(70,50,110,.28);border:2px solid #fff;box-sizing:border-box' : '')
    if (!phone) m.innerHTML = '<svg width="26" height="30" viewBox="0 0 26 30"><path d="M3 2v21l5.4-4.6 3.5 8 4-1.8-3.5-7.8 7.1-.6z" fill="#fff" stroke="#3a2856" stroke-width="1.8" stroke-linejoin="round"/></svg>'
    document.body.append(m)
    const at = e => { m.style.transform = `translate(${e.clientX}px,${e.clientY}px)` }
    addEventListener('pointermove', at, true)
    addEventListener('pointerdown', e => { at(e); m.style.opacity = 1; const r = document.createElement('div'); r.style.cssText = `${css}width:44px;height:44px;margin:-22px;border-radius:50%;border:3px solid rgba(90,60,150,.7);box-sizing:border-box;left:${e.clientX}px;top:${e.clientY}px`; document.body.append(r); r.animate([{ transform: 'scale(.4)', opacity: 1 }, { transform: 'scale(1.5)', opacity: 0 }], 420).onfinish = () => r.remove() }, true)
    for (const t of ['pointerup', 'pointercancel']) addEventListener(t, () => { if (phone) m.style.opacity = 0 }, true)
  }, phone)
  const cdp = phone ? await p.context().newCDPSession(p) : null, send = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
  let mx = w * .7, my = h * .3
  const go = async ([x, y], ms = 380) => { if (phone) return; const x0 = mx, y0 = my, n = Math.round(ms / 16); for (let i = 1; i <= n; i++) { const t = i / n, k = t * t * (3 - 2 * t); await p.mouse.move(x0 + (x - x0) * k, y0 + (y - y0) * k); await wait(11) } mx = x; my = y }
  const tap = async ([x, y]) => { if (phone) { await send('touchStart', x, y); await wait(45); await send('touchEnd') } else { await p.mouse.down(); await wait(45); await p.mouse.up() } }
  const twice = async at => { await go(at); await wait(phone ? 0 : 350); await tap(at); await wait(80); await tap(at) }
  const drag = async ([x0, y0], [x1, y1]) => {
    await go([x0, y0]); await (phone ? send('touchStart', x0, y0) : p.mouse.down()); await wait(80)
    for (let i = 1; i <= 34; i++) { const t = i / 34, k = t * t * (3 - 2 * t), q = [x0 + (x1 - x0) * k, y0 + (y1 - y0) * k]; await (phone ? send('touchMove', ...q) : p.mouse.move(...q)); await wait(12) }
    mx = x1; my = y1; await wait(100); await (phone ? send('touchEnd') : p.mouse.up())
  }
  const push = async q => { const r = await p.locator(q).boundingBox(), at = [r.x + r.width / 2, r.y + r.height / 2]; await go(at); await tap(at) }
  /** その列のいちばん上の面の中心 */
  const spot = (x, z) => p.evaluate(([x, z]) => { const t = window.toron, c = t.view.rig.cam, v = c.position.clone().set(x + .5, t.game.board.heights()[z][x], z + .5).project(c); return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight] }, [x, z])
  const ready = async () => { await p.waitForFunction(() => window.toron.game.phase === 'hold' && !window.toron.game.isReleasing, null, { timeout: 9000 }); await wait(420) }
  await record(p, w * dpr, h * dpr); await wait(700)
  await push('#play'); await ready(); await wait(700)
  const at = await spot(0, 3); await go(at); await wait(300); await tap(at); await wait(900)      // 一度押すと、そこへ動くだけ
  await twice(await spot(0, 3)); await ready()                                                    // 同じ所を二度押すと落ちる
  await twice(await spot(3, 3)); await ready()
  await drag(await spot(2, 2), await spot(1, 0)); await wait(700)                                 // 引いて離しただけでは落ちない
  await push('[data-do=tilt]'); await wait(500); await twice(await spot(1, 0)); await ready()
  await drag([w * .1, h * .6], [w * .1 + (phone ? 150 : 170), h * .6]); await wait(900)           // 箱の外で、見る向きを変える
  await twice(await spot(3, 0)); await ready()
  // 壁を薄くして、同じように落とす
  await push('#pause'); await wait(700)
  const r = await p.locator('#wall').boundingBox(), y = r.y + r.height / 2; await drag([r.x + r.width - 8, y], [r.x + 2, y]); await wait(1100); await push('#resume'); await wait(600)
  await twice(await spot(0, 0)); await ready(); await wait(700)
  const n = await p.evaluate(() => [window.toron.game.drops, window.toron.game.score]); console.log('落とした数と得点', n.join())
  await finish(p, b)
}

await { wall, score, residue, still, hand }[mode]()
