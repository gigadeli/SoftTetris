// 画面を通した確認。npm run dev と npm run room を動かしてから node scripts/e2e.mjs
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
const cases = JSON.parse(readFileSync(new URL('../handoff/cases.json', import.meta.url), 'utf8'))
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu', '--autoplay-policy=no-user-gesture-required'] })
let bad = 0
const ok = (name, v, note = '') => { if (!v) bad++; console.log(v ? '  ok ' : '  NG ', name, note) }
const open = async (opt, url = '') => {
  const x = await browser.newContext(opt), p = await x.newPage()
  p.on('pageerror', e => ok('例外なし', false, e.message))
  p.on('console', m => { if (m.type() === 'error') ok('エラー出力なし', false, m.text().slice(0, 300)) })
  await p.goto('http://localhost:5178/' + url); await p.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 }); await p.waitForTimeout(500)
  return p
}
const screenOf = p => p.evaluate(() => {
  const t = window.toron, g = t.game.piece, v = t.view.rig.cam.position.clone().set(g.x + .5, g.y + .5, g.z + .5).project(t.view.rig.cam)
  return [v.x, -v.y]
})
/** その段階になるまで待つ。機械が重いと遊びはゆっくり進むので、進んでいる間は待ち、9秒進まなければ止まったとみなす */
const reach = (p, phases, melted = false) => p.waitForFunction(([phases, melted]) => {
  const t = window.toron, m = t.stage.melt, s = `${t.game.tickCount},${m?.steps}`, now = performance.now()
  if (phases.includes(t.game.phase) && !(melted && m)) { window.stuck = null; return true }
  if (window.stuck?.s !== s) window.stuck = { s, now }
  if (now - window.stuck.now > 9000) { window.stuck = null; throw new Error(`遊びが9秒進まない: ${t.game.phase} ${s}`) }
}, [phases, melted], { timeout: 45000 })
const hold = p => reach(p, ['hold'])
/** 音の素材がそろい、音の時計が進んでいるまで待つ。整わなければ、何が足りないかを添えて失敗にする */
const sounds = async p => {
  try { await p.waitForFunction(() => { const a = window.toron.audio, was = window.heardAt; window.heardAt = a.now; return a.ready && (window.legacy || a.pours.length) && a.ctx.state === 'running' && was > 0 && a.now > was }, null, { timeout: 30000, polling: 30 }) }
  catch { throw new Error(`音の準備が整わない ${await p.evaluate(() => { const a = window.toron.audio; return JSON.stringify({ 時計: a.ctx?.state, 時刻: a.now, 着地音: a.ready, 溶ける音: a.pours.length, 失敗: a.failed }) })}`) }
}

async function desktop() {
  const p = await open({ viewport: { width: 1280, height: 800 } }, '?seed=4')
  await hold(p); await p.evaluate(() => { const g = window.toron.game; g.hold('elbow', 0, { x: 1, z: 1 }) })
  for (const top of [false, true]) {
    if (top) await p.keyboard.press('v')
    for (let k = 0; k < 4; k++) {
      await p.waitForTimeout(900)
      const at = async key => { const a = await screenOf(p); await p.keyboard.press(key); const b = await screenOf(p); return [b[0] - a[0], b[1] - a[1]] }
      const r = await at('ArrowRight'), l = await at('ArrowLeft'), u = await at('ArrowUp'), d = await at('ArrowDown')
      ok(`${top ? '真上' : '斜め'} 方位${k} 右左奥手前`, r[0] > .02 && l[0] < -.02 && u[1] < -.02 && d[1] > .02 && Math.abs(r[0]) > Math.abs(r[1]) * (top ? 5 : 1), JSON.stringify([r, u].map(q => q.map(n => +n.toFixed(2)))))
      const tilt = await p.evaluate(() => {
        const t = window.toron, g = t.game, a = t.view.rig.azimuth
        // 上向きの腕が、倒すと視点側へ、転がすと画面右へ動くか
        const up = m => [m[1], m[4], m[7]]
        const keep = g.piece.mat
        const run = k => { g.piece.mat = [1, 0, 0, 0, 1, 0, 0, 0, 1]; t.act(k); return up(g.piece.mat) }
        const T = run('tilt'), R = run('roll'); g.piece.mat = keep
        return { toward: T[0] * Math.sin(a) + T[2] * Math.cos(a), right: R[0] * Math.cos(a) - R[2] * Math.sin(a) }
      })
      ok(`  倒す=手前 転がす=右`, tilt.toward > .6 && tilt.right > .6)
      await p.keyboard.press('d')
    }
  }
  await p.keyboard.press('v')
  // 連打と、そっと
  await hold(p)
  const n0 = await p.evaluate(() => window.toron.game.drops)
  for (let i = 0; i < 12; i++) await p.keyboard.press('Space')
  await p.waitForTimeout(250)
  ok('Space連打でも一手', (await p.evaluate(() => window.toron.game.drops)) === n0 + 1)
  await hold(p); await p.waitForTimeout(300)
  await p.click('[data-do=gentle]')
  await p.waitForFunction(() => window.toron.game.phase === 'fall', null, { timeout: 4000 })
  await p.waitForTimeout(600)
  const pw = await p.evaluate(() => window.toron.audio.stats.map(s => s.power))
  ok('そっと置く音は通常より弱い', Math.max(...pw.slice(1)) < pw[0] * .6, JSON.stringify(pw.map(v => +v.toFixed(2))))
  // 一時停止で時計が止まり、音がフェードする
  await hold(p)
  await p.keyboard.press('Escape'); await p.waitForTimeout(400)
  const t1 = await p.evaluate(() => [window.toron.game.tickCount, window.toron.stage.world.time, window.toron.audio.ctx.state])
  await p.waitForTimeout(500)
  const t2 = await p.evaluate(() => [window.toron.game.tickCount, window.toron.stage.world.time, window.toron.audio.ctx.state])
  ok('一時停止中は進まず音も止まる', t1[0] === t2[0] && t1[1] === t2[1] && t2[2] === 'suspended', JSON.stringify(t2))
  await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  ok('再開で放置時間を足さない', (await p.evaluate(() => window.toron.game.tickCount)) - t2[0] < 40)
  // ミュートの保存
  await p.click('#mute'); await p.reload(); await p.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 })
  ok('ミュートを保存', await p.evaluate(() => window.toron.saved.muted && window.toron.audio.muted))
}

async function moveSilent() {
  const p = await open({ viewport: { width: 1000, height: 700 } }, '?seed=9')
  await hold(p); await p.keyboard.press('q')
  await p.waitForTimeout(500)
  for (const k of ['ArrowRight', 'ArrowUp', 'w', 'ArrowLeft', 'e', 'a', 'ArrowDown', 'q', 'v', 'd']) { await p.keyboard.press(k); await p.waitForTimeout(90) }
  ok('移動・回転だけでは鳴らない', (await p.evaluate(() => window.toron.audio.stats.length)) === 0)
  // 終わりまで落とす
  await p.evaluate(() => { const t = window.toron; const id = setInterval(() => { if (t.game.phase === 'hold') t.game.release(false); if (t.game.phase === 'over') clearInterval(id) }, 20); t.speed = 4 })
  await p.waitForSelector('#over.open', { timeout: 25000 })
  ok('終了画面', true, await p.evaluate(() => document.querySelector('#over').innerText.replace(/\s+/g, ' ')))
  await p.evaluate(() => { window.toron.speed = 1 })
  ok('描画と盤面の塊の数が一致', await p.evaluate(() => window.toron.stage.world.bodies.size === window.toron.game.board.blobs.size))
  if (process.argv[2]) await p.screenshot({ path: process.argv[2] + 'over.png' })
  await p.click('#again'); await hold(p)
  ok('もういちどで空から始まる', await p.evaluate(() => window.toron.game.board.blobs.size === 0 && window.toron.stage.world.bodies.size === 1))
}

/** 通常の入口は一つ。単発の遊びへ進むものも、その空き場所も残らない */
async function entry() {
  for (const [name, opt] of [['PC', { viewport: { width: 1280, height: 720 } }], ['スマホ縦', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }], ['スマホ横', { viewport: { width: 740, height: 360 }, isMobile: true, hasTouch: true }], ['狭い画面', { viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true }]]) {
    const p = await open(opt)
    const at = await p.evaluate(() => {
      const seen = [...document.querySelectorAll('button,a,input,select,[tabindex]')].filter(e => e.checkVisibility({ visibilityProperty: true, opacityProperty: true })), b = document.getElementById('play').getBoundingClientRect()
      return { seen: seen.map(e => e.id || e.textContent), lab: !!document.querySelector('#toy,#toybar,#lab'), inside: b.top >= 0 && b.bottom <= innerHeight && b.left >= 0 && b.right <= innerWidth, wide: document.documentElement.scrollWidth <= innerWidth }
    })
    ok(`${name}: 開始画面の操作は「はじめる」と「対戦」だけ`, at.seen.join() === 'play,versus' && !at.lab && at.inside && at.wide, JSON.stringify(at))
    await p.keyboard.press('Tab'); await p.keyboard.press('Tab'); await p.keyboard.press('Tab')
    ok('  フォーカスもほかへ移らない', await p.evaluate(() => ['play', 'versus', 'BODY', ''].includes(document.activeElement.id || document.activeElement.tagName)))
    await (opt.hasTouch ? p.tap('#play') : p.click('#play')); await hold(p)
    ok('  押すと、すぐ本編が始まる', await p.evaluate(() => window.toron.screen === 'game' && !document.querySelector('.sheet.open')))
    if (process.argv[2]) await p.screenshot({ path: `${process.argv[2]}${name}.png` })
    await p.context().close()
  }
}

/** マスの上面の中心が、画面のどこに見えるか(CSS px)。y を省くと、その列のいちばん上 */
const spot = (p, x, z, y) => p.evaluate(([x, z, y]) => {
  const t = window.toron, v = t.view.rig.cam.position.clone().set(x + .5, y ?? t.game.board.heights()[z][x], z + .5).project(t.view.rig.cam)
  return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight]
}, [x, z, y])
const cellsNow = p => p.evaluate(() => { const g = window.toron.game; return g.target()?.cells.map(c => c.join()) ?? null })
const turned = p => p.evaluate(() => { const r = window.toron.view.rig; return [r.turn, r.top] })
/** 視点の動きが止まるまで待つ */
const still = p => p.evaluate(async () => { const c = window.toron.view.rig.cam; let a = ''; for (let n = 0; n < 6;) { await new Promise(r => requestAnimationFrame(r)); const b = c.matrixWorld.elements.map(v => v.toFixed(3)).join(); n = a === b ? n + 1 : 0; a = b } })

/** マウスの左ボタンだけ、または指1本だけで、すべての操作を通す。hand はその手の動かし方 */
async function hands(p, name, hand) {
  await hold(p); await still(p)
  // 四隅へ。4方位と真上で、持ち替えながらでも届く
  const missed = []; let grabs = 0
  for (const top of [false, true]) {
    if (top) { await hand.tap('[data-do=top]'); await still(p) }
    for (let turn = 0; turn < 4; turn++) {
      for (const [x, z] of [[0, 0], [3, 3], [3, 0], [0, 3]]) {
        let there = false
        for (let k = 0; k < 4 && !there; k++) {
          // 箱の真ん中の床から、行きたい向きへ引く。ピースの上から始めなくてよい
          const now = await p.evaluate(() => { const q = window.toron.game.target().cells; return [Math.max(...q.map(c => c[0])), Math.min(...q.map(c => c[0])), Math.max(...q.map(c => c[2])), Math.min(...q.map(c => c[2]))] })
          const dx = x ? 3 - now[0] : -now[1], dz = z ? 3 - now[2] : -now[3], y = 0
          const a = await spot(p, 1.5, 1.5, y), b = await spot(p, 1.5 + dx, 1.5 + dz, y)
          await hand.drag(a, b); grabs++
          there = (await cellsNow(p)).map(c => c.split(',')).reduce((n, v) => n | (+v[0] === x ? 1 : 0) | (+v[2] === z ? 2 : 0), 0) === 3   // 両方の壁に付いた
        }
        if (!there) missed.push(`${top ? '真上' : '斜め'}${turn} ${x},${z}`)
      }
      await hand.tap('[data-do=right]'); await still(p)
    }
  }
  await hand.tap('[data-do=top]'); await still(p)
  ok(`${name}: 斜め4方向と真上の全部で、四隅に届く`, !missed.length, missed.join(' ') || `${grabs}回のドラッグ`)
  ok(`${name}: ここまで一度も落ちない`, await p.evaluate(() => window.toron.game.drops === 0 && window.toron.game.board.blobs.size === 0))
  // 列を選ぶ一押し
  await p.evaluate(() => window.toron.game.hold('bar', 0, { x: 2, z: 0 })); await p.waitForTimeout(200)
  const at = await spot(p, 0, 3, 0); await hand.point(at); await p.waitForTimeout(80)
  const picked = await cellsNow(p)
  ok(`${name}: 空いた床の一押しで、その列へ狙いが移る`, picked.some(c => c === '0,0,3'), picked.join(' '))
  // 3軸の回転。予告と、確定する向きが一致する
  await p.evaluate(() => { const g = window.toron.game; g.hold('elbow', 0, { x: 1, z: 1 }) })
  for (const k of ['spin', 'tilt', 'roll']) {
    const a = await p.evaluate(() => window.toron.game.piece.mat.join())
    await hand.tap(`[data-do=${k}]`)
    ok(`  ${k} が1回だけ効く`, await p.evaluate(([k, a]) => { const t = window.toron, g = t.game, b = g.piece.mat.join(); if (a === b) return false; g.piece.mat = a.split(',').map(Number); t.act(k); return g.piece.mat.join() === b }, [k, a]))
  }
  // 視点。箱の外を払う
  const v0 = await turned(p), W = await p.evaluate(() => innerWidth), low = hand.out
  await hand.drag([30, low], [140, low]); const v1 = await turned(p)
  await hand.drag([W - 30, low], [W - 140, low]); const v2 = await turned(p)
  ok(`${name}: 箱の外を払うと、払った向きに90°回って戻せる`, v1[0] !== v0[0] && v2[0] === v0[0], JSON.stringify([v0, v1, v2])); await still(p)
  // 落とす、そっと。ドラッグの直後でも取りこぼさない
  const want = []
  for (const [i, k] of ['drop', 'gentle', 'drop'].entries()) {
    await hold(p)
    const a = await spot(p, 1.5, 1.5, 0), b = await spot(p, 1.5 + (i % 2 ? 1 : -1), 1.5, 0)
    await hand.drag(a, b); const goal = await cellsNow(p), n = await p.evaluate(() => [window.toron.game.drops, window.toron.game.piece.id])
    await hand.tap(`[data-do=${k}]`)
    const r = await p.waitForFunction(([n, id]) => { const g = window.toron.game, b = g.board.blobs.get(id); return b && g.drops === n + 1 && b.cells.map(c => c.join()) }, n, { timeout: 5000 }).then(h => h.jsonValue(), () => null)
    want.push(!!r && r.slice().sort().join(' ') === goal.slice().sort().join(' '))
  }
  ok(`${name}: ドラッグ直後の「落とす」「そっと」が、予告した所に一手だけ決まる`, want.every(Boolean), want.join())
  // 高い山を越えて引く
  await p.evaluate(() => {
    const t = window.toron, g = t.game
    if (g.piece) { t.stage.world.remove(g.piece.id); t.view.drop(g.piece.id); g.piece = null }
    t.startGame(3)
    for (let y = 0; y < 5; y++) { const b = g.board && t.game.board.add([[1, y, 1], [2, y, 1]], y % 6); t.stage.place(b.id, b.cells, b.color) }
  })
  await hold(p); await still(p); await p.evaluate(() => window.toron.game.hold('bar', 0, { x: 1, z: 3 })); await p.waitForTimeout(300)
  const a = await spot(p, 1.5, 3, 0), b = await spot(p, 1.5, 0, 0), path = []
  await hand.drag(a, b, async () => path.push(await p.evaluate(() => window.toron.game.piece.z)))
  ok(`${name}: 高い山を越えて引いても、1列ずつ進み、跳ねない`, path.at(-1) === 0 && path.every((z, i) => !i || (path[i - 1] - z <= 1 && path[i - 1] >= z)), path.join())
}

/** マウスの左ボタンだけ */
async function mouse() {
  const p = await open({ viewport: { width: 1000, height: 720 } })
  await p.click('#play')
  const hand = {
    out: 560, tap: q => p.click(q),
    point: ([x, y]) => p.mouse.click(x, y),
    drag: async ([x0, y0], [x1, y1], each) => { await p.mouse.move(x0, y0); await p.mouse.down(); for (let i = 1; i <= 8; i++) { await p.mouse.move(x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8); await each?.() } await p.mouse.up() },
  }
  await hold(p); ok('最初の案内が出る', await p.evaluate(() => document.getElementById('say').classList.contains('on')))
  await hands(p, 'マウスだけ', hand)
  ok('案内は操作の後に消え、次からは出ない', await p.evaluate(() => window.toron.saved.hinted === true && !document.getElementById('say').classList.contains('on')))
  // カーソル
  const cur = () => p.evaluate(() => document.getElementById('view').style.cursor), c = await spot(p, 1.5, 3, 0)
  const top = await screenOf(p).then(([x, y]) => [(x + 1) / 2 * 1000, (y + 1) / 2 * 720]); await p.mouse.move(...top); await p.waitForTimeout(60); const body = await cur()
  await p.mouse.move(...c); await p.waitForTimeout(60); const over = await cur(); await p.mouse.down(); await p.waitForTimeout(40); const held = await cur(); await p.mouse.up()
  await p.mouse.move(60, 560); await p.waitForTimeout(60)
  ok('つかめる所、つかんでいる間、回せる所をカーソルで示す', body === 'grab' && over === 'pointer' && held === 'grabbing' && await cur() === 'ew-resize', [body, over, held, await cur()].join())
  // 画面の外へ引いて離しても落ちない。止めると、つかみかけは解ける
  const n = await p.evaluate(() => window.toron.game.drops)
  await p.mouse.move(...c); await p.mouse.down(); await p.mouse.move(-40, -30, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(80)
  await p.mouse.move(...c); await p.mouse.down(); await p.mouse.move(c[0] + 20, c[1], { steps: 2 }); await p.keyboard.press('Escape')
  const off = await p.evaluate(() => window.toron.grip.mode === null && window.toron.view.rig.drag === 0); await p.keyboard.press('Escape')
  const x = await p.evaluate(() => window.toron.game.piece.x); await p.mouse.move(c[0] - 200, c[1], { steps: 4 })
  ok('画面の外で離しても落ちず、止めるとつかみかけが解けて、再開後も動かない', off && await p.evaluate(([x, n]) => window.toron.game.piece.x === x && window.toron.game.drops === n, [x, n]))
  await p.mouse.up()
}

/** 指1本だけ。端末の触れ方を模した入力で、実機ではない */
async function touch() {
  const p = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
  await p.tap('#play'); await hold(p); await p.waitForTimeout(500)
  const small = await p.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.offsetParent && b.checkVisibility({ visibilityProperty: true }) && (b.offsetWidth < 48 || b.offsetHeight < 48)).map(b => `${b.id || b.dataset.do || b.textContent} ${b.offsetWidth}×${b.offsetHeight}`))
  ok('ボタンは48px以上', small.length === 0, small.join())
  ok('「落とす」がいちばん大きく、「そっと」が隣にある', await p.evaluate(() => { const r = k => document.querySelector(`[data-do=${k}]`).getBoundingClientRect(), d = r('drop'), g = r('gentle'); return d.height >= 56 && g.height >= 56 && Math.abs(d.top - g.top) < 2 && [...document.querySelectorAll('#dock button')].every(b => b.dataset.do === 'drop' || b.offsetWidth * b.offsetHeight < d.width * d.height) }))
  const fits = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#dock button')].every(b => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight }))
  ok('横にはみ出さない', await fits())
  const cdp = await p.context().newCDPSession(p), send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  const drag = async ([x0, y0], [x1, y1], each, end = 'touchEnd') => {
    await send('touchStart', [{ x: x0, y: y0 }])
    for (let i = 1; i <= 8; i++) { await send('touchMove', [{ x: x0 + (x1 - x0) * i / 8, y: y0 + (y1 - y0) * i / 8 }]); await p.waitForTimeout(8); await each?.() }
    await send(end, [])
  }
  const at = p => p.evaluate(() => { const t = window.toron, g = t.game; return [g.piece?.x, g.piece?.z, t.view.rig.turn, g.drops] })
  await hands(p, '指1本だけ', { tap: q => p.tap(q), point: ([x, y]) => p.touchscreen.tap(x, y), drag, out: 640 })
  // 片方の指を箱に置いたまま、もう片方で押す。残した指は、次のピースを動かさない
  await p.evaluate(() => window.toron.startGame(4)); await hold(p); await still(p); await p.waitForTimeout(200)
  const box = await p.locator('[data-do=drop]').boundingBox(), c = await spot(p, 1.5, 2, 0)
  await p.evaluate(() => { window.seen = []; for (const t of ['pointerdown', 'pointerup', 'click', 'pointercancel']) addEventListener(t, e => window.seen.push(t + ':' + (e.target.closest?.('[data-do]')?.dataset.do ?? e.target.id)), true) })
  const f1 = { x: c[0], y: c[1], id: 1 }, f2 = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 2 }
  await send('touchStart', [f1]); await send('touchStart', [f2]); await p.waitForTimeout(60); await send('touchEnd', [f2])
  await p.waitForTimeout(200)
  ok('指を残したままでも押せて、一手だけ落ちる', (await at(p))[3] === 1, (await p.evaluate(() => window.seen)).join(' '))
  await hold(p); const a = await at(p)
  for (let i = 1; i <= 6; i++) { await send('touchMove', [{ ...f1, x: f1.x + i * 22 }]); await p.waitForTimeout(16) }
  const b = await at(p); await send('touchEnd', []); await p.waitForTimeout(80)
  ok('残した指で、次のピースは動かず落ちもしない', JSON.stringify(a) === JSON.stringify(b) && JSON.stringify(await at(p)) === JSON.stringify(a), JSON.stringify([a, b]))
  // 端末に取り上げられた指。仮に回した角度も戻る
  await drag([60, 640], [190, 640], null, 'touchCancel'); await p.waitForTimeout(60)
  const d = await at(p)
  ok('取り消された指は、視点もピースも動かさない', JSON.stringify(d) === JSON.stringify(a) && await p.evaluate(() => window.toron.view.rig.drag === 0 && window.toron.grip.mode === null))
  // 画面を回す
  await send('touchStart', [f1]); await send('touchMove', [{ ...f1, x: f1.x + 16 }])
  await p.setViewportSize({ width: 844, height: 390 }); await p.waitForTimeout(250)
  ok('画面を回すと、触れかけの状態が解け、横でも全部のボタンが収まる', await p.evaluate(() => window.toron.grip.mode === null) && await fits())
  await send('touchEnd', [])
  if (process.argv[2]) await p.screenshot({ path: process.argv[2] + 'touch.png' })
}

/** 同じ所を二度押して落とす。mouse は左ボタン、ほかは端末の触れ方を模した入力で、実機ではない */
async function twice(name, opt, seed = 4) {
  const p = await open(opt), finger = !!opt.hasTouch, cdp = finger ? await p.context().newCDPSession(p) : null
  await (finger ? p.tap('#play') : p.click('#play')); await hold(p); await still(p)
  ok(`${name}: 対応するキーは、キーボードのある端末にだけ出る`, await p.evaluate(f => { const k = [...document.querySelectorAll('#dock kbd, #pause kbd')]; return k.length === 9 && k.every(e => (e.getClientRects().length > 0) === !f) && k.map(e => e.textContent).join() === 'Esc,Q,W,E,A,V,D,S＋Space,Space' }, finger))
  ok(`${name}: 手に合わせた案内が出る`, await p.evaluate(f => { const e = document.getElementById('say'); return e.classList.contains('on') && e.textContent.includes(f ? 'ダブルタップ' : 'ダブルクリック') }, finger))
  const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  const down = ([x, y]) => finger ? send('touchStart', [{ x, y }]) : p.mouse.move(x, y).then(() => p.mouse.down()), up = () => finger ? send('touchEnd', []) : p.mouse.up()
  const move = ([x, y]) => finger ? send('touchMove', [{ x, y }]) : p.mouse.move(x, y), wait = ms => p.waitForTimeout(ms)
  const tap = async (at, ms = 30) => { await down(at); await wait(ms); await up() }
  // 押す間隔は通信の遅れに左右される。途中で間が空いた回は、判定に使わずやり直す
  await p.evaluate(() => { window.ups = []; for (const t of ['pointerup', 'pointercancel']) addEventListener(t, e => window.ups.push(e.timeStamp), true) })
  const gap = () => p.evaluate(() => { const u = window.ups; return u.at(-1) - u.at(-2) })
  const fresh = (x = 1, z = 1, shape = 'bar') => p.evaluate(([x, z, s]) => { const t = window.toron; t.game.hold(s, 0, { x, z }); t.guides() }, [x, z, shape])
  const now = () => p.evaluate(() => { const g = window.toron.game; return { drops: g.drops, busy: g.phase !== 'hold' || g.isReleasing, id: g.piece?.id } })
  const start = async () => { await p.evaluate(s => window.toron.startGame(s), seed); await hold(p); await fresh(); await wait(120); await p.evaluate(() => { window.ups = [] }) }
  const settled = () => p.waitForFunction(() => window.toron.game.board.blobs.size > 0, null, { timeout: 5000 })
  const both = async (at, between = 60) => { for (let k = 0; k < 4; k++) { await start(); await tap(at); await wait(between); await tap(at); if (await gap() < 280) return } }

  const wrong = []
  for (const wall of [100, 0]) for (const top of [false, true]) for (let turn = 0; turn < 4; turn++) {
    await p.evaluate(([w, t, k]) => { const v = window.toron.view; v.wall = w / 100; v.rig.top = t; v.rig.turn = k; v.rig.snap() }, [wall, top, turn]); await start(); await still(p)
    const [x, z] = [[0, 0], [3, 3], [3, 0], [0, 3]][(turn + (wall ? 0 : 1)) % 4], at = await spot(p, x, z, 0)
    await both(at); await settled()
    const r = await p.evaluate(() => { const g = window.toron.game; return [g.drops, g.board.blobs.size, g.board.cells().map(c => c.join()).join(' '), g.score] })
    if (r[0] !== 1 || r[1] !== 1 || !r[2].split(' ').includes(`${x},0,${z}`) || r[3] !== 10) wrong.push(`壁${wall} ${top ? '真上' : '斜め'}${turn} ${r}`)
  }
  ok(`${name}: 斜め4方向と真上、壁100と0のどれでも、二度押した列へ一手だけ落ちて10点`, !wrong.length, wrong.join(' / '))
  await p.evaluate(() => { const v = window.toron.view; v.wall = 1; v.rig.top = false; v.rig.turn = 0; v.rig.snap() }); await start(); await still(p)
  ok(`${name}: 一度落とすと案内は消え、覚えている`, await p.evaluate(() => window.toron.saved.guided && !document.getElementById('say').classList.contains('on')))

  const c = await spot(p, 2, 2, 0), n = await spot(p, 0, 2, 0)
  // 時間切れで落ちなかっただけの回を、合格にしない。最初に離してから最後に離すまでが受付時間に収まるまでやり直し、収まらなければ不合格
  const limit = finger ? 350 : 300, span = () => p.evaluate(() => window.ups.length > 1 ? Math.round(window.ups.at(-1) - window.ups[0]) : 0)
  const quiet = async (what, f, fits = s => s > 0 && s <= limit - 10) => {
    let a, b, s, k = 0
    do { await start(); a = await now(); await f(); s = await span(); await wait(450); b = await now() } while (!fits(s) && b.drops === a.drops && ++k < 5)
    ok(`${name}: ${what}では落ちない`, fits(s) && b.drops === a.drops && !b.busy, `離す間隔${s} ms ` + JSON.stringify([a, b])) }
  await quiet('一度押しただけ', () => tap(c), s => s === 0)
  await quiet('間を空けた二度', async () => { await tap(c); await wait(420); await tap(c) }, s => s > limit)
  await quiet('別の列への二度目', async () => { await tap(c); await wait(50); await tap(n) })
  await quiet('二度目がドラッグ', async () => { await tap(c); await wait(50); await down(c); await move([c[0] + 30, c[1]]); await move(c); await up() })
  await quiet('ドラッグの直後の一押し', async () => { await down(n); await move([(n[0] + c[0]) / 2, (n[1] + c[1]) / 2]); await move(c); await up(); await wait(40); await tap(c) })
  await quiet('長押しのあとの一押し', async () => { await tap(c, 500); await wait(20); await tap(c, 20) })
  await quiet('一度目のあとの長押し', async () => { await tap(c, 20); await wait(20); await tap(c, 500) }, s => s > limit)
  await quiet('間に回す', async () => { await tap(c); await p.evaluate(() => window.toron.act('spin')); await tap(c) })
  await quiet('間に視点を回す', async () => { await tap(c); await p.evaluate(() => window.toron.act('right')); await tap(c) })
  await p.evaluate(() => { const v = window.toron.view; v.rig.turn = 0; v.rig.snap() }); await wait(100)
  await quiet('間に止めて戻す', async () => { await tap(c); await p.evaluate(() => { window.toron.setPaused(true); window.toron.setPaused(false) }); await tap(c) })
  await quiet('間に窓から離れる', async () => { await tap(c); await p.evaluate(() => dispatchEvent(new Event('blur'))); await tap(c) })
  // 許す距離の内側に、隣の列がある所。横2マスのピースは、どちらの列でも同じ場所に来る
  const mind = await p.evaluate(() => { const v = window.toron.view; const was = v.rig.top; v.rig.top = true; v.rig.snap(); return was }); await start(); await still(p)
  for (const [a, b] of [[0, 1], [1, 0], [0, 0], [1, 1]]) {
    const near = finger ? 5 : 2, edge = await spot(p, .5, 3, 0), one = [edge[0] + (a ? near : -near), edge[1]], two = [edge[0] + (b ? near : -near) + (a === b ? 1 : 0), edge[1]]
    const cols = await p.evaluate(q => q.map(v => { const t = window.toron, s = t.grip.look(t.view.sight(), ...v); return `${s?.kind}${s?.x}${s?.z}` }).join(), [one, two]), want = `column${a}3,column${b}3`
    if (a !== b) await quiet(`列(${a},3)の次に、すぐ隣の列(${b},3)を押したとき`, async () => { await tap(one, 20); await wait(20); await tap(two, 20) })
    else { let k = 0; do { await start(); await tap(one, 20); await wait(20); await tap(two, 20) } while (await span() > limit - 10 && ++k < 5); await settled(); ok(`${name}: 列(${a},3)の中で1 pxずれても、二度押しで落ちる`, (await now()).drops === 1) }
    if (cols !== want) ok(`${name}: 押す所が狙いの列にある`, false, `${cols} ${want}`)
  }
  await p.evaluate(was => { const v = window.toron.view; v.rig.top = was; v.rig.snap() }, mind); await start(); await still(p)
  if (finger) {
    await quiet('別の指を添えた二度', async () => {
      const a = { x: c[0], y: c[1], id: 1 }, b = { x: n[0], y: n[1], id: 2 }
      await tap(c); await send('touchStart', [a]); await send('touchStart', [a, b]); await send('touchEnd', [b]); await send('touchEnd', [])
    })
    await quiet('取り消された二度目', async () => { await tap(c); await down(c); await send('touchCancel', []) })
  } else {
    await quiet('右ボタンの二度', async () => { for (let k = 0; k < 2; k++) await p.mouse.click(...c, { button: 'right' }) })
    await quiet('左と右を続けて', async () => { await p.mouse.click(...c); await p.mouse.click(...c, { button: 'right' }) })
    // 狙っただけの列に出る予告が、押したときの着地と一致する
    const same = []
    for (const [x, z] of [[0, 0], [3, 1], [1, 3]]) { await start(); const at = await spot(p, x, z, 0); await p.mouse.move(...at); await wait(80); const h = await p.evaluate(() => { const t = window.toron, g = t.game; return t.hover && g.target({ ...g.piece, ...t.hover }).cells.join(' ') }); await p.mouse.click(...at); same.push(h && h === (await p.evaluate(() => window.toron.game.target().cells.join(' ')))) }
    ok(`${name}: 狙うだけで出る予告が、押したときの着地と一致する`, same.every(Boolean), same.join())
  }
  // 三度押し、ボタンの併用、自動落下との重なり
  const once = async (what, f) => { await start(); await f(); await settled(); await wait(60); const r = await now(); ok(`${name}: ${what}でも一手だけ`, r.drops === 1, JSON.stringify(r)) }
  await once('三度押し', async () => { for (let k = 0; k < 3; k++) { await tap(c, 20); await wait(20) } })
  await once('「落とす」との併用', async () => { await tap(c, 20); await wait(20); await tap(c, 20); await (finger ? p.tap('[data-do=drop]') : p.click('[data-do=drop]')) })
  await once('自動で落ちる瞬間と重なって', async () => { await tap(c, 20); await p.evaluate(() => { const g = window.toron.game; g.autoDropSec = 0.02 }); await tap(c, 20) })
  // 動いている途中で受け付けても、狙いの列に着く
  await start(); await fresh(0, 0); const far = await spot(p, 3, 3, 0); await tap(far, 15); await tap(far, 15); await settled()
  ok(`${name}: 端から端へ移る途中に二度押しても、狙った列へ落ちる`, await p.evaluate(() => window.toron.game.board.cells().some(c => c.join() === '3,0,3')))
  // 前の局から押したままのボタンと指は、新しいピースへ届かない
  for (const k of ['drop', 'gentle']) for (const [how, f] of [['やり直し', () => window.toron.startGame(4)], ['停止と再開', () => { window.toron.setPaused(true); window.toron.setPaused(false) }]]) {
    await start(); const r = await p.locator(`[data-do=${k}]`).boundingBox()
    await down([r.x + r.width / 2, r.y + r.height / 2]); await wait(40); await p.evaluate(f); await hold(p); await up(); await wait(200)
    const s = await now(); ok(`${name}: 押したまま${how}した「${k === 'drop' ? '落とす' : 'そっと'}」は届かない`, s.drops === 0 && !s.busy, JSON.stringify(s))
  }
  await start(); await tap(c); await down(c); await p.evaluate(() => window.toron.startGame(4)); await hold(p); await fresh(); await up(); await tap(c); await wait(200)
  ok(`${name}: 二度目を押したままやり直しても、新しいピースは落ちない`, (await now()).drops === 0)
  ok(`${name}: 横にはみ出さず、ボタンが収まる`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#dock button,.tools button')].filter(b => b.getClientRects().length).every(b => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && r.width >= 48 && r.height >= 48 })))
  await p.context().close()
}
const twiceMouse = () => twice('PC', { viewport: { width: 1280, height: 720 } })
const twicePhone = () => twice('スマホ縦', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
const twiceWide = () => twice('スマホ横', { viewport: { width: 740, height: 360 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
const twiceNarrow = () => twice('幅320', { viewport: { width: 320, height: 568 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })

/** 得点の表示と記録。盤面の点は tests/score.test.ts で確かめている */
async function score() {
  const p = await open({ viewport: { width: 1000, height: 720 } }), text = id => p.evaluate(id => document.getElementById(id).textContent, id)
  const stored = () => p.evaluate(() => JSON.parse(localStorage.getItem('toron.v1') ?? '{}'))
  const set = v => p.evaluate(v => { Object.assign(window.toron.saved, v); localStorage.setItem('toron.v1', JSON.stringify(window.toron.saved)) }, v)
  const board = (layers, seed) => p.evaluate(async ([layers, seed]) => {
    const t = window.toron, { ROTATIONS } = await import('/src/game/shapes.ts'); t.startGame(seed ?? undefined); const g = t.game
    layers.forEach((L, y) => L.forEach((row, z) => { for (let x = 0; x < 4; x++) if (row[x] === '#') { const b = g.board.add([[x, y, z]], (x + z) % 6); t.stage.place(b.id, b.cells, b.color) } }))
    find: for (const mat of ROTATIONS) { g.hold('bar', 0, { mat, x: 3, z: 3 }); const c = g.target()?.cells; if (c && c.every(v => v[0] === 3 && v[2] === 3)) break find }
    window.log = []; const show = t.scored; t.scored = function (s, why = '', gain = 0) { show.call(this, s, why, gain); window.log.push([document.getElementById('score').textContent, gain > 0 && document.getElementById('gain').innerText.replace(/\s+/g, ' ')]) }
  }, [layers, seed])
  const H = ['.###', '####', '####', '####'], O = ['####', '####', '####', '###.'], D = ['#...', '....', '....', '....']
  for (const [name, layers, want, notes] of [['消去なし', [], 10, []], ['1面', [O], 110, ['+100']], ['同時2面', [O, O], 410, ['+400 2面同時']], ['1面→1面', [H, O, D], 310, ['+100', '+200 2れんさ']], ['同時2面→1面', [H, O, O, D], 610, ['+400 2面同時', '+200 2れんさ']]]) {
    await board(layers); await p.keyboard.press('Space')
    await p.waitForFunction(w => window.toron.game.score === w && window.toron.game.phase !== 'fall', want, { timeout: 9000 }).catch(() => {}); await hold(p)
    const log = await p.evaluate(() => { delete window.toron.scored; return window.log })
    ok(`${name}: 表示も${want}点で、加点の説明が順に替わる`, await text('score') === String(want) && JSON.stringify(log.map(q => q[1]).filter(Boolean)) === JSON.stringify(notes), JSON.stringify(log))
  }
  const sound = await p.evaluate(async () => {
    const t = window.toron, a = t.audio, C = a.ctx, seen = [], n = () => [a.stats.length, a.melts.length, a.fines.length].join()
    t.setPaused(true); await new Promise(r => setTimeout(r, 600))
    const B = C.createBufferSource.bind(C), O = C.createOscillator.bind(C), was = n()
    C.createBufferSource = () => { seen.push('b'); return B() }; C.createOscillator = () => { seen.push('o'); return O() }
    t.scored(t.game.score, '2れんさ', 200); const wall = document.getElementById('wall'); for (const v of [40, 0, 100]) { wall.value = v; wall.dispatchEvent(new Event('input')) }
    await new Promise(r => setTimeout(r, 200)); delete C.createBufferSource; delete C.createOscillator; const now = n(); t.setPaused(false)
    return { ran: a.stats.length > 0, same: was === now, seen: seen.length }
  })
  // 自己ベストは越えた時点で残る。途中でやめても失わない
  await set({ bestScore: 25 }); await board([], null)
  for (const want of [25, 25, 30]) { const n = await p.evaluate(() => window.toron.game.drops); await p.keyboard.press('Space'); await p.waitForFunction(n => window.toron.game.score === (n + 1) * 10 % 1000 && window.toron.game.phase === 'hold', n, { timeout: 9000 }); if ((await stored()).bestScore !== want) ok('途中の保存', false, `${want} ${(await stored()).bestScore}`) }
  await p.keyboard.press('Escape'); await p.waitForTimeout(200)
  ok('越えた時点で保存され、止めている間も今の点が見える', (await stored()).bestScore === 30 && await text('score') === '30' && await p.isVisible('#score') && !await p.isVisible('#dock'))
  const paused = await text('score'); await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  ok('止めて戻しても重ねて入らない', await text('score') === paused && await p.evaluate(() => window.toron.game.score) === 30)
  await p.evaluate(() => window.toron.finish())
  await p.waitForSelector('#over.open'); ok('越えて終わると、自己ベストの更新を伝える', await text('rbest') === '自己ベスト更新' && await text('rscore') === '30' && !await p.isVisible('#score'))
  await p.click('#again'); await hold(p)
  ok('やり直すと点と加点の表示が消える', await text('score') === '0' && await p.evaluate(() => !document.getElementById('gain').classList.contains('on') && window.toron.game.score === 0))
  await p.evaluate(() => window.toron.finish()); await p.waitForSelector('#over.open'); ok('0点では更新と言わない', await text('rbest') === '自己ベスト 30')
  await p.click('#again'); await hold(p); await p.evaluate(() => { window.toron.game.score = 20 }); await p.keyboard.press('Space'); await p.waitForFunction(() => window.toron.game.score === 30 && window.toron.game.phase === 'hold')
  await p.evaluate(() => window.toron.finish()); await p.waitForSelector('#over.open'); ok('同点では更新と言わない', await text('rbest') === '自己ベスト 30' && (await stored()).bestScore === 30)
  // 終わった箱をながめている間は、効かない操作を片づけ、もういちどを出す
  await p.click('#look'); await p.waitForTimeout(200); const seen = await p.evaluate(() => [...document.querySelectorAll('#dock button')].filter(b => b.getClientRects().length).map(b => b.dataset.do ?? b.id).join())
  await p.click('#replay'); await hold(p); ok('箱をながめる画面から、もういちど始められる', seen === 'left,top,right,replay' && await text('score') === '0' && await p.isVisible('[data-do=drop]') && !await p.isVisible('#replay'), seen)
  // 練習と検証場は記録に残さない
  await p.evaluate(() => { window.toron.startGame(4); window.toron.game.score = 5000 }); await hold(p); await p.keyboard.press('Space'); await p.waitForFunction(() => window.toron.game.score === 5010); await p.evaluate(() => window.toron.finish()); await p.waitForTimeout(100)
  ok('シードを決めた局は記録に残さない', (await stored()).bestScore === 30, JSON.stringify(await stored()))
  // 大きな桁でも、消音や一時停止に重ならない
  for (const [w, h] of [[1000, 720], [390, 844], [360, 740], [320, 568], [740, 360]]) {
    await p.setViewportSize({ width: w, height: h }); await p.evaluate(() => { window.toron.startGame(4); window.toron.scored(1234560, '12れんさ 6面同時', 43200) }); await p.waitForTimeout(150)
    ok(`幅${w}: 7桁でも、消音と一時停止が画面に収まり、48px以上ある`, await p.evaluate(() => [...document.querySelectorAll('.tools button')].every(b => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.width >= 48 && r.height >= 48 })))
    ok(`幅${w}: 7桁でも、ほかの部品や箱の中心に重ならない`, await p.evaluate(() => { const r = q => document.querySelector(q).getBoundingClientRect(), a = [r('#score'), r('#gain')], t = r('.tools'); return a.every(b => b.right <= t.left + 1 || b.top >= t.bottom || b.bottom <= t.top) && a.every(b => b.right <= innerWidth && b.bottom < innerHeight * .35) }), await p.evaluate(() => JSON.stringify(['#score', '#gain', '.tools'].map(q => { const r = document.querySelector(q).getBoundingClientRect(); return [r.left | 0, r.right | 0, r.top | 0] }))))
  }
  ok('得点と壁の設定は、音を一つも作らない', sound.ran && sound.same && sound.seen === 0, JSON.stringify(sound))
  await p.context().close()
  // 以前の保存から始める。保存できない端末でも遊べる
  const old = await open({ viewport: { width: 800, height: 600 } }); await old.evaluate(() => localStorage.setItem('toron.v1', '{"volume":0.3,"muted":true,"quality":"low","auto":0,"bestCleared":12,"bestChain":3,"hinted":true}')); await old.reload(); await old.waitForFunction(() => document.documentElement.dataset.ready)
  ok('以前の保存の設定と記録を引き継ぐ', await old.evaluate(() => { const s = window.toron.saved; return s.volume === 0.3 && s.muted && s.quality === 'low' && s.bestCleared === 12 && s.bestScore === 0 && s.wallOpacity === 100 }))
  await old.context().close()
  const x = await browser.newContext({ viewport: { width: 800, height: 600 } }), q = await x.newPage(); q.on('pageerror', e => ok('保存不可でも例外なし', false, e.message))
  await q.addInitScript(() => { Object.defineProperty(window, 'localStorage', { get() { throw new Error('使えない') } }) }); await q.goto('http://localhost:5178/'); await q.waitForFunction(() => document.documentElement.dataset.ready)
  await q.click('#play'); await hold(q); await q.keyboard.press('Space'); await q.waitForFunction(() => window.toron.game.score === 10, null, { timeout: 9000 }); ok('保存できなくても遊べて、点が入る', await q.evaluate(() => window.toron.saved.bestScore === 10)); await x.close()
  // 壊れた項目だけを初期値へ戻して始まる
  const y = await browser.newContext({ viewport: { width: 800, height: 600 } }), r = await y.newPage(); r.on('pageerror', e => ok('壊れた保存でも例外なし', false, e.message))
  await r.goto('http://localhost:5178/'); await r.evaluate(() => localStorage.setItem('toron.v1', '{"quality":"broken","volume":"x","auto":"7","bestScore":1230,"wallOpacity":0,"guided":true}')); await r.reload()
  const up = await r.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 9000 }).then(() => true, () => false); if (up) { await r.click('#play'); await hold(r) }
  ok('画質名などが壊れた保存でも始まり、壁0と自己ベストは残る', up && await r.evaluate(() => { const t = window.toron, s = t.saved; return s.quality === 'auto' && s.volume === .8 && s.auto === 0 && s.bestScore === 1230 && t.view.wall === 0 && s.guided })); await y.close()
}

/** 同じブラウザの二つのタブ。それぞれの設定と記録を消し合わない */
async function tabs() {
  const c = await browser.newContext({ viewport: { width: 900, height: 700 } }), pages = [await c.newPage(), await c.newPage()], [a, b] = pages
  const ready = q => q.waitForFunction(() => document.documentElement.dataset.ready), stored = () => a.evaluate(() => JSON.parse(localStorage.getItem('toron.v1')))
  for (const q of pages) { q.on('pageerror', e => ok('例外なし', false, e.message)); await q.goto('http://localhost:5178/'); await ready(q) }
  const drop = async (q, want) => { await q.keyboard.press('Space'); await q.waitForFunction(w => window.toron.game.score === w && window.toron.game.phase === 'hold', want, { timeout: 9000 }) }
  await a.bringToFront(); await a.click('#play'); await hold(a); await drop(a, 10); await drop(a, 20); await a.evaluate(() => { window.toron.game.cleared = 5; window.toron.game.bestChain = 2; window.toron.finish() }); await a.waitForSelector('#over.open')
  const seen = await b.evaluate(() => { const s = window.toron.saved; return [s.bestScore, s.bestCleared, s.bestChain, s.guided].join() })
  ok('もう一方のタブにも、遊んだ記録が届く', seen === '20,5,2,true', seen)
  await b.bringToFront(); await b.click('#play'); await hold(b); await b.click('#mute'); await b.keyboard.press('Escape'); await b.focus('#wall'); await b.keyboard.press('Home'); await b.waitForTimeout(1600); const paused = await b.evaluate(() => String(window.toron.saved.bestScore))
  await b.selectOption('#auto', '12'); await b.click('#resume')
  ok('もう一方で消音と壁と自動落下を替えても、記録は残る', paused === '20' && (s => s.bestScore === 20 && s.bestCleared === 5 && s.bestChain === 2 && s.muted && s.wallOpacity === 0 && s.auto === 12)(await stored()), JSON.stringify(await stored()))
  ok('替えた設定は、最初のタブの画面にも出る', await a.evaluate(() => { const t = window.toron; return t.view.wall === 0 && t.audio.muted && document.getElementById('wall').getAttribute('aria-valuetext').startsWith('0') && document.getElementById('mute').getAttribute('aria-pressed') === 'true' && document.getElementById('auto').value === '12' }))
  await drop(b, 10); await b.evaluate(() => window.toron.finish()); await b.waitForSelector('#over.open')
  ok('低い点で終えても更新とは言わず、高い記録を示す', await b.evaluate(() => document.getElementById('rbest').textContent === '自己ベスト 20'))
  for (const q of pages) { await q.reload(); await ready(q) }
  const last = await Promise.all(pages.map(q => q.evaluate(() => { const s = window.toron.saved; return [s.bestScore, s.bestCleared, s.bestChain, s.muted, s.wallOpacity, s.auto].join() })))
  ok('読み込み直しても、記録と最新の設定がどちらにも残る', last.every(v => v === '20,5,2,true,0,12'), last.join(' / ')); await c.close()
}

/** 箱の広さ。4×4と5×5を選び替えても、規則・描画・記録がそれぞれの広さで通る */
async function wide() {
  const ready = q => q.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 })
  const state = q => q.evaluate(() => { const t = window.toron, v = t.view; return { 選択: +document.querySelector('#wide input:checked').value, 描画: v.common.uWide.value, 盤面: t.game.board.heights().length, 枠: +v.rig.frameHalf.toFixed(2) } })
  const all = (s, n) => s.選択 === n && s.描画 === n && s.盤面 === n
  const stored = q => q.evaluate(() => JSON.parse(localStorage.getItem('toron.v1')))
  /** 床の一マスだけを残して埋め、棒を立てて落とす */
  const last = (q, n) => q.evaluate(n => {
    const t = window.toron, g = t.game; t.stage.reset(); g.board.blobs.clear(); g.piece = null
    for (let c = 0; c < n * n - 1; c++) { const b = g.board.add([[c % n, 0, Math.floor(c / n)]], c % 6); t.stage.place(b.id, b.cells, b.color) }
    g.hold('bar', 0, { mat: [0, -1, 0, 1, 0, 0, 0, 0, 1], x: n - 1, z: n - 1 })
  }, n)
  const p = await open({ viewport: { width: 1280, height: 800 } })
  ok('初めは4×4が選ばれている', all(await state(p), 4), JSON.stringify(await state(p)))
  await p.keyboard.press('Tab'); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(300)
  const five = await state(p); ok('キーボードで5×5を選べて、箱も広がる', all(five, 5) && await p.evaluate(() => document.activeElement.value === '5'), JSON.stringify(five))
  await p.keyboard.press('Tab'); await p.keyboard.press('Enter'); await hold(p); await p.waitForTimeout(900)
  for (let i = 0; i < 6; i++) { await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowDown') }
  const edge = await p.evaluate(() => { const c = window.toron.game.target().cells; return [Math.max(...c.map(q => q[0])), Math.max(...c.map(q => q[2]))].join() })
  ok('矢印キーで、五列目の角まで動く', edge === '4,4', edge)
  await p.evaluate(() => window.toron.game.hold('bar', 0, { x: 0, z: 0 })); await p.waitForTimeout(400)
  const spot = await p.evaluate(() => { const r = window.toron.view.rig.cam, v = r.position.clone().set(4.5, 0, 4.5).project(r); return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight] })
  await p.mouse.click(...spot); await p.waitForTimeout(300)
  ok('マウスで、五列目の角のマスを狙える', await p.evaluate(() => window.toron.game.target().cells.some(c => c[0] === 4 && c[2] === 4)))
  await last(p, 5); await p.waitForTimeout(300); await p.keyboard.press('Space')
  await p.waitForFunction(() => window.toron.view.flows.length > 0, null, { timeout: 8000 }); const film = await p.evaluate(() => window.toron.view.flows[0].parts.filter(q => q.film).length)
  await p.waitForFunction(() => window.toron.view.pools.size > 0, null, { timeout: 8000 }); const span = await p.evaluate(() => { const v = window.toron.view; let hi = 0; for (const q of v.pools.values()) for (let i = 0; i < q.data.verts * 3; i += 3) hi = Math.max(hi, q.data.pos[i], q.data.pos[i + 2]); return +hi.toFixed(2) })
  await hold(p); const score = await p.textContent('#score')
  ok('25マスそろうと溶けて消え、五列目にも残液が広がる', film === 25 && span > 4.4 && span < 5.03 && score === '110', JSON.stringify([film, span, score]))
  const s5 = await stored(p); ok('5×5の記録だけが上がる', s5.bestScore5 === 110 && s5.bestScore === 0 && s5.wide === 5, JSON.stringify(s5))
  // 別のタブが選び替えても、遊んでいる箱は変わらない
  const o = await p.context().newPage(); await o.goto('http://localhost:5178/'); await ready(o); const other = await state(o); await o.click('#wide label:has([value="4"])'); await o.waitForTimeout(300); const swapped = await state(o); await o.close()
  ok('次に開いた画面も5×5から始まり、4×4へ戻せる', all(other, 5) && all(swapped, 4), JSON.stringify([other, swapped]))
  await p.bringToFront(); await p.waitForTimeout(300); const kept = await state(p); ok('別のタブで選び替えても、遊んでいる箱は5×5のまま', kept.描画 === 5 && kept.盤面 === 5, JSON.stringify(kept))
  if (!await p.isVisible('#paused')) await p.keyboard.press('Escape'); await p.click('#restart'); await hold(p); const again = await state(p); ok('はじめからでも、広さはそのまま', again.描画 === 5 && again.盤面 === 5 && again.枠 === 2.8, JSON.stringify(again))
  await p.evaluate(() => window.toron.finish()); await p.waitForSelector('#over.open'); ok('結果には、5×5の自己ベストが出る', await p.textContent('#rbest') === '自己ベスト 110')
  await p.click('#again'); await hold(p); await p.keyboard.press('Escape'); await p.click('#home'); await p.waitForTimeout(200)
  await p.click('#wide label:has([value="4"])'); await p.click('#play'); await hold(p); await last(p, 4); await p.waitForTimeout(300); await p.keyboard.press('Space')
  await p.waitForFunction(() => window.toron.game.score === 110, null, { timeout: 9000 }); await hold(p); const back = await state(p), s4 = await stored(p)
  ok('4×4へ戻すと16マスで消え、記録も4×4に付く', back.描画 === 4 && back.枠 === 2.3 && s4.bestScore === 110 && s4.bestScore5 === 110 && s4.wide === 4, JSON.stringify([back, s4]))
  await p.evaluate(() => window.toron.finish()); await p.waitForSelector('#over.open'); await p.click('#again'); await hold(p); await p.keyboard.press('Escape'); await p.click('#home')
  // 選び替えを繰り返しても、作り直した物が溜まらない
  const flip = async n => { for (let i = 0; i < n; i++) for (const v of ['5', '4']) { await p.click(`#wide label:has([value="${v}"])`); await p.waitForTimeout(60) } await p.waitForTimeout(300); return p.evaluate(() => { const m = window.toron.view.gl.info.memory; return [m.textures, m.geometries] }) }
  const m0 = await flip(2), m1 = await flip(8); ok('選び替えを繰り返しても、描画の素材が増えない', m1[0] <= m0[0] && m1[1] <= m0[1], JSON.stringify([m0, m1]))
  await p.context().close()
  // 検証場の固定例は、最初の画面で5×5を選んだあとでも4×4の箱で始まる
  const l = await open({ viewport: { width: 1440, height: 900 } }, '?lab'); await l.evaluate(() => window.toron.show('start')); await l.evaluate(() => document.querySelector('#wide [value="5"]').click());   // 検証場の操作盤が上に重なる
  await l.waitForTimeout(300)
  const seen = [await state(l)], gap = () => l.evaluate(() => { let hi = 0; for (const b of window.toron.stage.world.bodies.values()) for (const c of b.restCells()) hi = Math.max(hi, c[0]); return window.toron.view.common.uWide.value - 1 - hi })
  await l.click('#ltoy'); seen.push(await state(l)); await l.evaluate(() => { window.toron.toy.setup('corner') }); const wall = await gap()
  await l.selectOption('#lknead', 'pair'); await l.waitForTimeout(200); seen.push(await state(l)); await l.click('#ltoy'); await l.waitForTimeout(200); seen.push(await state(l))
  ok('検証場は4×4で始まり、角へ寄せたゼリーは壁に付く', seen.map(q => `${q.選択}${q.描画}`).join() === '55,44,44,44' && wall === 0 && (await stored(l)).wide === 5, JSON.stringify([seen.map(q => [q.選択, q.描画]), wall]))
  await l.goto('http://localhost:5178/'); await ready(l); ok('検証場から戻っても、選んだ5×5は残る', all(await state(l), 5)); await l.context().close()
  // 画質を変えても、広い箱のまま作り直す
  const q = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await q.tap('#wide label:has([value="5"])'); await q.tap('#play'); await hold(q)
  for (const name of ['low', 'high']) {
    await q.evaluate(v => { const e = document.getElementById('quality'); e.value = v; e.dispatchEvent(new Event('change')) }, name); await last(q, 5); await q.waitForTimeout(300); await q.tap('[data-do=drop]')
    await q.waitForFunction(() => window.toron.view.pools.size > 0, null, { timeout: 9000 }); await hold(q)
  }
  ok('電話でも5×5を選べて、画質を替えたあとも消せる', await q.evaluate(() => window.toron.game.cleared === 2 && window.toron.view.common.uWide.value === 5))
  await q.context().close()
}

/** 6×6と7×7。箱いっぱいに広がって消え、速い計算が動き、画面から出ない */
async function wider() {
  const one = async ([n, w, h, touch]) => {
    const name = `${n}×${n} (${w}×${h})`, p = await open({ viewport: { width: w, height: h }, ...(touch ? { isMobile: true, hasTouch: true } : {}) })
    await p.click(`#wide label:has([value="${n}"])`); await p.waitForTimeout(200)
    const fits = await p.evaluate(() => { const b = [...document.querySelectorAll('#wide label, #play, #versus')].map(e => e.getBoundingClientRect()); return b.every((r, i) => r.width > 30 && r.height > 30 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && b.every((q, k) => k === i || Math.min(r.right, q.right) - Math.max(r.left, q.left) < 1 || Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) < 1)) })
    ok(`${name}: 四つの広さが重ならずに並ぶ`, fits)
    await p.click('#play'); await hold(p)
    // どの向きでも、箱の床と天井が画面に収まる
    const out = []
    for (let i = 0; i < 4; i++) { await p.waitForTimeout(900); out.push(await p.evaluate(n => { const r = window.toron.view.rig.cam, v = r.position.clone(); let m = 0; for (const x of [0, n]) for (const y of [0, 6]) for (const z of [0, n]) { v.set(x, y, z).project(r); m = Math.max(m, Math.abs(v.x), Math.abs(v.y)) } return +m.toFixed(3) }, n)); await p.click('[data-do=right]') }
    ok(`${name}: 四つの向きのどれでも、箱が画面に収まる`, out.every(v => v <= 1), out.join(' '))
    await p.evaluate(n => {
      const t = window.toron, g = t.game; t.stage.reset(); g.board.blobs.clear(); g.piece = null
      for (let c = 0; c < n * n - 1; c++) { const b = g.board.add([[c % n, 0, Math.floor(c / n)]], c % 6); t.stage.place(b.id, b.cells, b.color) }
      g.hold('bar', 0, { mat: [0, -1, 0, 1, 0, 0, 0, 0, 1], x: n - 1, z: n - 1 })
    }, n); await p.waitForTimeout(300); await p.click('[data-do=drop]')
    await p.waitForFunction(() => window.toron.view.pools.size > 0, null, { timeout: 12000 })
    const span = await p.evaluate(() => { const v = window.toron.view; let hi = 0; for (const q of v.pools.values()) for (let i = 0; i < q.data.verts * 3; i += 3) hi = Math.max(hi, q.data.pos[i], q.data.pos[i + 2]); return +hi.toFixed(2) })
    await hold(p); const s = await p.evaluate(n => { const s = JSON.parse(localStorage.getItem('toron.v1')); return [s[`bestScore${n}`], s.bestScore, s.wide, window.toron.game.cleared] }, n)
    ok(`${name}: ${n * n}マスで消え、残液が端まで広がり、その広さの記録だけが上がる`, span > n - 0.6 && span < n + 0.03 && s.join() === `110,0,${n},1`, JSON.stringify([span, s]))
    ok(`${name}: 速い計算が動いている`, await p.evaluate(async () => { const m = performance.getEntriesByType('resource').map(e => e.name).find(u => /solve\.ts/.test(u)); return (await import(m)).solver.on }))
    await p.context().close()
  }
  const list = [[6, 1280, 800, 0], [7, 1280, 800, 0], [6, 844, 390, 1], [7, 390, 844, 1], [7, 360, 640, 1]]
  await Promise.all([0, 1].map(async () => { for (let v; (v = list.shift());) await one(v) }))
  // 速い計算を読み込めない端末でも、同じように遊べる
  let stopped = 0
  const p = await open({ viewport: { width: 1280, height: 800 } }), q = await p.context().newPage(); await q.route('**/solve.wasm*', r => { if (r.request().resourceType() !== 'fetch') return r.continue(); stopped++; return r.abort() }); await q.goto('http://localhost:5178/'); await q.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 })
  await q.click('#wide label:has([value="6"])'); await q.click('#play'); await hold(q); await q.keyboard.press('Space'); await q.waitForFunction(() => window.toron.game.score === 10 && window.toron.game.phase === 'hold', null, { timeout: 12000 })
  ok('速い計算を読み込めなくても、ふつうの計算で遊べる', stopped === 1); await p.context().close()
}

/** 箱の壁の濃さ */
async function wall() {
  const p = await open({ viewport: { width: 1000, height: 720 } })
  const stored = () => p.evaluate(() => JSON.parse(localStorage.getItem('toron.v1') ?? '{}').wallOpacity)
  await p.click('#play'); await hold(p); await p.evaluate(() => window.toron.audio.start()); await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  const at = () => p.evaluate(() => [document.getElementById('wall').getAttribute('aria-valuetext'), window.toron.view.wall])
  const first = await at(), tick = await p.evaluate(() => window.toron.game.tickCount), r = await p.locator('#wall').boundingBox(), y = r.y + r.height / 2
  ok('最初は 100 標準', first[0] === '100 標準' && first[1] === 1)
  await p.mouse.move(r.x + r.width - 8, y); await p.mouse.down(); await p.mouse.move(r.x + r.width / 2, y, { steps: 4 }); await p.waitForTimeout(120)
  const mid = await at(), same = await p.locator('#wall').boundingBox()
  ok('動かしている間に描画へ出て、箱は設定の隣に見え、つまみは動かない', mid[1] > .4 && mid[1] < .6 && await p.evaluate(() => { const c = window.toron.view.rig.cam, m = document.querySelector('.settings').getBoundingClientRect(); return [[0, 0], [4, 0], [0, 4], [4, 4]].every(([x, z]) => (c.position.clone().set(x, 0, z).project(c).x + 1) / 2 * innerWidth > m.right) }) && same.x === r.x && same.y === r.y, JSON.stringify(mid))
  await p.mouse.move(r.x - 20, y, { steps: 4 }); const low = await at(); await p.mouse.up(); await p.waitForTimeout(900)
  ok('端まで引くと 0 非表示', low[0] === '0 非表示' && low[1] === 0 && await p.isVisible('#resume') && await stored() === 0, JSON.stringify(low))
  ok('調整しても局は進まず、音も鳴らず、ピースも動かない', await p.evaluate(t => window.toron.game.tickCount === t && window.toron.audio.stats.length === 0 && window.toron.game.drops === 0, tick))
  await p.focus('#wall'); await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowRight'); const k = await at(); await p.keyboard.press('Home'); await p.waitForTimeout(1600)
  ok('矢印キーでも1ずつ動く', k[0] === '2' && await stored() === 0)
  const lost = () => p.evaluate(() => { const v = window.toron.view, gl = v.gl, seen = []; const r = gl.render.bind(gl); gl.render = (s, c) => { if (s === v.caseScene) seen.push(1); r(s, c) }; v.render(0, 1, 0); gl.render = r; return seen.length })
  ok('0では壁を一度も描かない', await lost() === 0)
  await p.selectOption('#quality', 'low'); await p.click('#restart'); await hold(p)
  ok('画質を替えてやり直しても0のまま', await p.evaluate(() => window.toron.view.wall === 0) && await lost() === 0)
  await p.reload(); await p.waitForFunction(() => document.documentElement.dataset.ready); ok('読み込み直しても0のまま', (await at())[1] === 0 && (await at())[0] === '0 非表示')
  await p.click('#play'); await hold(p); await p.keyboard.press('Escape'); await p.focus('#wall'); await p.keyboard.press('End')
  ok('100へ戻すと、奥と手前の2回描く', (await at())[1] === 1 && await lost() === 2)
  await p.context().close()
}

/** 固定例を、実際の画面・等速・音ありで通す */
async function fixtures() {
  const p = await open({ viewport: { width: 1000, height: 700 } }), heard = []
  await p.keyboard.press('Shift')
  for (const c of cases.drops) {
    const r = await p.evaluate(async c => {
      const { ROTATIONS } = await import('/src/game/shapes.ts')
      const t = window.toron; t.startGame(3); t.audio.stats.length = t.audio.melts.length = 0
      const g = t.game, st = t.stage
      let k = 0
      c.layers.forEach((L, y) => L.forEach((row, z) => { for (let x = 0; x < 4; x++) if (row[x] === '#') {
        const cells = [[x, y, z]]; if (row[x + 1] === '#') cells.push([++x, y, z])
        const b = g.board.add(cells, k++ % 6); st.place(b.id, b.cells, b.color)
      } }))
      const key = a => a.map(v => v.join()).sort().join(' ')
      const goal = key(c.local.map(v => [v[0] + c.originXZ[0], v[1] + c.expected.landingY, v[2] + c.originXZ[1]]))
      // 姿勢は規則の層だけで探し、画面には最後の一つだけを出す
      const fit = () => {
        const back = g.drain()
        for (const mat of ROTATIONS) for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) {
          g.hold(c.shape, 0, { mat, x, z }); const last = g.drain(), q = g.target()
          if (q && key(q.cells) === goal) { g.drain = () => { delete g.drain; return [...back, ...last] }; return true }
        }
        return false
      }
      if (!fit()) return { fit: false }
      await new Promise(r => setTimeout(r, 900))
      const T = []; let last = performance.now(), go = true, h = [], q = 'hold'
      const loop = n => { T.push(n - last); last = n; if (g.phase !== q) h.push(q = g.phase); go && requestAnimationFrame(loop) }; requestAnimationFrame(loop)
      // 消えた刻みと放した刻みを、物理の時計で残す
      const marks = [], handle = st.handle.bind(st)
      st.handle = (e, q) => { if (e.type === 'clear' || e.type === 'refall') marks.push([e.type, +st.world.time.toFixed(3)]); handle(e, q) }
      g.release(false)
      // 秒数を決め打ちせず、次のピースが出て、溶け終え、面が静まるまで待つ
      const calm = () => ['hold', 'over'].includes(g.phase) && !st.melt && t.audio.voiceCount === 0
      const limit = performance.now() + 9000
      while (!calm() && performance.now() < limit) await new Promise(r => setTimeout(r, 30))
      go = false; delete st.handle
      return { fit: true, calm: calm(), marks, melts: t.audio.melts.map(m => ({ ...m })), flows: t.view.flows.length, left: key(g.board.cells()), want: key(c.expected.remaining), total: g.cleared, chain: g.bestChain, sound: t.audio.stats.map(s => [+((s.contactSec ?? NaN).toFixed(3)), +s.power.toFixed(2)]), worst: Math.round(Math.max(...T.slice(1))), h: h.join('>') }
    }, c)
    const w = c.expected.clearWaves
    ok(`固定例 ${c.id}`, r.fit && r.calm && r.left === r.want && r.total === w.flat().length && r.chain === w.length, JSON.stringify([r.h, '音', r.sound, '最長フレームms', r.worst]))
    heard.push(...r.melts.map(m => m.take))
    ok('  溶ける音は1波に1回', r.melts.length === w.length && r.melts.every((m, i) => m.layers === w[i].length) && r.flows === 0, JSON.stringify(r.melts.map(m => [m.layers, `素材${m.take + 1}`])))
    if (c.id === 'rear-corner') {
      // 直前のかすりは本命に引き継がれるので、50ms以内は強いほうだけ数える
      const big = r.sound.filter(s => s[1] > .15 && !r.sound.some(o => o !== s && Math.abs(o[0] - s[0]) < .05 && o[1] > s[1]))
      const cleared = r.marks.find(m => m[0] === 'clear')[1], freed = r.marks.find(m => m[0] === 'refall')[1], again = big[1]?.[0]
      ok('  溶け始めから約450msで放し、約739msで着く', Math.abs(freed - cleared - .45) < .01 && Math.abs(again - cleared - .739) < .03, JSON.stringify([freed - cleared, again - cleared].map(v => +v.toFixed(3))))
      ok('  重さの違う二度の接触', big.length === 2 && big[1][0] - big[0][0] > .3 && big[0][1] > big[1][1] * 1.4, JSON.stringify(big))
    }
  }
  ok('溶ける音は標準から始まり、同じものが続かない', heard[0] === 0 && heard.every((k, i) => k >= 0 && (!i || k !== heard[i - 1])), heard.map(k => k + 1).join())
}

/** 1手で1段目がそろい、上に1マス残る盤面を作って落とす。cascade なら続けてもう1段 */
const clearing = async (p, id) => p.evaluate(async c => {
  const { ROTATIONS } = await import('/src/game/shapes.ts')
  const t = window.toron; t.startGame(3)
  const g = t.game, st = t.stage, key = a => a.map(v => v.join()).sort().join(' ')
  let k = 0
  c.layers.forEach((L, y) => L.forEach((row, z) => { for (let x = 0; x < 4; x++) if (row[x] === '#') {
    const cells = [[x, y, z]]; if (row[x + 1] === '#') cells.push([++x, y, z])
    const b = g.board.add(cells, k++ % 6); st.place(b.id, b.cells, b.color)
  } }))
  const goal = key(c.local.map(v => [v[0] + c.originXZ[0], v[1] + c.expected.landingY, v[2] + c.originXZ[1]])), back = g.drain()
  find: for (const mat of ROTATIONS) for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) {
    g.hold(c.shape, 0, { mat, x, z }); const last = g.drain(), q = g.target()
    if (q && key(q.cells) === goal) { g.drain = () => { delete g.drain; return [...back, ...last] }; break find }
  }
  await new Promise(r => setTimeout(r, 700))
  g.release(false)
}, cases.drops.find(c => c.id === id))
/** 中の段に空洞があり、その上下の離れた二層が同時に消える盤面。ひと続きのピースでは作れないので、最後の一組を直に埋める */
const split = p => p.evaluate(() => {
  // 描画の間隔によらず同じ刻みから始まるよう、組み立てから着地までを一息に済ませる
  const t = window.toron; t.startGame(3); t.half = t.acc = 0
  const g = t.game, st = t.stage
  if (g.piece) { st.world.remove(g.piece.id); t.view.drop(g.piece.id); g.piece = null }
  g.drain()
  const put = (cells, color) => { const b = g.board.add(cells, color); st.place(b.id, b.cells, b.color); return b }
  const L = [['####', '####', '####', '..##'], ['..##', '#..#', '####', '####'], ['####', '####', '####', '####'], ['....', '.#..', '....', '...#']]
  let k = 0
  L.forEach((rows, y) => rows.forEach((row, z) => { for (let x = 0; x < 4; x++) if (row[x] === '#') put(row[x + 1] === '#' ? [[x, y, z], [++x, y, z]] : [[x, y, z]], k++ % 6) }))
  st.handle({ type: 'land', blob: put([[0, 0, 3], [1, 0, 3]], 1) }, g)
  g.enter('impact', 9)
})
/** 残液が全部消えるまで。早回しは時計ごと進むので、寿命の刻みは変わらない */
const drained = (p, speed = 4) => p.evaluate(async v => { const t = window.toron; t.speed = v; while (t.view.residue.busy) await new Promise(r => setTimeout(r, 20)); t.speed = 1; await new Promise(r => setTimeout(r, 120)) }, speed)
const melting = (p, from, to) => p.waitForFunction(([a, b]) => { const m = window.toron.stage.melt; return m && m.steps >= a && m.steps < b }, [from, to], { timeout: 9000, polling: 4 })
const settledAt = p => reach(p, ['hold', 'over'], true)
const board = p => p.evaluate(() => { const g = window.toron.game; return JSON.stringify([g.board.cells().map(c => c.join()).sort(), g.cleared, g.bestChain]) })

/** 溶けている途中の停止・再開・やり直しと、繰り返したときの後始末 */
async function melt() {
  const p = await open({ viewport: { width: 1000, height: 700 } })
  await p.keyboard.press('Shift')
  const want = { 'rear-corner': JSON.stringify([['2,0,0'], 1, 1]), cascade: JSON.stringify([[], 2, 2]) }
  await clearing(p, 'rear-corner'); await melting(p, 16, 40)
  await p.keyboard.press('Escape'); await p.waitForTimeout(350)
  const at = () => p.evaluate(() => { const t = window.toron, a = t.audio; return { steps: t.stage.melt?.steps, tick: t.game.tickCount, y: [...t.stage.world.bodies.values()].map(b => +b.pos[1].toFixed(4)).join(), state: a.ctx.state, melts: a.melts.length } })
  const a = await at(); await p.waitForTimeout(450); const b = await at()
  ok('溶けている途中で止めると、形・支え・音が止まる', a.steps > 0 && JSON.stringify(a) === JSON.stringify(b) && b.state === 'suspended', JSON.stringify(b))
  await p.keyboard.press('Escape'); await settledAt(p)
  const c = await at()
  ok('再開すると続きから溶け、同じ盤面になる', (await board(p)) === want['rear-corner'] && c.melts === a.melts, await board(p))
  // 途中でやり直す
  await clearing(p, 'cascade'); await melting(p, 10, 50)
  await p.evaluate(() => window.toron.startGame(5)); await p.waitForTimeout(400)
  ok('途中のやり直しで、溶けた形も残液も音も残らない', await p.evaluate(() => { const t = window.toron; return !t.stage.melt && t.view.flows.length === 0 && !t.view.residue.busy && t.view.pools.size === 0 && t.audio.pouring.length === 0 && t.stage.world.bodies.size === (t.game.piece ? 1 : 0) }))
  // 音の先回り。申告遅延によらず予約させ、消去の刻みとの差を見る
  const lead = await p.evaluate(() => {
    const t = window.toron, a = t.audio; a.leadSec = () => 0.05; a.melts.length = 0
    const h = t.stage.handle.bind(t.stage); window.shown = []
    t.stage.handle = (e, g) => { if (e.type === 'clear') window.shown.push(a.ctx.currentTime); h(e, g) }
    return a.ctx.state
  })
  await clearing(p, 'cascade'); await settledAt(p)
  const early = await p.evaluate(() => { const a = window.toron.audio; delete a.leadSec; delete window.toron.stage.handle; return a.melts.map((m, i) => Math.round((window.shown[i] - m.ctxSec) * 1000)) })
  ok('溶ける音も着地音と同じ分だけ先に予約し、二重に鳴らない', early.length === 2 && early.every(d => d > 20 && d < 80), `先回り50msに対し ${early.join()}ms (${lead})`)
  // 繰り返し
  const count = () => p.evaluate(() => { const v = window.toron.view, a = window.toron.audio; return { 形: v.gl.info.memory.geometries, 画: v.gl.info.memory.textures, 番号: v.freeSlots.length, 流れ: v.flows.length + v.pools.size + v.residue.count, 音: a.pouring.length + a.sticking.length } })
  const n = []
  for (let i = 0; i < 6; i++) { await clearing(p, 'cascade'); await settledAt(p); await drained(p); n.push(await count()) }
  ok('最後の液が消えるまでを繰り返しても、形・画像・音の部品が増えない', n.slice(2).every(q => JSON.stringify(q) === JSON.stringify(n[1])) && n.every(q => q.流れ === 0 && q.音 === 0), JSON.stringify([n[1], n[5]]))
  ok('繰り返しても同じ盤面', (await board(p)) === want.cascade)
}

/**
 * 溶ける音と粘りが実際に出した音を、出口ごとに測る。記録は window.rec に入る。
 * peak は通しての最大、late は window.watching の間の最大、seen はその間に測った回数。
 */
const spy = async p => {
  await sounds(p)
  await p.evaluate(() => {
    const t = window.toron, a = t.audio, hold = a.hold.bind(a), handle = t.stage.handle.bind(t.stage)
    const meter = node => { const tap = a.ctx.createAnalyser(), x = new Float32Array(tap.fftSize = 256); node.connect(tap); return () => { tap.getFloatTimeDomainData(x); return x.reduce((m, v) => Math.max(m, Math.abs(v)), 0) } }
    const all = meter(a.master)
    window.clean = () => Object.assign(window, { rec: [], shown: [], seen: [], watching: false, out: 0 }); window.clean()
    a.hold = (l, s) => { hold(l, s); window.rec.push({ melt: l === a.pouring, wave: a.wave?.key, take: a.pours.indexOf(s.src.buffer), at: s.from, read: meter(s.gain), peak: 0, late: 0, seen: 0 }); window.onhold?.() }
    t.stage.handle = (e, g) => { handle(e, g); if (e.type === 'clear') { window.shown.push(a.now); window.seen.push(performance.now()); window.onclear?.() } }
    setInterval(() => {
      for (const r of window.rec) { const v = r.read(); r.peak = Math.max(r.peak, v); if (window.watching) { r.late = Math.max(r.late, v); r.seen++ } }
      if (window.watching) window.out = Math.max(window.out, all())
    }, 4)
  })
}
const HEARD = 0.01, SILENT = 1e-4
/** 機械の都合で試したい場面を作れなかったとき、やり直しも含めて試す回数。続けて外れたら失敗にする */
const TURNS = 5

/** 消去の音を先に予約した前後で止めて再開しても、1波に1回だけ鳴る。予約の記録ではなく、実際に出た音で確かめる */
async function pauses() {
  const run = async list => {
    const p = await open({ viewport: { width: 700, height: 500 } })
    await p.keyboard.press('Shift'); await spy(p)
    await p.evaluate(() => {
      const t = window.toron, a = t.audio, melts = () => window.rec.filter(r => r.melt), hush = a.hush.bind(a)
      a.leadSec = () => 0.05
      // 音の時計は、止める手続きの途中でも進む。鳴り始める前だったかは、本体が音を引く前後の時刻で挟んで決める
      a.hush = () => { const q = window.last, first = q?.from !== undefined && q.now === undefined; if (first) q.now = a.now; hush(); if (first) q.done = a.now }
      // 見張りは、その回が終わったら片づける。次の回へ持ち越すと、止める前の音まで測ってしまう
      const watch = (q, f) => { const id = setInterval(() => { if (window.last !== q || f()) clearInterval(id) }, 1) }
      const stop = () => { const q = window.plan; window.plan = null; setTimeout(() => {
        Object.assign(q, { from: window.rec.length, due: melts().at(-1).at, gone: window.shown.length }); t.setPaused(true)
        setTimeout(() => {
          q.back = a.now; q.up = performance.now(); q.gap = 0; t.setPaused(false)
          // 長く止めると音の時計も眠る。起きて進み始めた時刻を実測し、前の音が引ききるはずの60 ms後から聞き耳を立てる
          watch(q, () => { if (!q.run && a.now > q.back) q.run = performance.now(); return a.now > q.back + 0.06 && (window.watching = true) })
        }, q.ms)
      }, 0) }
      window.onhold = () => {
        const q = window.plan
        if (!q || melts().length !== q.wave || !window.rec.at(-1).melt) return
        if (q.when === '直前') stop()
        if (q.when === '直後') { const at = window.rec.at(-1).at; watch(q, () => { if (a.now > at) { stop(); return true } }) }
      }
      // 再開してから消えるまでの、画面の更新のいちばん長い間
      let tick = performance.now()
      const gap = () => { const q = window.last; if (q?.gap !== undefined && window.shown.length < q.wave) q.gap = Math.max(q.gap, performance.now() - tick) }
      const beat = () => { gap(); tick = performance.now(); requestAnimationFrame(beat) }; beat()
      window.onclear = () => {
        const q = window.last; if (q?.gap !== undefined && window.shown.length === q.wave) q.gap = Math.max(q.gap, performance.now() - tick)
        if (window.plan && window.shown.length === q.wave && q.when === '消えた直後') stop()
      }
    })
    const out = []
    for (const [id, wave, when, ms] of list) for (let turn = 1; turn <= TURNS; turn++) {
      // 機械が重い時間は続くことがあるので、やり直すほど長く間を空ける
      await p.waitForTimeout((turn - 1) * 1500); await sounds(p)
      await p.evaluate(q => { window.clean(); window.toron.audio.melts.length = 0; window.plan = window.last = q }, { wave, when, ms })
      await clearing(p, id); await settledAt(p)
      // 早く片づいたときも、前の音を十分な回数だけ測ってから終える
      await p.waitForFunction(() => window.last.from !== undefined && window.rec.slice(0, window.last.from).every(q => q.seen >= 20), null, { timeout: 3000 }).catch(() => {})
      const r = await p.evaluate(() => { const a = window.toron.audio, q = window.last; window.last = window.plan = null; window.watching = false; return { ...q, rec: window.rec.map(({ read, ...r }) => r), cuts: a.melts.filter(m => m.cut !== undefined).length, logged: a.melts.length, shown: window.shown, room: Math.round(window.seen[q.wave - 1] - q.run), wake: q.run - q.up, left: a.pouring.length } })
      // 試したい場面を作れたか。機械の都合で外れた回は、結果によらず数えずにやり直す
      const missed = [
        [r.back !== undefined && r.gone === (when === '消えた直後' ? wave : wave - 1) && (when === '直前' ? r.done < r.due : r.now > r.due), '狙った瞬間に止められない'],
        // 本体は時計が起きるのを 200 ms(AUDIO.wakeWait)まで待ち、過ぎた音は捨てる
        [r.wake < 150, `音の時計が起きるまで${Math.round(r.wake)}ms`],
        // 50 ms前の予約は、画面の更新がそれより詰まると間に合わない
        [when !== '直前' || r.gap <= 35, `画面が${Math.round(r.gap)}ms詰まる`],
      ].filter(([good]) => !good).map(([, why]) => why)
      if (!missed.length || turn === TURNS) { out.push({ id, wave, when, ms, missed, turn, ...r }); break }
    }
    await p.context().close(); return out
  }
  const all = [], ways = ['直前', '直後', '消えた直後']
  for (const ms of [60, 250]) for (const when of ways) { all.push(['rear-corner', 1, when, ms]); all.push(['cascade', 2, when, ms]) }
  const rows = (await Promise.all([0, 1, 2].map(k => run(all.filter((_, i) => i % 3 === k))))).flat()
  for (const r of rows) {
    const n = r.id === 'cascade' ? 2 : 1, again = r.when === '直前' ? 1 : 0, melts = r.rec.filter(q => q.melt), old = r.rec.slice(0, r.from), oldMelt = old.filter(q => q.melt), hit = oldMelt.at(-1), next = r.rec.slice(r.from).filter(q => q.melt)
    // 止めた波のほかと、入れ直した波は、確かに聞こえる。鳴り始めてすぐ止めた音には、大きさを求めない
    const must = melts.filter(q => q !== hit), waves = new Set(melts.map(q => q.wave))
    const checks = {
      試したい場面を作れた: !r.missed.length,
      音源の数: melts.length === n + again && r.logged === n + again && waves.size === n,
      取り消しの数: r.cuts === again,
      入れ直しは同じ素材: !again || (next[0]?.wave === hit.wave && next[0]?.take === hit.take && hit.peak === 0),
      聞こえるはずの音が出た: must.length === n - 1 + again && must.every(q => q.peak > HEARD),
      前の音は無音: old.length > 0 && old.every(q => q.seen >= 20 && q.late < SILENT),
      残りなし: r.left === 0,
    }
    // 入れ直した音は、残り時間から決めた 50 ms 前か、間に合わなければ時計が起きた瞬間に鳴る。時計は約10 ms刻みで進む。
    // 止めていた時間を足し込めば 100 ms を超える
    if (again) { const d = (r.shown[r.wave - 1] - (next[0]?.at ?? 9)) * 1000; r.lead = Math.round(d); checks.間に合う = d < 100 && d >= Math.min(50, r.room) - 12 }
    const failed = Object.keys(checks).filter(k => !checks[k])
    ok(`${r.id} ${r.when === '消えた直後' ? r.when : `鳴り始める${r.when}`}に${r.ms} ms停止: 1波に1回だけ鳴り、前の音は残らない`, !failed.length, `${failed.length ? `外れた条件「${failed.join('、')}」 ` : ''}出た音 ${melts.map(q => q.peak.toFixed(3)).join()} 再開後の前の音 ${Math.max(0, ...old.map(q => q.late)).toFixed(5)}(${Math.min(...old.map(q => q.seen))}回測定)${again ? ` 先回り ${r.lead}ms 時計が起きてから消えるまで ${r.room}ms` : ''}${r.turn > 1 ? ` ${r.turn}回目` : ''}${r.missed.length ? ` 作れない理由「${r.missed.join('、')}」` : ''}`)
  }
}

/** 遊びは進んだまま、外の都合で音の時計だけが止まる。その間に過ぎた波は、時計が戻っても鳴らさない */
async function interrupted() {
  const run = async list => {
    for (const { lead, legacy, act } of list) {
      const x = await browser.newContext({ viewport: { width: 700, height: 500 } }), p = await x.newPage()
      p.on('pageerror', e => ok('例外なし', false, e.message))
      if (legacy) await p.route(/melt-\d|peel-detail/, r => /[?&]url/.test(r.request().url()) ? r.continue() : r.abort())
      await p.addInitScript(v => { window.legacy = v }, legacy)
      await p.goto('http://localhost:5178/'); await p.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 })
      for (let i = 0; i < (legacy ? 6 : 1); i++) { await p.keyboard.press('Shift'); await p.waitForTimeout(120) }
      await spy(p)
      await p.evaluate(([lead, legacy]) => {
        const t = window.toron, a = t.audio, ctx = a.ctx, resume = ctx.resume.bind(ctx)
        a.leadSec = () => lead
        // 止まっている間は、アプリが頼んでも起きない
        const stop = () => { if (window.froze !== undefined) return; window.froze = -1; setTimeout(async () => { ctx.resume = () => new Promise(() => {}); await ctx.suspend(); window.froze = a.now }, 0) }
        window.wake = async () => { ctx.resume = resume; await resume() }
        if (lead && !legacy) window.onhold = () => { if (window.rec.at(-1).melt) stop() }
        else { const id = setInterval(() => { if (t.game.phase === 'impact') { clearInterval(id); stop() } }, 1) }
      }, [lead, legacy])
      await clearing(p, 'cascade')
      if (act) {
        await p.waitForFunction(() => window.shown.length === 1)
        if (act === '止め直す') { await p.evaluate(() => window.toron.setPaused(true)); await p.waitForTimeout(220); await p.evaluate(() => window.toron.setPaused(false)) }
        else await clearing(p, 'cascade')
      }
      await settledAt(p)
      const r = await p.evaluate(async () => {
        const a = window.toron.audio, wait = ms => new Promise(r => setTimeout(r, ms)), froze = window.froze, still = a.now === froze, waves = window.shown.length, before = a.stats.length
        // 測る窓(約5 ms)に止まる前の音が残らないだけ待ち、動き出してすぐから聞く
        await window.wake(); while (a.now < froze + 0.006) await wait(1)
        window.watching = true; await wait(450); window.watching = false
        const old = window.rec.map(({ read, ...r }) => r), out = window.out, left = a.pouring.length + a.sticking.length + a.voices.size
        window.clean(); window.onhold = null
        return { still, waves, old, out, left, before }
      })
      await clearing(p, 'rear-corner'); await settledAt(p)
      const q = await p.evaluate(n => ({ fresh: window.rec.filter(r => r.melt).map(({ read, ...r }) => r), landed: window.toron.audio.stats.slice(n).filter(s => s.power > 0.15).length }), r.before)
      const checks = {
        時計だけが止まっていた: r.still && r.waves === (act === 'やり直す' ? 3 : 2),
        過ぎた波は無音: r.old.every(v => v.late < SILENT), 出口も静か: r.out < 0.001, 残りなし: r.left === 0,
        次の波は1回鳴る: q.fresh.length === (legacy ? 4 : 1) && new Set(q.fresh.map(v => v.wave)).size === 1 && q.fresh.every(v => v.peak > HEARD), 着地も鳴る: q.landed > 0,
      }
      const failed = Object.keys(checks).filter(k => !checks[k])
      ok(`音の時計だけが止まる(${legacy ? '以前の消去音' : '実録'}、先読み${lead * 1000} ms${act ? `、途中で${act}` : ''}): 戻っても過ぎた音は鳴らない`, !failed.length, `${failed.length ? `外れた条件「${failed.join('、')}」 ` : ''}過ぎた音源 ${r.old.length}個の最大 ${Math.max(0, ...r.old.map(v => v.late)).toFixed(4)} 出口 ${r.out.toFixed(4)} 次の波 ${q.fresh.map(v => v.peak.toFixed(3)).join()}`)
      await x.close()
    }
  }
  const all = [{ lead: 0 }, { lead: 0.05 }, { lead: 0, legacy: true }, { lead: 0.05, legacy: true }, { lead: 0.05, act: '止め直す' }, { lead: 0.05, act: 'やり直す' }, { lead: 0, legacy: true, act: '止め直す' }, { lead: 0, legacy: true, act: 'やり直す' }]
  await Promise.all([0, 1, 2].map(k => run(all.filter((_, i) => i % 3 === k).map(q => ({ legacy: false, ...q })))))
}

/** いま表示している形の指紋。くぼみ、膜、糸、塊の頂点と、溶ける形の時刻 */
const looking = p => p.evaluate(() => {
  const t = window.toron, v = t.view
  const mix = a => a.reduce((h, x) => (h * 31 + x * 1e4) % 1e9, 7)
  window.liquid = () => { const r = v.residue; return [r.stamp, r.waves.map(w => w.t), r.swarm.n, mix(r.swarm.x.subarray(0, r.swarm.n)), r.drops.map(d => d.y), [...v.pools].map(([y, q]) => [y, q.data.count, mix(q.data.pos.subarray(0, q.data.verts * 3))])] }
  window.look = () => JSON.stringify([window.liquid(), t.stage.melt?.steps, v.flows.map(f => f.melt.tick), v.dents.count, [...v.dents.a.slice(0, v.dents.count * 4)], [...v.dents.b.slice(0, v.dents.count * 4)], v.flows.map(f => f.parts.map(p => [p.fade, p.data.pos.reduce((h, x) => (h * 31 + x * 1e4) % 1e9, 7)])), [...v.views.values()].map(w => [w.fade, w.press, w.morph, w.pos.reduce((h, x) => (h * 31 + x * 1e4) % 1e9, 7)])])
})

/** 溶けている途中で止めたら、くぼみ・膜・糸・塊の見た目もそのまま保つ */
async function frozen() {
  const p = await open({ viewport: { width: 700, height: 500 } })
  await p.keyboard.press('Shift'); await looking(p)
  for (const at of [52, 56]) {
    await clearing(p, 'cascade')
    const r = await p.evaluate(async at => {
      const t = window.toron, v = t.view, step = t.stage.step.bind(t.stage), wait = ms => new Promise(r => setTimeout(r, ms)), frame = () => new Promise(r => requestAnimationFrame(r))
      await new Promise(done => { t.stage.step = () => { const c = step(); if (t.stage.melt?.steps === at) { delete t.stage.step; t.setPaused(true); done() } return c } })
      await frame(); await frame()
      const look = window.look
      const a = look(), n = v.dents.count; await wait(500); const b = look(), steps = t.stage.melt.steps
      t.setPaused(false); while (t.stage.melt?.steps >= at) await wait(4)
      return { same: a === b, n, steps, after: v.dents.count }
    }, at)
    await settledAt(p)
    ok(`溶けて${at}刻み目で止めると、くぼみ・膜・糸・塊の形が500 ms後も同じ`, r.same && r.n > 0 && r.steps >= at, JSON.stringify(r))
  }
  ok('再開後はくぼみも戻り、最後まで進む', await p.evaluate(() => window.toron.view.dents.count === 0 && window.toron.game.cleared === 2), await board(p))
}

/** 一時停止中にフォーカスが戻っても、隠れて戻っても、表示は動かない。再開しても時刻が逆戻りしない */
async function refocus() {
  const p = await open({ viewport: { width: 700, height: 500 } })
  await p.keyboard.press('Shift'); await looking(p)
  for (const how of ['フォーカスが外れて戻る', '隠れて戻る', '何もしない']) {
    await clearing(p, 'rear-corner')
    const r = await p.evaluate(async how => {
      const t = window.toron, wait = ms => new Promise(r => setTimeout(r, ms)), frame = t.frame.bind(t), H = 1 / 120, tick = () => t.view.flows[0]?.melt.tick
      let hidden = false
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
      // 補間の途中で止める。描いた直後に止めるので、そのときの画がそのまま残るはず
      const rate = await new Promise(done => { t.frame = n => { frame(n); if (t.stage.melt?.steps > 30 && t.acc > H * 0.5) { delete t.frame; t.setPaused(true); done(t.acc / H) } } })
      const at = tick(), a = window.look()
      if (how === 'フォーカスが外れて戻る') { dispatchEvent(new Event('blur')); await wait(60); dispatchEvent(new Event('focus')) }
      if (how === '隠れて戻る') { hidden = true; document.dispatchEvent(new Event('visibilitychange')); await wait(60); hidden = false; document.dispatchEvent(new Event('visibilitychange')) }
      await wait(90)
      const b = window.look(), paused = t.paused, seen = [at, tick()]
      await new Promise(done => { t.frame = n => { frame(n); if (tick() === undefined || seen.length > 14) { delete t.frame; done() } else seen.push(tick()) }; t.setPaused(false) })
      delete document.hidden
      return { rate: +rate.toFixed(2), paused, same: a === b, back: Math.min(...seen.slice(1).map((v, i) => v - seen[i])), moved: seen.at(-1) - at }
    }, how)
    await settledAt(p)
    ok(`溶けている途中で止めて${how}: 形は同じで、再開しても巻き戻らない`, r.rate >= 0.5 && r.paused && r.same && r.back >= 0 && r.moved > 0.5, JSON.stringify(r))
  }
}

/** 解放のあと約6秒の残液。膜の終わりとは別に確かめる */
async function residue() {
  const watch = p => p.evaluate(() => {
    // 消去・解放・着地・供給の時刻を、物理の時計で残す
    const t = window.toron, h = t.stage.handle.bind(t.stage); window.log = []
    t.stage.handle = (e, g) => { window.log.push([e.type, t.stage.world.time]); h(e, g) }
    window.since = type => t.stage.world.time - window.log.findLast(e => e[0] === type)[1]
    window.wetness = () => { const r = t.view.residue; let a = 0; for (const [y] of t.view.pools) { const f = r.levels[y].mesh.field; for (let i = 0; i < 1024; i++) a += f.read(f.phi, (i % 32 + .5) / 8, ((i >> 5) + .5) / 8) > .5 ? 1 / 64 : 0 } return +a.toFixed(2) }
  })
  const after = (p, type, sec) => p.waitForFunction(([k, s]) => window.log.some(e => e[0] === k) && window.since(k) >= s, [type, sec], { timeout: 20000, polling: 8 })
  const life = async () => {
    const p = await open({ viewport: { width: 800, height: 600 } }); await p.keyboard.press('Shift'); await looking(p); await watch(p)
    await clearing(p, 'rear-corner'); await after(p, 'clear', 0.6)
    const film = await p.evaluate(() => { const t = window.toron, v = t.view; return { 膜: v.flows.length, 溶け: !!t.stage.melt, 支え: [...t.stage.world.bodies.values()].filter(b => !['rest', 'held', 'fall'].includes(b.mode)).length, 残液: v.residue.count, 面: v.pools.size } })
    ok('消去から600 msで膜と仮の支えは終わり、残液だけがある', film.膜 === 0 && !film.溶け && film.支え === 0 && film.残液 > 20 && film.面 > 0, JSON.stringify(film))
    const seen = []
    for (const s of [1, 3, 5]) { await after(p, 'refall', s); seen.push(await p.evaluate(() => [window.wetness(), JSON.stringify(window.liquid())])) }
    ok('解放の1・3・5秒後に見えていて、形が変わり、減っていく', seen[0][0] > seen[1][0] && seen[1][0] > seen[2][0] && seen[2][0] > 0.3 && new Set(seen.map(q => q[1])).size === 3, `見える面積(マス²) ${seen.map(q => q[0]).join(' → ')}`)
    const gone = await p.evaluate(async () => { const t = window.toron; while (t.view.residue.busy) await new Promise(r => requestAnimationFrame(r)); return window.since('refall') })
    ok('約6秒で消える', gone > 5.7 && gone < 6.2, `${gone.toFixed(2)}秒`)
    const wait = await p.evaluate(() => { const a = window.log.findLast(e => e[0] === 'refall')[1]; return window.log.findLast(e => e[0] === 'spawn')[1] - a })
    ok('残液を待たずに、次のピースが出る', wait < 1.2, `解放から${wait.toFixed(2)}秒`)
    ok('音は最初の1回だけ', await p.evaluate(() => window.toron.audio.melts.length) === 1)
  }
  const next = async () => {
    const p = await open({ viewport: { width: 800, height: 600 } }); await p.keyboard.press('Shift'); await looking(p); await watch(p)
    // 2波目と次の一手が先に来ても、前の液は続く
    await clearing(p, 'cascade'); await p.waitForFunction(() => window.log.filter(e => e[0] === 'clear').length === 2, null, { timeout: 9000, polling: 4 })
    const a = await p.evaluate(() => { const r = window.toron.view.residue; return [r.waves.map(w => w.id), r.swarm.n] })
    ok('2波目が消え始めても、1波目の液が残っている', a[0].length === 2 && a[1] > 20, JSON.stringify(a))
    await hold(p)
    const n = await p.evaluate(() => window.toron.view.residue.count)
    await p.keyboard.press('ArrowLeft'); await p.keyboard.press('q'); await p.keyboard.press('Space')
    await p.waitForFunction(() => window.toron.game.board.blobs.size === 1, null, { timeout: 5000 }); await p.waitForTimeout(250)
    const b = await p.evaluate(() => { const r = window.toron.view.residue; return [r.count, window.wetness(), window.toron.view.pools.size] })
    ok('残液の上で次のピースを動かして落とせ、液は消えずに押し出される', n > 20 && b[0] > n * 0.6 && b[1] > 1, JSON.stringify([n, b]))
    // 止めると寿命も形も止まる
    await p.keyboard.press('Escape'); await p.waitForTimeout(120)
    const c = await p.evaluate(() => window.look()); await p.waitForTimeout(700); const d = await p.evaluate(() => window.look())
    await p.keyboard.press('Escape'); await p.waitForTimeout(200)
    ok('止めている間は、残液の形も残り時間も変わらない', c === d && await p.evaluate(c => window.look() !== c, c))
    // 隠して戻す
    const e = await p.evaluate(async () => {
      const t = window.toron, wait = ms => new Promise(r => setTimeout(r, ms)); let hidden = true
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden }); document.dispatchEvent(new Event('visibilitychange'))
      await wait(60); const a = t.view.residue.age; await wait(900); const b = t.view.residue.age
      hidden = false; document.dispatchEvent(new Event('visibilitychange')); delete document.hidden; if (t.paused) t.setPaused(false); await wait(100)
      return [a, b, t.view.residue.age]
    })
    ok('隠れている間も進まず、戻っても飛ばない', e[0] === e[1] && e[2] > e[1] && e[2] - e[1] < 40, JSON.stringify(e))
    // 捨てる
    await p.evaluate(() => window.toron.startGame(5)); await p.waitForTimeout(80)
    const f = await p.evaluate(() => { const v = window.toron.view; return [v.residue.busy, v.residue.count, v.pools.size] })
    await clearing(p, 'rear-corner'); await settledAt(p); const g = await p.evaluate(() => window.toron.view.residue.busy)
    await p.keyboard.press('Escape'); await p.click('#home'); await p.waitForTimeout(80)
    const h = await p.evaluate(() => { const v = window.toron.view; return [v.residue.busy, v.residue.count, v.pools.size] })
    ok('やり直しと、最初の画面へ戻った直後に、残液が残らない', g && [f, h].every(q => !q[0] && !q[1] && !q[2]), JSON.stringify([f, h]))
  }
  await Promise.all([life(), next()])
}

/** 描画が30 fpsでも、同じ盤面・同じ溶け方・同じ接触になる */
async function half() {
  const run = async (fps, ids) => {
    const x = await browser.newContext({ viewport: { width: 700, height: 500 } }), p = await x.newPage()
    p.on('pageerror', e => ok('例外なし', false, e.message))
    await p.addInitScript(fps => {
      // 自動画質は遅い側だけを軽くするので、同じ画質に固定して間隔だけを比べる
      localStorage.setItem('toron.v1', JSON.stringify({ quality: 'high' }))
      // 画面の更新が何Hzでも、指定の間隔より早い描画は次へ見送る
      const raf = window.requestAnimationFrame.bind(window); let next = 0, open = -1
      window.requestAnimationFrame = f => { const go = t => { if (t !== open) { if (t < next - 1) return raf(go); next = Math.max(next, t - 1000 / fps) + 1000 / fps; open = t } f(t) }; return raf(go) }
    }, fps)
    await p.goto('http://localhost:5178/'); await p.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 })
    await p.keyboard.press('Shift'); await sounds(p)
    await p.evaluate(() => {
      const t = window.toron, h = t.stage.handle.bind(t.stage), r = t.view.residue, tick = r.tick.bind(r)
      window.fresh = () => { window.marks = []; window.wetAt = []; window.t0 = undefined }
      t.stage.handle = (e, g) => { if (e.type === 'release' || e.type === 'land') window.t0 ??= t.game.tickCount; if (['release', 'land', 'clear', 'refall'].includes(e.type)) window.marks.push(e.type + (t.game.tickCount - window.t0) + (e.wave ? `[${e.wave.layers}]` : '')); h(e, g) }
      // 残液の粒の数と重心を、決まった刻みで残す。粒の計算は、同じ60 fpsどうしでも最後の1桁がまれに揺れて
      // 粒の並びへ広がるので、並びではなく全体で比べる。描く回数に左右されないことは residue.test.ts が厳密に見る
      r.tick = b => { tick(b); const w = r.waves[0], q = r.swarm; if (w && r.half && w.t % 60 === 0) window.wetAt.push([w.t, q.n, ...[q.x, q.z].map(a => a.subarray(0, q.n).reduce((h, x) => h + x, 0) / q.n)]) }
    })
    const out = {}
    for (const id of ids) {
      await p.evaluate(() => { window.fresh(); window.toron.audio.melts.length = window.toron.audio.stats.length = 0 })
      if (id === '離れた二層') await split(p); else await clearing(p, id)
      await p.waitForFunction(() => window.marks.length, null, { timeout: 9000 }); await settledAt(p)
      const hits = await p.evaluate(() => window.toron.audio.stats.filter(s => s.power > .15).length)
      const gap = await p.evaluate(() => { const f = window.toron.frameTimes.slice(-60).sort((a, b) => a - b); return f[f.length >> 1] })
      await drained(p)
      out[id] = { board: await board(p), marks: await p.evaluate(() => window.marks.join()), wet: await p.evaluate(() => window.wetAt), melts: await p.evaluate(() => window.toron.audio.melts.length), hits, gap }
    }
    await x.close(); return out
  }
  const waves = { 'rear-corner': 1, bridge: 0, 'two-at-once': 1, cascade: 2, 離れた二層: 1 }, a = {}, b = {}
  // 機械が重くて狙いの間隔で描けなかった場面は、比べずにやり直す
  const paced = id => Math.abs(a[id].gap - 16.7) < 3 && Math.abs(b[id].gap - 33.3) < 4
  for (let turn = 1, ids = Object.keys(waves); ids.length && turn <= 3; turn++, ids = ids.filter(id => !paced(id))) {
    const [x, y] = await Promise.all([run(60, ids), run(30, ids)]); Object.assign(a, x); Object.assign(b, y)
  }
  for (const id in waves) {
    const { gap: ga, wet: wa, ...p } = a[id], { gap: gb, wet: wb, ...q } = b[id]
    const alike = wa.length === wb.length && wa.every(([t, n, x, z], i) => t === wb[i][0] && Math.abs(n - wb[i][1]) <= 2 && Math.hypot(x - wb[i][2], z - wb[i][3]) < 0.1)
    ok(`30/60 fps ${id}: 消えるセル・解放の刻み・連鎖・得点・音の回数・残液の動きが同じ`, JSON.stringify(p) === JSON.stringify(q) && p.melts === waves[id] && alike && wa.length > 0 === waves[id] > 0 && paced(id), `間隔 ${ga.toFixed(0)}/${gb.toFixed(0)}ms ${q.marks} ${q.board.slice(-6)} 着地音${p.hits}/${q.hits} 溶ける音${p.melts}/${q.melts}${alike ? '' : ` ${JSON.stringify([wa, wb])}`}`)
  }
}

/** 溶ける音だけ読めないとき、以前の消去音で続け、着地音は鳴る */
async function fallback() {
  const x = await browser.newContext({ viewport: { width: 700, height: 500 } }), p = await x.newPage()
  let asked = 0
  p.on('pageerror', e => ok('例外なし', false, e.message))
  await p.route(/melt-\d|peel-detail/, r => { if (/[?&]url/.test(r.request().url())) return r.continue(); asked++; return r.abort() })
  await p.goto('http://localhost:5178/'); await p.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 })
  for (let i = 0; i < 6; i++) { await p.keyboard.press('Shift'); await p.waitForTimeout(120) }
  await p.evaluate(() => { window.legacy = true }); await sounds(p)
  await clearing(p, 'rear-corner'); await settledAt(p)
  const r = await p.evaluate(() => { const a = window.toron.audio; return { ready: a.ready, failed: a.failed, melts: a.melts.map(m => m.take), hits: a.stats.filter(s => s.power > .15).length, tries: a.tries } })
  ok('溶ける音が読めなくても、以前の消去音と着地音で続く', r.ready && !r.failed && r.melts.join() === '-1' && r.hits >= 2 && r.tries <= 3 && asked > 0, JSON.stringify(r))
}

/** 予約と実際の接触の差(ms)。実際の接触に引き継がれていなければ null */
const foretoldError = s => Number.isFinite(s.foretold) && Number.isFinite(s.contactSec) && Number.isFinite(s.actual) && s.id > 0 ? (s.contactSec - s.foretold) * 1000 : null

/** 予約したのに接触が来ないとき、引き継ぎ済みと数えず、音も残さない。次の着地にも響かせない */
async function noShow() {
  const p = await open({ viewport: { width: 800, height: 600 } }, '?lab')
  await p.keyboard.press('Shift'); await p.waitForFunction(() => window.toron.audio.ready); await p.waitForTimeout(800)
  const r = await p.evaluate(async () => {
    const t = window.toron, a = t.audio, wait = ms => new Promise(r => setTimeout(r, ms))
    a.leadSec = () => 0.03            // 端末の申告遅延によらず、必ず予約させる
    a.stats.length = 0
    const tap = a.ctx.createAnalyser(); tap.fftSize = 2048; a.bus.connect(tap)
    const level = () => { const x = new Float32Array(2048); tap.getFloatTimeDomainData(x); return 20 * Math.log10(Math.sqrt(x.reduce((m, v) => m + v * v, 0) / 2048) + 1e-9) }
    const drop = async lose => {
      const n = a.stats.length
      t.toy.setup('floor'); await wait(300); t.toy.drop()   // ほかに触れ合うものがない場面で、接触の記録が途絶えるようにする
      while (a.stats.length === n) await wait(1)
      const s = a.stats[n], early = s.contactSec === undefined && s.id < 0
      if (lose) { t.stage.world.remove(t.toy.pieceId); t.view.drop(t.toy.pieceId) }   // 触れる直前に消える
      let loud = -200
      for (const t0 = performance.now(); performance.now() - t0 < 250;) { await wait(10); loud = Math.max(loud, level()) }
      await wait(350)
      return { early, stat: { ...s }, more: a.stats.length - n - 1, voices: a.voices.size, loud, left: level() }
    }
    return { lost: await drop(true), next: await drop(false) }
  })
  const f = d => `最大 ${d.loud.toFixed(0)}dB 0.6秒後 ${d.left.toFixed(0)}dB 声${d.voices}`
  ok('接触の前に予約している', r.lost.early && r.next.early)
  ok('接触が来ない予約は、引き継ぎ済みと数えない', foretoldError(r.lost.stat) === null && r.lost.stat.id < 0 && r.lost.stat.actual === undefined, JSON.stringify(r.lost.stat))
  ok('接触が来ない予約の声は閉じ、音が残らない', r.lost.voices === 0 && r.lost.left < -70, f(r.lost))
  const d = foretoldError(r.next.stat)
  ok('次の着地は正しく引き継がれる', d !== null && Math.abs(d) < 12, `差 ${d?.toFixed(1)}ms ${f(r.next)}`)
}

/** 基準シーンの繰り返しと、視点に合わせた音の向き */
async function toy() {
  const p = await open({ viewport: { width: 1000, height: 700 } }, '?lab')
  ok('基準シーンは ?lab から開く', await p.evaluate(() => window.toron.screen === 'toy' && document.querySelector('#toybar').checkVisibility()))
  await p.keyboard.press('Shift'); await p.waitForFunction(() => window.toron.audio.ready); await p.waitForTimeout(800)
  // 端末の申告遅延が小さくても検査が空振りしないよう、先読みを必ず働かせる
  const own = await p.evaluate(() => { const t = window.toron, a = t.audio; a.stats.length = 0; const r = { 申告遅延: a.latencyMs, 先回り: a.leadSec(t.frameSec) * 1000, 先回り60Hz: a.leadSec(1 / 60) * 1000 }; a.leadSec = () => 0.05; return r })
  for (let i = 0; i < 10; i++) {
    await p.keyboard.press('Space')
    // 待ち時間ではなく物理の時計で、着地から約1秒を待つ
    await p.waitForFunction(() => { const t = window.toron; return t.toy.state === 'dropped' && t.stage.world.time - t.toy.droppedAt > 1.4 }, null, { timeout: 9000 })
  }
  const st = await p.evaluate(() => window.toron.audio.stats.map(s => [s.contactSec, s.power, s.takes]))
  const main = st.filter(s => s[1] > .3), near = st.filter((s, i) => i && s[0] - st[i - 1][0] < .06 && Math.min(s[1], st[i - 1][1]) > .1)
  ok('10回落として強い音は10回', main.length === 10, JSON.stringify(main.map(s => [+s[1].toFixed(2), s[2]])))
  ok('同じ実音が続かず、細かい連打もない', main.every((s, i) => !i || s[2] !== main[i - 1][2]) && near.length === 0)
  const booked = await p.evaluate(() => { const a = window.toron.audio; delete a.leadSec; return a.stats.filter(s => s.power > .3) })
  const miss = booked.map(foretoldError), sync = own
  ok('予測精度: 10回とも先に予約した', booked.length === 10 && booked.every(s => Number.isFinite(s.foretold)), `${booked.filter(s => Number.isFinite(s.foretold)).length}件`)
  ok('予測精度: 全ての予約が実際の接触に変わり、時刻の差は12ms以内', miss.length === 10 && miss.every(d => d !== null && Math.abs(d) < 12), `差ms ${miss.map(d => d === null ? '接触なし' : +d.toFixed(1)).join()}`)
  console.log(`      参考(端末の画音同期は未測定): 申告遅延 ${sync.申告遅延.toFixed(1)}ms 先回り ${sync.先回り.toFixed(1)}ms 60Hz画面なら ${sync.先回り60Hz.toFixed(1)}ms`)
  const pans = []
  for (let k = 0; k < 4; k++) { pans.push(await p.evaluate(() => { const h = window.toron.hear([3.5, .5, 2]); return [+h.pan.toFixed(2), +h.depth.toFixed(2)] })); await p.keyboard.press('d'); await p.waitForTimeout(1100) }
  ok('箱を回すと音の左右と奥行きが変わる', pans[0][0] * pans[2][0] < 0 && pans[1][0] * pans[3][0] < 0 && new Set(pans.map(q => q[1])).size > 1, JSON.stringify(pans))
}

/** 融け合いと、溶けた後の受け渡し。検証場の固定の盤面を、時計を手で進めて確かめる */
async function mix() {
  for (const [w, h] of [[320, 568], [390, 844], [844, 390], [1280, 800]]) {
    const p = await open({ viewport: { width: w, height: h } })
    const r = await p.evaluate(() => { const g = document.createRange(), h = document.querySelector('#start h1'); g.selectNode(h.querySelector('svg')); const t = g.getBoundingClientRect(), b = document.querySelector('#start button').getBoundingClientRect(); return { 名: [document.title, h.textContent], 右: t.right, 開始: b.bottom, 横: document.documentElement.scrollWidth } })
    ok(`題名 ${w}×${h}: 題名の字がすべて収まり、開始ボタンも画面の中`, r.名.every(n => n === 'スライムテトリス') && r.右 <= w && r.開始 <= h && r.横 <= w, JSON.stringify(r))
    await p.context().close()
  }
  const p = await open({ viewport: { width: 700, height: 560 } }, '?lab')
  await p.keyboard.press('Shift'); await p.waitForFunction(() => window.toron.audio.ready)
  await p.evaluate(async () => {
    const t = window.toron, { Knead } = await import('/src/app/knead.ts'), draw = t.view.render.bind(t.view)
    window.lay = (k, sec) => { t.speed = 1; const n = window.now = new Knead(t, k); n.age(sec); return n }
    // 混ざった色を持つマスの数と、塗った色が元の色からどれだけ離れているか
    window.tint = () => { const B = t.view.blend; let used = 0, far = 0; for (const c of B.shown) if (c?.used) { used++; const s = c.s; let lo = 255, hi = 0; for (let i = 1; i < s.length; i += 4) { lo = Math.min(lo, s[i]); hi = Math.max(hi, s[i]) } far = Math.max(far, hi - lo) } return { used, far } }
    // 上下に触れた二つのマスを、触れた面と平行に薄く切り、相手の色がどれだけ入ったかを下から順に並べる
    window.slices = () => {
      const B = t.view.blend, b = t.stage.bonds.all.find(q => q.state === 'on' && q.axis === 1), n = B.res
      const cut = c => { const s = B.shown[(c[1] * 4 + c[2]) * 4 + c[0]].s; return Array.from({ length: n }, (_, y) => [0, 1, 2].map(k => { let v = 0; for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) v += s[((z * n + y) * n + x) * 4 + k]; return v / n / n })) }
      const all = [...cut(b.a.world), ...cut(b.b.world)], lo = all[0], d = all.at(-1).map((v, k) => v - lo[k]), l = d.reduce((s, v) => s + v * v, 0)
      return all.map(c => +(c.reduce((s, v, k) => s + (v - lo[k]) * d[k], 0) / l).toFixed(3))
    }
    window.look = () => { for (let i = 0; i < 90; i++) draw(1 / 60, 1, 1 / 60) }
  })
  const see = (k, sec) => p.evaluate(([k, sec]) => { window.toron.paused = true; window.lay(k, sec); window.look(); const b = window.toron.stage.bonds; const r = { ...window.tint(), 面: b.all.filter(q => q.state === 'on').length, 年: +Math.max(0, ...b.all.map(q => q.age)).toFixed(2) }; window.toron.paused = false; return r }, [k, sec])
  const early = await see('pair', 0.4), late = await see('pair', 10), same = await see('same', 10), three = await see('three', 10), apart = await see('apart', 10)
  ok('触れてすぐは混ざらず、10秒で境目の色が移る', early.far < 25 && late.far > 60 && late.年 > 9.5, JSON.stringify([early, late]))
  ok('同じ色どうしは、融け合っても色が変わらない', same.面 > 0 && same.far <= 2, JSON.stringify(same))
  ok('三色が触れる場面でも混ざり、離れた塊には色が移らない', three.far > 60 && apart.面 === 0 && apart.used === 0, JSON.stringify([three, apart]))
  await see('pair', 10); const cut = await p.evaluate(() => window.slices()), half = cut.length / 2, under = cut.slice(0, half), over = cut.slice(half)
  ok('色は触れた面から両側へ入り、離れるほど薄く、反対の端は元の色のまま', cut.every((v, i) => !i || v >= cut[i - 1] - .03) && under[half - 1] > .2 && over[0] < .8 && under[half - 1] < over[0] + .03 && under.slice(0, half >> 2).every(v => v < .02) && over.slice(-(half >> 2)).every(v => v > .98), JSON.stringify(cut))
  // 溶け始めた層の色を、画質の往復で失わない
  const froze = await p.evaluate(() => {
    const t = window.toron, draw = t.view.render.bind(t.view), out = []
    window.lay('melt', 10); t.speed = 0; window.look(); window.now.melt()
    for (let i = 0; i < 300 && !(t.view.flows[0]?.melt.tick > 2); i++) { t.advance(); draw(1 / 120, 1, 1 / 120) }
    const B = t.view.blend, level = () => B.shown.flatMap((c, i) => c?.frozen ? [[i, [0, 1, 2].flatMap(k => [0, 1].map(h => { const n = B.res; let v = 0, m = 0; for (let y = h * n / 2; y < (h + 1) * n / 2; y++) for (let q = 0; q < n * n; q++) { v += c.s[(((q / n | 0) * n + y) * n + q % n) * 4 + k]; m++ } return v / m }))]] : [])
    const was = level()
    for (const q of ['low', 'high', 'medium', 'high']) { t.applyQuality(q); t.layout(); draw(0, 1, 0); const now = level(); out.push([now.length, Math.max(...was.map(([i, a], k) => now[k]?.[0] === i ? Math.max(...a.map((v, j) => Math.abs(v - now[k][1][j]))) : 999))]) }
    t.speed = 1
    return { 数: was.length, out }
  })
  ok('溶け始めに画質を往復しても、層のどのマスの色も残る', froze.数 === 16 && froze.out.every(([n, d]) => n === 16 && d < 8), JSON.stringify(froze))
  // 止めている間と、画質を替えたとき
  await p.evaluate(() => { window.lay('pair', 2) }); await p.waitForTimeout(300)
  await p.keyboard.press('Escape'); await p.waitForTimeout(300)
  const age = () => p.evaluate(() => { const b = window.toron.stage.bonds; return Math.max(...b.all.map(q => q.age)) })
  const a0 = await age(); await p.waitForTimeout(500); const a1 = await age()
  await p.evaluate(() => { for (const q of ['low', 'high']) { window.toron.applyQuality(q); window.toron.layout() } }); const a2 = await age(), tinted = await p.evaluate(() => window.tint())
  await p.keyboard.press('Escape'); await p.waitForTimeout(500); const a3 = await age()
  ok('一時停止で融け合いも止まり、画質を替えても戻らず、再開で続く', a0 > 1.9 && a1 === a0 && a2 === a0 && tinted.used > 0 && a3 > a0 + 0.2, JSON.stringify([a0, a1, a2, a3].map(v => +v.toFixed(2))))
  // 膜から残液へ
  const gap = await p.evaluate(async () => {
    const t = window.toron, out = [], draw = t.view.render.bind(t.view)
    for (const k of ['melt', 'part']) {
      window.lay(k, 6); t.speed = 0; window.now.melt()
      let blank = 0, seen = 0, wild = 0; const bare = {}
      for (let i = 0; i < 260; i++) {
        t.advance(); draw(1 / 120, i % 3 / 3, 1 / 120)
        const v = t.view, f = v.flows[0]
        if (f && f.melt.tick > 20 && f.melt.tick < 34) { seen++; if (!f.parts.some(q => q.film && q.mesh.visible) && ![...v.pools.values()].some(q => q.data.count)) blank++ }
        // 消えた高さごとに、膜かその高さ(載った塊ごと下がった先)の残液が必ず描かれている
        if (f && f.melt.tick > 20 && f.melt.tick < 34) for (const y of new Set(f.parts.filter(q => q.film).map(q => q.sheet.y0))) if (!f.parts.some(q => q.film && q.sheet.y0 === y && q.mesh.visible) && ![...v.pools].some(([h, q]) => h <= y && q.data.count)) bare[y] = (bare[y] ?? 0) + 1
        for (const q of v.pools.values()) for (let j = 0; j < q.data.verts * 3; j++) if (!Number.isFinite(q.data.pos[j])) wild++
      }
      // 残液があるまま、止めた状態で画質を替えてすぐ描く
      const lost = []
      for (const q of ['low', 'high', 'medium', 'high']) { t.applyQuality(q); t.layout(); draw(0, 1, 0); let n = 0, all = 0; for (const m of t.view.pools.values()) { all += m.data.count; for (let j = 0; j < m.data.verts * 3; j++) if (!Number.isFinite(m.data.pos[j])) n++ } lost.push([n, all > 0]) }
      out.push({ k, seen, blank, wild, lost, bare })
      t.speed = 1
    }
    return out
  })
  ok('膜から残液へ替わる間、どちらも描かれない画面がない', gap.every(g => g.seen > 10 && g.blank === 0 && g.wild === 0 && !Object.keys(g.bare).length), JSON.stringify(gap.map(g => [g.k, g.seen, g.blank, g.bare])))
  ok('残液があるまま画質を替えても、形が壊れず消えない', gap.every(g => g.lost.every(([n, on]) => n === 0 && on)), JSON.stringify(gap.map(g => g.lost)))
  // やり直し
  const clean = await p.evaluate(async () => {
    const t = window.toron; window.lay('part', 6); window.now.melt()
    await new Promise(r => setTimeout(r, 900)); t.startGame(5); await new Promise(r => setTimeout(r, 300))
    return { 面: t.stage.bonds.all.length, 首: t.stage.bonds.cores.length, 糸: t.view.threads.filter(q => q.mesh?.visible).length, 色: window.tint().used, 予定: t.audio.plans.length, 細部: t.audio.sticking.length, 記憶: t.audio.torn.size }
  })
  ok('やり直すと、触れていた時間・糸・混ざった色・音の予定が残らない', Object.values(clean).every(v => v === 0), JSON.stringify(clean))
  // 8割の盤面に置いたまま
  const full = await p.evaluate(async () => {
    const t = window.toron, wait = ms => new Promise(r => setTimeout(r, ms)); t.startGame(7)
    for (let y = 0; y < 5; y++) for (let z = 0; z < 4; z++) for (let i = 0; i < 2; i++) if (y < 4 || z < 3) { const b = t.game.board.add(y % 2 ? [[z, y, i * 2], [z, y, i * 2 + 1]] : [[i * 2, y, z], [i * 2 + 1, y, z]], (y * 3 + z + i) % 6); t.stage.place(b.id, b.cells, b.color) }
    // 供給を止め、盤面だけを残す
    if (t.game.piece) { t.stage.world.remove(t.game.piece.id); t.view.drop(t.game.piece.id); t.game.piece = null } t.game.phase = 'idle'
    const at = () => [t.stage.bonds.all.length, t.audio.voices.size + t.audio.sticking.length + t.audio.pouring.length, t.view.gl.info.memory.geometries, t.view.gl.info.memory.textures]
    await wait(3000); const a = at(), n = t.audio.stats.length + t.audio.fines.length; await wait(6000)
    return { a, b: at(), 新しい音: t.audio.stats.length + t.audio.fines.length - n }
  })
  ok('約8割の盤面で触れ続けても、接触の記録・音源・描画の部品が増えず、音も鳴らない', JSON.stringify(full.a) === JSON.stringify(full.b) && full.a[0] > 60 && full.b[1] === 0 && full.新しい音 === 0, JSON.stringify(full))
}

/** 置いていない間の小さな音。間を詰めた値に替え、実際の描画と音の時計で確かめる */
async function idle() {
  const p = await open({ viewport: { width: 700, height: 560 } }, '?lab')
  await p.keyboard.press('Shift'); await p.waitForFunction(() => window.toron.audio.ready)
  await p.evaluate(async () => {
    const t = window.toron, { IDLE } = await import('/src/tuning.ts')
    window.wait = ms => new Promise(r => setTimeout(r, ms)); window.IDLE = IDLE
    IDLE.first = [0.4, 0.4]; IDLE.gap = [1, 1]; IDLE.widen = 0; IDLE.twice = 1; IDLE.apart = [0.11, 0.11]
    t.startGame(7)
  })
  await hold(p)
  const empty = await p.evaluate(async () => { await wait(1500); return window.toron.audio.idles.length })
  await p.evaluate(() => window.toron.game.release(false)); await p.waitForFunction(() => window.toron.game.phase !== 'hold'); await hold(p)
  // 一粒目が鳴る直前から描画を0.14秒ふさぐ。遅れを取り戻す1回の描画で、二粒の時刻がまとめて過ぎる
  const r = await p.evaluate(async () => {
    const t = window.toron, q = t.audio
    await wait(6000)
    const calm = q.idles.slice()
    q.idles.length = 0
    let jams = 0, last = null
    const loop = () => {
      const left = q.idle.next === null ? 9 : q.idle.next - t.stage.world.time
      if (left < 0.02 && q.idle.next !== last) { last = q.idle.next; jams++; const e = performance.now() + 140; while (performance.now() < e); }
      if (!window.done) requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop); await wait(9000); window.done = true
    const gaps = l => l.flatMap((s, i) => (s.second && i ? [+(s.ctxSec - l[i - 1].ctxSec).toFixed(3)] : []))
    return { ふつう: gaps(calm), 詰まり: gaps(q.idles), ふさいだ回数: jams }
  })
  ok('空の箱では、小さな音は鳴らない', empty === 0, String(empty))
  ok('描画が追いついていれば、二粒は決めた間で続く', r.ふつう.length >= 3 && r.ふつう.every(d => d >= 0.109 && d <= 0.165), JSON.stringify(r.ふつう))
  ok('二粒の時刻を1回の描画でまとめて過ぎても、二粒は重ならない', r.ふさいだ回数 >= 5 && r.詰まり.every(d => d >= 0.109 && d <= 0.165), JSON.stringify(r))
  // 予定が残ったまま刻みが止まる経路。速度0、足した音の切り替え、一時停止
  for (const [name, off, on] of [['速度0', ['#lspeed', '0'], ['#lspeed', '1']], ['小さな音のなし・あり', ['#lidle', '1'], ['#lidle', '']]]) {
    const s = await p.evaluate(async ([off, on]) => {
      const t = window.toron, q = t.audio, pick = ([id, v]) => { const e = document.querySelector(id); e.value = v; e.dispatchEvent(new Event('change')) }
      IDLE.first = [0.4, 0.4]; IDLE.apart = [0.19, 0.19]
      const n = q.idles.at(-1); while (q.idles.at(-1) === n || !q.idle.pair) await wait(2)
      const last = q.idles.at(-1); IDLE.first = [3, 3]
      if (off[0] === '#lidle') pick(['#lspeed', '0'])
      const before = t.stage.world.time; pick(off)
      const left = [q.idle.pair, q.idle.next], cut = last.cut !== undefined || !q.idling.length
      await wait(300); const held = off[0] === '#lidle' || t.stage.world.time - before < 0.02
      pick(on); pick(['#lspeed', '1'])
      const from = t.stage.world.time; await wait(1500); const quiet = q.idles.at(-1) === last
      while (q.idles.at(-1) === last && t.stage.world.time - from < 6) await wait(20)
      return { left, cut, held, quiet, 次まで: +(q.idles.at(-1).sec - from).toFixed(2) }
    }, [off, on])
    ok(`検証画面の${name}: その場で引いて予定を捨て、戻すと静かな間を取り直す`, s.left.every(v => v === null) && s.cut && s.held && s.quiet && s.次まで >= 2.95 && s.次まで < 3.5, JSON.stringify(s))
  }
}

/** 対戦の試作(?battle)。相手は自動で、通信はしない */
async function battle() {
  const p = await open({ viewport: { width: 1440, height: 900 } }, '?battle'), set = (n, v) => p.selectOption(`#arena [name=${n}]`, v), before = await p.evaluate(() => localStorage.getItem('toron.v1'))
  const now = () => p.evaluate(() => { const t = window.toron, m = t.arena.match; return { 残り: m?.left, 板: t.game.owed, 印: document.querySelectorAll('#clock .due i').length, 段階: t.game.phase, 手: t.game.drops, 塊: t.game.board.blobs.size, 点: t.game.score } })
  const hold = n => p.waitForFunction(k => window.toron.game.phase === 'hold' && window.toron.game.drops >= k, n, { timeout: 20000 })
  await set('skill', 'idle'); await set('hold', '7'); await p.click('#play'); await hold(0)
  await p.click('#arena [data-junk="3"]'); await p.waitForTimeout(100); const a = await now()
  ok('来ている板が、落ちる前に枚数で見える', a.板 === 3 && a.印 === 3 && a.段階 === 'hold', JSON.stringify(a))
  await p.keyboard.press('Space'); await p.waitForFunction(() => window.toron.game.phase === 'junk', null, { timeout: 5000 })
  await hold(1); const t0 = Date.now(); await p.waitForTimeout(100); const b = await now()
  ok('手が着いたあとに3枚落ちて、箱に残る', b.塊 === 4 && b.板 === 0 && b.印 === 0 && b.点 === 10, JSON.stringify(b))
  ok('描いている柔体も、盤面と同じ数', await p.evaluate(() => [...window.toron.game.board.blobs.keys()].every(id => window.toron.stage.world.bodies.has(id))))
  // ラメは板だけに付く。箔を探すのをやめた画と比べて、板の所だけが変わる
  const glit = await p.evaluate(() => {
    const t = window.toron, v = t.view, gl = v.gl.getContext(), W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, u = v.mat.shade.uniforms.uFlakes, was = u.value
    const shot = n => { u.value = n; v.render(0, 1); const a = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, a); return a }, on = shot(was), off = shot(0); u.value = was
    let n = 0; for (let i = 0; i < on.length; i += 4) if (Math.abs(on[i] - off[i]) + Math.abs(on[i + 1] - off[i + 1]) + Math.abs(on[i + 2] - off[i + 2]) > 40) n++
    return { 変わった画素: n, 濃さ: [...v.views.values()].map(w => [w.body.color === 6, v.blobData[(256 * 4 + w.slot) * 4]]) }
  })
  ok('板にだけラメが付く', glit.変わった画素 > 3000 && glit.濃さ.filter(a => a[0]).length === 3 && glit.濃さ.every(([junk, k]) => k === (junk ? 1 : 0)), JSON.stringify(glit))
  await hold(2); const sec = (Date.now() - t0) / 1000
  ok('持ち時間の7秒が過ぎると、ひとりでに落ちる', sec > 6 && sec < 11, sec.toFixed(1))
  await p.keyboard.press('Escape'); const c = await now(); await p.waitForTimeout(700); const d = await now()
  ok('止めている間は、残り時間も止まる', c.残り === d.残り, `${c.残り} ${d.残り}`); await p.keyboard.press('Escape')
  // 相手の側の板。消したことにして送り、相手が受け取る
  await p.evaluate(() => { const t = window.toron; t.arena.heard({ type: 'attack', plates: 2 }) }); await p.waitForTimeout(100)
  ok('送った板が、あいての側に並ぶ', await p.evaluate(() => document.querySelectorAll('#rival .due i').length === 2))
  await set('skill', 'hard'); await p.waitForFunction(() => window.toron.arena.theirs.score >= 20, null, { timeout: 20000 })
  ok('自動のあいてが積み、点と絵が変わる', await p.evaluate(() => { const c = document.querySelector('#rival canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 250) n++; return n > 200 && document.querySelector('#rival b').textContent === String(window.toron.arena.theirs.score) }))
  await p.evaluate(() => { const t = window.toron; t.game.score = 5000; t.arena.match.left = 0.2 }); await p.waitForSelector('#over.open', { timeout: 15000 })
  ok('時間切れで勝ち負けが出る', await p.evaluate(() => document.querySelector('#over h2').textContent === 'かち' && /^あいて \d+$/.test(document.getElementById('rbest').textContent)))
  const saved = await p.evaluate(() => JSON.parse(localStorage.getItem('toron.v1') ?? '{}'))
  ok('対戦の点は、自己ベストに入らない', !saved.bestScore && !saved.bestCleared, `${before} → ${JSON.stringify(saved)}`)
  await p.click('#again'); await hold(0); const e = await now(); ok('もういちどで、新しい試合になる', e.残り > 170 && e.点 === 0 && e.塊 === 0, JSON.stringify(e))
  // 板の混じった層を消す。ラメは液と一緒に薄れ、あとの塊や液に残らない
  await p.evaluate(() => {
    const t = window.toron, g = t.game, put = (c, ...cells) => { const b = g.board.add(cells, c); t.stage.place(b.id, b.cells, b.color) }, sq = (x, z) => [[x, 0, z], [x + 1, 0, z], [x, 0, z + 1], [x + 1, 0, z + 1]]
    put(1, ...sq(2, 0)); put(3, ...sq(0, 2)); put(6, ...sq(2, 2)); g.hold('square', 0, { x: 0, z: 0 }); window.__k = []
    const f = () => { for (const w of t.view.flows) for (const q of w.parts) if (q.film) window.__k.push([q.data.body.color === 6, +t.view.blobData[(256 * 4 + q.slot) * 4].toFixed(3)]); if (window.__k) requestAnimationFrame(f) }; f()
  })
  await p.keyboard.press('Space'); await hold(1); const k = await p.evaluate(() => { const k = window.__k; window.__k = null; return k }), junk = k.filter(a => a[0]).map(a => a[1])
  ok('溶けると、ラメは液と一緒に薄れて消える', junk.length > 4 && junk[0] > 0.5 && junk.at(-1) === 0 && junk.every((v, i) => !i || v <= junk[i - 1]) && k.every(a => a[0] || a[1] === 0), JSON.stringify(junk))
  await p.keyboard.press('Escape'); await p.click('#home'); await p.waitForTimeout(200); ok('最初の画面では、対戦の表示を片づける', !(await p.isVisible('#clock')) && !(await p.isVisible('#rival')))
  await p.context().close()
  // どの画面でも、残り時間・あいて・ボタン・点が重ならない
  for (const [w, h, touch] of [[1440, 900, 0], [390, 844, 1], [844, 390, 1], [360, 640, 1]]) {
    const q = await open({ viewport: { width: w, height: h }, ...(touch ? { isMobile: true, hasTouch: true } : {}) }, '?battle'); await q.click('#play'); await q.waitForTimeout(600)
    await q.evaluate(() => { document.getElementById('score').textContent = '12,340'; const [b, a] = document.getElementById('gain').children; b.textContent = '+1,800'; a.textContent = '2れんさ 3面同時'; window.toron.game.receive(7) }); await q.waitForTimeout(200)
    const hit = await q.evaluate(() => { const e = ['#score', '#gain', '#clock b', '#clock .due', '#next', '#rival', '.tools', '#dock'].map(s => [s, document.querySelector(s).getBoundingClientRect()]), out = []; for (const [i, [a, r]] of e.entries()) { if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) out.push(`${a} 画面の外`); for (const [b, s] of e.slice(i + 1)) if (Math.min(r.right, s.right) - Math.max(r.left, s.left) > 1 && Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 1) out.push(`${a}×${b}`) } return out })
    ok(`${w}×${h}: 対戦の表示が重ならない`, !hit.length, hit.join(' ')); await q.context().close()
  }
  const s = await open({ viewport: { width: 900, height: 700 } }); ok('ひとり用の画面には、対戦のものが出ない', !(await s.evaluate(() => document.getElementById('clock') || document.getElementById('arena') || document.body.className))); await s.context().close()
}

/** 面が真正面を向くと、丸めの誤差で「1 − 向き」がわずかに負になる。めったに起きないので、誤差を大きくして必ず起こし、真っ黒に欠けないかを見る */
async function facing() {
  const f = await open({ viewport: { width: 1280, height: 800 } }, '?battle'); await f.selectOption('#arena [name=skill]', 'idle'); await f.selectOption('#arena [name=hold]', '0'); await f.click('#play'); await reach(f, ['hold'])
  for (const color of [6, 0]) {
    const r = await f.evaluate(async color => {
      const t = window.toron, g = t.game, v = t.view, gl = v.gl.getContext(), m = v.mat.shade, src = m.fragmentShader, W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, a = new Uint8Array(W * H * 4)
      for (const id of [...g.board.blobs.keys()]) { g.board.blobs.delete(id); t.stage.world.remove(id); v.drop(id) }
      for (const [x, z] of [[0, 0], [2, 0], [0, 2], [2, 2]]) { const b = g.board.add([[x, 0, z], [x + 1, 0, z], [x, 0, z + 1], [x + 1, 0, z + 1]], color); t.stage.place(b.id, b.cells, b.color) }
      v.rig.top = true; v.setFade(g.piece.id, 0, true); await new Promise(r => setTimeout(r, 1500))
      const black = s => { m.fragmentShader = s; m.needsUpdate = true; v.render(0, 1); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, a); let n = 0; for (let i = 0; i < a.length; i += 4) if (!(a[i] | a[i + 1] | a[i + 2])) n++; return n }
      let 式 = 0; const off = src.replace(/-dot\(rd, [NF]\)/g, d => { 式++; return `(${d} * 1.0001)` }), out = { ふだん: black(src), 誤差: black(off), 式 }; black(src); return out
    }, color)
    ok(`${color === 6 ? '黒い板' : '色のゼリー'}は、面が真正面を向いても欠けない`, r.式 === 2 && !r.ふだん && !r.誤差, JSON.stringify(r))
  }
  await f.context().close()
}

/** 次に出てくるゼリーの表示 */
async function next() {
  const near = (a, b, d) => a.every((v, i) => Math.abs(v - b[i]) <= d)
  for (const [w, h, touch, wide] of [[1440, 900, 0, 5], [700, 560, 0, 4], [390, 844, 1, 5], [844, 390, 1, 4], [360, 640, 1, 4], [1280, 800, 0, 7], [390, 844, 1, 7]]) {
    const name = `${w}×${h}${wide > 5 ? ` 箱${wide}` : ''}`, p = await open({ viewport: { width: w, height: h }, ...(touch ? { isMobile: true, hasTouch: true } : {}) })
    ok(`${name}: 最初の画面には出ない`, !(await p.isVisible('#next')) && await p.evaluate(() => window.toron.view.nextSize === 0))
    if (wide > 4) await p.click(`#wide label:has([value="${wide}"])`)
    await p.click('#play'); await hold(p); await p.evaluate(() => { document.getElementById('score').textContent = '12,340'; const [b, a] = document.getElementById('gain').children; b.textContent = '+1,800'; a.textContent = '2れんさ 3面同時' }); await p.waitForTimeout(700)
    // 描いたゼリーの、画面での範囲と形の番号。箱の回転や真上の視点でも、枠から出ず、ほかの物に隠れない
    const look = () => p.evaluate(() => {
      const t = window.toron, n = t.view.next, c = t.view.rig.cam, v = c.position.clone(), r = document.getElementById('next').getBoundingClientRect(), b = [9e9, 9e9, -9e9, -9e9]
      for (let i = 0; i < n.pos.length; i += 3) { v.fromArray(n.pos, i).project(c); const x = (v.x + 1) / 2 * innerWidth, y = (1 - v.y) / 2 * innerHeight; b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y) }
      return { b, 枠: [r.left, r.top, r.right, r.bottom], 濃さ: n.fade }
    })
    const seen = async () => { const { b } = await look(); return p.evaluate(async b => { const t = window.toron, gl = t.view.gl.getContext(), W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, was = t.view.render.bind(t.view); const shot = on => new Promise(r => { t.view.render = (...a) => { const m = t.view.next?.mesh, k = t.nextCell; if (!on) t.view.nextSize = 0; was(...a); const x0 = Math.floor(b[0] / innerWidth * W), y0 = Math.floor((1 - b[3] / innerHeight) * H), w = Math.ceil((b[2] - b[0]) / innerWidth * W), h = Math.ceil((b[3] - b[1]) / innerHeight * H), q = new Uint8Array(w * h * 4); gl.readPixels(x0, y0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, q); t.view.render = was; r(q) } }); const A = await shot(true), B = await shot(false); let n = 0; for (let i = 0; i < A.length; i += 4) if (Math.abs(A[i] - B[i]) + Math.abs(A[i + 1] - B[i + 1]) + Math.abs(A[i + 2] - B[i + 2]) > 40) n++; await new Promise(r => setTimeout(r, 700)); return n / (A.length / 4) }, b) }
    const inside = ({ b, 枠: f }) => b[0] >= f[0] - 2 && b[1] >= f[1] - 2 && b[2] <= f[2] + 2 && b[3] <= f[3] + 2, all = []
    for (const s of ['line', 'corner', 'ell', 'zig', 'square']) { await p.evaluate(s => { window.toron.game.next = { shape: s, color: 1 } }, s); await p.waitForTimeout(450); const l = await look(); all.push([s, inside(l), l.b.map(Math.round).join()]) }
    ok(`${name}: どの形も枠に収まる`, all.every(a => a[1]), JSON.stringify(all.filter(a => !a[1])))
    const a = await look(); await p.click('[data-do=right]'); await p.waitForTimeout(900); const b = await look(), mid = q => [(q.b[0] + q.b[2]) / 2, (q.b[1] + q.b[3]) / 2]
    ok(`${name}: 箱を回しても同じ場所に出る`, near(mid(a), mid(b), 4) && inside(b), JSON.stringify([mid(a), mid(b)]))
    const flat = await seen(); await p.click('[data-do=top]'); await p.waitForTimeout(1000); const top = await look(), over = await seen()
    ok(`${name}: 真上から見ても、箱に隠れず枠に収まる`, inside(top) && flat > 0.3 && over > 0.3, `${flat.toFixed(2)} ${over.toFixed(2)}`)
    const hit = await p.evaluate(() => { const e = ['#score', '#gain', '.tools', '#dock', '#next'].map(s => [s, document.querySelector(s).getBoundingClientRect()]), n = e.pop()[1]; return e.filter(([, r]) => Math.min(r.right, n.right) - Math.max(r.left, n.left) > 1 && Math.min(r.bottom, n.bottom) - Math.max(r.top, n.top) > 1).map(v => v[0]) })
    ok(`${name}: 点・加点・ボタンと重ならない`, !hit.length, hit.join(' '))
    if (w === 1440) {
      // 見せたとおりに出てくる
      await p.click('[data-do=top]'); const list = []
      for (let i = 0; i < 3; i++) { const told = await p.evaluate(() => ({ ...window.toron.game.next })), n = await p.evaluate(() => window.toron.game.drops); await p.keyboard.press('Space'); await p.waitForFunction(n => window.toron.game.drops > n && window.toron.game.phase === 'hold', n, { timeout: 9000 }); await p.waitForTimeout(100); list.push(await p.evaluate(t => { const g = window.toron.game, v = window.toron.view.next.body; return g.piece.shape === t.shape && g.piece.color === t.color && v.color === g.next.color && window.toron.view.next.body.cells.length > 1 }, told)) }
      ok('見せたとおりの形と色が、次に出てくる', list.every(Boolean), String(list))
      await p.keyboard.press('Escape'); await p.waitForTimeout(150); ok('止めている間は引っ込む', !(await p.isVisible('#next')) && await p.evaluate(() => !window.toron.view.next.mesh.visible)); await p.keyboard.press('Escape'); await p.waitForTimeout(700)
      ok('続けると戻る', await p.isVisible('#next') && (await look()).濃さ === 1)
      const slots = await p.evaluate(() => { const v = window.toron.view, n = v.freeSlots.length; for (let i = 0; i < 40; i++) v.setNext([[0, 0, 0], [1, 0, 0]], i % 6); v.setQuality('low'); const m = v.freeSlots.length; v.setQuality('high'); return [n, m, v.freeSlots.length] }); await p.waitForTimeout(300)
      ok('何度替えても、画質を変えても、入れ物は一つしか使わない', new Set(slots).size === 1, String(slots))
      await p.keyboard.press('Escape'); await p.click('#home'); await p.waitForTimeout(200); ok('最初の画面へ戻ると消える', !(await p.isVisible('#next')) && await p.evaluate(() => window.toron.view.next === null))
    }
    await p.context().close()
  }
}

/** 友だちとの対戦で、開き直し・切断・時間切れ・裏へ回したとき。npm run room も動かしておく */
async function comeback() {
  if ((await fetch('http://localhost:5178/room').catch(() => null))?.status !== 403) { ok('npm run room が動いている', false); return }
  const VIEW = { viewport: { width: 700, height: 560 } }, [a, b] = [await open(VIEW), await open(VIEW)], SEC = 20
  const text = (p, s) => p.evaluate(s => document.querySelector(s).innerText.replace(/\s+/g, ' ').trim(), s), over = p => p.waitForSelector('#over:visible', { timeout: 40000 }), both = f => Promise.all([f(a), f(b)])
  const playing = (p, n) => p.waitForFunction(n => window.toron?.arena?.match === n && !window.toron.arena.over && window.toron.game.phase === 'hold', n, { timeout: 15000 }), wait = ms => a.waitForTimeout(ms)
  const cut = p => p.evaluate(() => { const l = window.toron.arena.link, o = l.open.bind(l); l.open = () => {}; l.ws.close(); window.join = () => { l.open = o; l.open() } }), join = p => p.evaluate(() => window.join())
  // 試合の長さは、手元の部屋だけが聞き入れる
  await a.route('**/room?*', r => r.continue({ url: `${r.request().url()}&sec=${SEC}` }))
  await a.click('#versus'); await a.click('#make'); await a.waitForSelector('#invite:visible'); const url = `http://localhost:5178/?room=${await text(a, '.number')}`
  await b.goto(url); await both(p => p.waitForSelector('#ready:visible', { timeout: 15000 }))

  // 準備を済ませて開き直している間に、あいても準備した
  await a.click('#ready'); await wait(300); await a.goto('about:blank'); await wait(300); await b.click('#ready'); await wait(300); await a.goto(url); await both(p => playing(p, 1))
  const s = p => p.evaluate(() => ({ 種: window.toron.game.seed, 秒: (window.toron.arena.endAt - performance.now()) / 1000 })), [x, y] = await both(s)
  ok('準備したまま開き直しても、同じ並び、同じ残り時間で始まる', x.種 === y.種 && Math.abs(x.秒 - y.秒) < 0.5 && x.秒 < SEC, JSON.stringify([x, y]))
  const clock = await a.evaluate(async () => { const real = Date.now, read = async d => { Date.now = () => real() + d; await new Promise(r => setTimeout(r, 150)); return document.querySelector('#clock b').textContent }, out = [await read(0), await read(6e4), await read(-6e4)]; Date.now = real; return out }), [t0, ...after] = clock.map(t => +t.split(':')[0] * 60 + +t.split(':')[1])
  ok('端末の時計を直しても、残り時間は変わらない', after.every(t => t0 - t >= 0 && t0 - t <= 1), JSON.stringify(clock))
  await b.keyboard.press('Space'); await b.waitForFunction(() => window.toron.game.score === 10)
  // 眠っていた端末の時計の遅れは、画面へ戻ったときに直る
  await a.evaluate(() => { window.toron.arena.endAt += 5000; document.dispatchEvent(new Event('visibilitychange')) }); await wait(300); ok('遅れた時計は、戻ったときに部屋の残り時間へそろう', Math.abs((await s(a)).秒 - (await s(b)).秒) < 0.5)
  const late = await a.evaluate(async () => { const t = window.toron, g = t.game; t.arena.endAt = performance.now() - 1; t.act('drop'); const now = [g.phase, g.score, g.drops]; await new Promise(r => setTimeout(r, 1500)); return { now, then: [g.phase, g.score, g.drops], over: document.querySelector('#over').classList.contains('open') } })
  ok('終わりの時刻を過ぎたら、描画の前に押した手も受け付けない', String(late.now) === 'over,0,0' && String(late.then) === 'over,0,0', JSON.stringify(late)); ok('片方だけ早く終わっても、部屋の時刻までは決まらない', !late.over && !(await b.isVisible('#over')))
  await both(over); ok('時間切れは、点の高い方がかち', /^まけ スコア 0 あいて [1-9]0/.test(await text(a, '#over')) && /^かち スコア [1-9]0 あいて 0/.test(await text(b, '#over')), `${await text(a, '#over')} | ${await text(b, '#over')}`)

  // 切れている間の「もういちど」と降参は、つなぎ直したときに届く
  await cut(a); await a.click('#again'); await b.click('#again'); await wait(300); await join(a); await both(p => playing(p, 2)); ok('切れている間に押した「もういちど」が届く', true)
  await cut(a); await a.keyboard.press('Escape'); await a.click('#quit'); await wait(500); ok('届くまでは、どちらも続く', !(await a.isVisible('#over')) && !(await b.isVisible('#over')))
  await join(a); await both(over); ok('切れている間の降参が届く', /^まけ/.test(await text(a, '#over')) && /^かち.*あいてが降参しました/.test(await text(b, '#over')), await text(b, '#over'))
  await a.click('#again'); await b.click('#again'); await both(p => playing(p, 3)); await wait(400); ok('前の降参で、次の試合は終わらない', !(await a.isVisible('#over')) && !(await b.isVisible('#over')))

  // 試合の途中で読み込み直す
  await wait(1500); await a.goto(url); await both(over); ok('読み込み直して負けた側にも、結果が出る', /^まけ スコア 0 あいて 0 つながりが切れました/.test(await text(a, '#over')) && /^かち.*あいてが離れました/.test(await text(b, '#over')), `${await text(a, '#over')} | ${await text(b, '#over')}`)
  await a.click('#again'); await b.click('#again'); await both(p => playing(p, 4)); ok('そのまま、もういちど遊べる', await a.evaluate(() => window.toron.game.score === 0 && window.toron.game.piece !== null))
  await a.keyboard.press('Space'); await a.waitForFunction(() => window.toron.game.score === 10); await wait(100); await a.goto(url); await both(over); ok('一手置いてすぐの読み込み直しも、空の箱で続けさせない', /^まけ スコア 10/.test(await text(a, '#over')) && /^かち/.test(await text(b, '#over')), await text(a, '#over'))

  // 設定を開いたまま裏へ回し、戻って閉じる
  await a.click('#again'); await b.click('#again'); await both(p => playing(p, 5)); await a.mouse.click(5, 300); await a.waitForFunction(() => window.toron.audio.ready, null, { timeout: 15000 })
  const hide = on => a.evaluate(on => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => on }); document.dispatchEvent(new Event('visibilitychange')) }, on), quiet = () => a.evaluate(() => window.toron.audio.suspended)
  await a.keyboard.press('Escape'); await hide(true); await wait(350); await a.evaluate(() => dispatchEvent(new Event('focus'))); const away = await quiet(); await hide(false); await wait(300); const back = await quiet(); await a.click('#resume'); await wait(200)
  ok('設定を開いたまま裏へ回しても、戻れば音が出る', away && !back && !(await quiet()), `${away} ${back}`)
  await a.context().close(); await b.context().close()
}

/** 引っ越す前の住所からの引き継ぎで、どこから来たかがわからないとき */
async function carry() {
  const hash = '#carry=' + encodeURIComponent(JSON.stringify({ bestScore: 1230, bestScore5: 400, wide: 5 })), best = p => p.evaluate(() => JSON.parse(localStorage.getItem('toron.v1') ?? '{}').bestScore ?? 0), offer = p => p.locator('#start button', { hasText: '前の記録を引き継ぐ' })
  for (const [w, h] of [[1440, 900], [360, 640], [844, 390]]) {
    const p = await open({ viewport: { width: w, height: h } }, hash), box = await offer(p).boundingBox(), above = await p.locator('#versus').boundingBox()
    ok(`${w}×${h}: 引き継ぐかを選べて、画面に収まる`, !!box && box.y >= above.y + above.height - 1 && box.y + box.height <= h && box.x >= 0 && !p.url().includes('carry') && (await best(p)) === 0, JSON.stringify(box))
    if (w === 1440) { await offer(p).click(); await p.waitForTimeout(200); ok('選ぶと、記録と広さが移り、ボタンは消える', (await best(p)) === 1230 && !(await offer(p).count()) && await p.evaluate(() => document.querySelector('#wide input:checked').value === '5')) }
    await p.context().close()
  }
  const p = await open(undefined, '#carry=%E3%81'); ok('読めないときは、引き継げなかったと知らせる', await p.evaluate(() => document.getElementById('say').classList.contains('on') && /引き継げませんでした/.test(document.getElementById('say').textContent))); await p.context().close()
}

/** いまの曲。大きさは、曲の出口で実際に測った約0.17秒分 */
const song = p => p.evaluate(async () => {
  const a = window.toron.audio
  // つないだ直後の測定器は、まだ空
  if (a.ctx && !window.ear) { window.ear = a.ctx.createAnalyser(); window.ear.fftSize = 8192; a.tunes.connect(window.ear); await new Promise(r => setTimeout(r, 200)) }
  const s = a.bgm.state
  const x = new Float32Array(8192); window.ear?.getFloatTimeDomainData(x)
  return { 曲: s.tune, 鳴: s.playing, 位置: +s.pos.toFixed(2), 数: s.voices, 大きさ: a.ctx?.state === 'running' ? Math.sqrt(x.reduce((q, v) => q + v * v, 0) / x.length) : 0 }
})
const playsSong = (p, tune) => p.waitForFunction(t => { const s = window.toron.audio.bgm.state; return s.playing && s.tune === t }, tune, { timeout: 15000 })
/** 画面が裏へ回った、戻ったと伝える */
const hidden = (p, on) => p.evaluate(on => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => on }); document.dispatchEvent(new Event('visibilitychange')); if (!on) dispatchEvent(new Event('focus')) }, on)
const silent = s => !s.鳴 && !s.数 && s.大きさ < 1e-5
const songsAsked = p => { const l = []; p.on('request', r => { const m = /(jelly-cafe|prism-rally)/.exec(r.url()); if (m) l.push(m[1]) }); return l }

/** ひとり用の曲。選び方、止める・続ける・やり直す・終える、音量 */
async function bgm() {
  const VIEW = { viewport: { width: 700, height: 560 } }, p = await open(VIEW), asked = songsAsked(p), wait = ms => p.waitForTimeout(ms), all = []
  await p.mouse.click(690, 300); await sounds(p); await wait(400); ok('最初の画面では、曲を読み込みも鳴らしもしない', !asked.length && silent(await song(p)))
  for (const wide of [4, 5]) {
    await p.click(`#wide label:has([value="${wide}"])`); await p.click('#play'); await playsSong(p, 'solo'); const at = (await song(p)).位置; await wait(1200); const s = await song(p)
    ok(`${wide}×${wide}: ひとり用は Jelly Café が先頭から鳴る`, asked.join() === 'jelly-cafe' && at < 0.6 && s.位置 > 1 && s.数 === 1 && s.大きさ > 1e-3, JSON.stringify([asked, at, s]))
    await p.keyboard.press('Escape'); await wait(350); const h = await song(p); await wait(500); await p.keyboard.press('Escape'); await playsSong(p, 'solo'); const r = await song(p); await wait(300)
    ok('  一時停止で止まり、つづけると同じ位置から', silent(h) && r.位置 >= h.位置 && r.位置 - h.位置 < 0.35 && (await song(p)).大きさ > 1e-3, JSON.stringify([h, r]))
    await hidden(p, true); await wait(350); const g = await song(p); await hidden(p, false); await wait(400); const b = await song(p); await p.click('#resume'); await playsSong(p, 'solo'); const c = await song(p)
    ok('  裏へ回すと止まり、戻しただけでは鳴らず、つづけると続きから', silent(g) && silent(b) && b.位置 === g.位置 && c.位置 - g.位置 < 0.35, JSON.stringify([g, b, c]))
    await p.evaluate(async () => { for (let i = 0; i < 7; i++) { window.toron.setPaused(true); document.getElementById('restart').click(); await new Promise(r => setTimeout(r, i % 2 ? 60 : 5)) } }); await wait(500); const m = await song(p)
    ok('  やり直しを連打しても、先頭から一つだけ', m.鳴 && m.数 === 1 && m.位置 < 0.9, JSON.stringify(m))
    if (wide === 4) { await p.keyboard.press('Escape'); await p.click('#home') }
  }
  // 音量。BGMだけ0なら効果音は残り、ミュートは両方に効く
  const gains = () => p.evaluate(() => { const a = window.toron.audio; return [a.master.gain.value, a.tunes.gain.value, a.stats.length].map(v => +v.toFixed(3)) }), slide = v => p.evaluate(v => { const e = document.getElementById('bgm'); e.value = v; e.dispatchEvent(new Event('input')) }, v)
  ok('BGMの初期値は25', await p.evaluate(() => document.getElementById('bgm').value === '25'))
  await slide(0); await wait(500); const off = await song(p), n0 = (await gains())[2]; await hold(p); await p.keyboard.press('Space'); await wait(900); const [sfx, , n1] = await gains()
  ok('BGMを0にすると曲だけが止まり、着地の音は鳴る', silent(off) && sfx > 0.8 && n1 > n0, JSON.stringify([off, sfx, n0, n1]))
  await slide(60); await playsSong(p, 'solo'); await wait(500); const up = await song(p); ok('上げるとその場で、続きから鳴る', up.大きさ > 1e-3 && up.位置 > off.位置 && up.位置 - off.位置 < 1.2, JSON.stringify([off, up]))
  await p.click('#mute'); await wait(400); const [m1, m2] = await gains(), mute = await song(p); await p.click('#mute'); await wait(400); const [u1, u2] = await gains()
  ok('ミュートは両方を消し、戻してもBGMの値は残る', m1 < 0.001 && m2 < 0.001 && mute.大きさ < 1e-4 && u1 > 0.8 && u2 > 0.8 && await p.evaluate(() => window.toron.saved.bgmVolume === 0.6 && document.getElementById('bgm').value === '60'), JSON.stringify([m1, m2, u1, u2]))
  // 終わり。引いたあとは、結果でも盤面を眺めても鳴らない
  await p.evaluate(() => { const g = window.toron.game; g.stuck = true; g.end() }); await wait(250); const fade = await song(p); await p.waitForSelector('#over.open'); await wait(300); all.push(await song(p)); await p.click('#look'); await wait(400); all.push(await song(p))
  await p.click('#replay'); await playsSong(p, 'solo'); const again = await song(p)
  ok('終わると引いて消え、眺めても鳴らず、もういちどで先頭から', !fade.鳴 && fade.数 === 1 && fade.大きさ > 1e-4 && all.every(silent) && again.位置 < 0.6, JSON.stringify([fade, ...all, again]))
  await p.keyboard.press('Escape'); await p.click('#home'); await wait(500); ok('最初の画面へ戻ると鳴らない', silent(await song(p)))
  await slide(0); await p.reload(); await p.waitForFunction(() => document.documentElement.dataset.ready); await sounds(p).catch(() => {}); asked.length = 0; await p.click('#play'); await hold(p); await wait(800)
  ok('0は読み込み直しても残り、曲を読み込まない', !asked.length && silent(await song(p)) && await p.evaluate(() => document.getElementById('bgm').value === '0')); await p.context().close()
}

/** 自動対戦の曲と、鳴らさない検証場。自動対戦は止まる遊びなので、曲も一緒に止まる */
async function bgmArena() {
  const VIEW = { viewport: { width: 700, height: 560 } }, q = await open(VIEW, '?battle'), got = songsAsked(q)
  for (const wide of [4, 5]) {
    await q.click(`#wide label:has([value="${wide}"])`); await q.selectOption('#arena [name=rule]', wide === 4 ? 'junk' : 'score'); await q.click('#play'); await playsSong(q, 'duel'); await q.waitForTimeout(800); const s = await song(q)
    await q.keyboard.press('Escape'); await q.waitForTimeout(350); const h = await song(q); await q.keyboard.press('Escape'); await playsSong(q, 'duel'); const r = await song(q)
    ok(`自動対戦 ${wide}×${wide}: Prism Rally が鳴り、止めると曲も止まる`, got.join() === 'prism-rally' && s.大きさ > 1e-3 && s.数 === 1 && silent(h) && r.位置 - h.位置 < 0.35, JSON.stringify([got, s, h, r]))
    await q.evaluate(() => { const t = window.toron; t.game.close(); t.arena.match.left = 0.01 }); await q.waitForSelector('#over.open', { timeout: 15000 }); await q.waitForTimeout(300); const e = await song(q); await q.click('#again'); await playsSong(q, 'duel'); const n = await song(q)
    ok('  決着で消え、もういちどで先頭から', silent(e) && n.位置 < 0.6 && n.数 === 1, JSON.stringify([e, n])); await q.keyboard.press('Escape'); await q.click('#home'); await q.waitForTimeout(300)
  }
  await q.context().close()
  const lab = await open(VIEW, '?lab'), none = songsAsked(lab); await lab.keyboard.press('Space'); await lab.waitForTimeout(1200); await lab.evaluate(() => window.toron.startGame(4)); await lab.waitForTimeout(600); ok('検証場では鳴らない', !none.length && silent(await song(lab))); await lab.context().close()
}

/** 曲が読めない・遅いときと、つなぎ目 */
async function bgmEdges() {
  const VIEW = { viewport: { width: 700, height: 560 } }
  for (const [name, answer] of [['届かない', r => r.abort()], ['壊れている', r => r.fulfill({ status: 200, contentType: 'audio/mpeg', body: 'x'.repeat(2000) })]]) {
    const c = await browser.newContext(VIEW), p = await c.newPage(); let n = 0; p.on('pageerror', e => ok('例外なし', false, e.message)); await p.route(/(jelly-cafe|prism-rally)[^/]*\.mp3$/, r => { n++; return answer(r) })
    await p.goto('http://localhost:5178/'); await p.waitForFunction(() => document.documentElement.dataset.ready); await p.click('#play'); await sounds(p); await hold(p); await p.keyboard.press('Space'); await p.waitForTimeout(900); await hold(p)
    const s = await p.evaluate(() => { const a = window.toron.audio; return { 音: a.stats.length, 失敗: a.failed, 点: window.toron.game.score, 知らせ: document.getElementById('say').textContent } })
    ok(`曲のファイルが${name}: 音と遊びはそのまま、失敗も知らせない`, s.音 > 0 && !s.失敗 && s.点 >= 10 && !/読み込めません/.test(s.知らせ) && n === 1 && silent(await song(p)), JSON.stringify([s, n])); await c.close()
  }
  const d = await open(VIEW); await d.route(/jelly-cafe[^/]*\.mp3$/, async r => { await new Promise(q => setTimeout(q, 1500)); await r.continue() })
  await d.click('#play'); await d.waitForTimeout(400); const t0 = await d.evaluate(() => window.toron.game.tickCount); await d.keyboard.press('Escape'); await d.click('#home'); await d.waitForTimeout(1900); const left = await song(d)
  ok('読み込みを待たずに遊びが進み、その間に離れたら鳴らない', t0 > 5 && silent(left) && await d.evaluate(() => window.toron.audio.bgm.songs.size === 1), JSON.stringify([t0, left]))
  await d.click('#play'); await playsSong(d, 'solo'); ok('次の局では、先頭から鳴る', (await song(d)).位置 < 0.6)

  // 本番と同じファイルと繰り返し方で6周ぶんを書き出し、つなぎ目の空白・段差・ずれを見る
  for (const [name, tune] of [['Jelly Café', 'solo'], ['Prism Rally', 'duel']]) {
    const r = await d.evaluate(async tune => {
      const b = window.toron.audio.bgm, { BGM } = await import(performance.getEntriesByType('resource').map(r => r.name).find(n => /\/src\/tuning\.ts/.test(n)))
      b.want = { round: -1, tune, state: 'ready' }; b.missed = false; if (!b.songs.has(tune)) b.load(tune); while (!b.songs.has(tune)) await new Promise(r => setTimeout(r, 30))
      const buf = b.songs.get(tune), sr = buf.sampleRate, L = BGM.loopSec * sr, first = Math.round((BGM.loopFrom + BGM.loopSec) * sr), ctx = new OfflineAudioContext(2, first + L * 5, sr), s = ctx.createBufferSource()
      s.buffer = buf; s.loop = true; s.loopStart = BGM.loopFrom; s.loopEnd = BGM.loopFrom + BGM.loopSec; s.connect(ctx.destination); s.start()
      const x = (await ctx.startRendering()).getChannelData(0), jump = i => Math.abs(x[i + 1] - 2 * x[i] + x[i - 1]), rms = (a, n) => { let q = 0; for (let i = a; i < a + n; i++) q += x[i] ** 2; return Math.sqrt(q / n) }, out = []
      for (let k = 0; k < 5; k++) {
        const at = first + k * L, near = Array.from({ length: 4000 }, (_, i) => jump(at - 2000 + i)).sort((a, b) => a - b), here = Math.max(...[-2, -1, 0, 1, 2].map(i => jump(at + i)))
        let off = 0, all = 0; if (k) for (let i = -sr; i < sr; i += 3) { off += (x[at + i] - x[at + i - L]) ** 2; all += x[at + i] ** 2 }
        out.push({ 段差: +(here / near[3990]).toFixed(2), 前: +rms(at - sr * 0.05, sr * 0.05).toFixed(4), 後: +rms(at, sr * 0.05).toFixed(4), 頭: Math.min(...Array.from({ length: 20 }, (_, i) => rms(at - BGM.loopFrom * sr + (i - 10) * sr * 0.02 | 0, sr * 0.02 | 0))), 周のずれ: +Math.sqrt(off / (all || 1)).toFixed(5) })
      }
      return { 長さ: buf.duration, out }
    }, tune)
    ok(`${name}: 6周つないでも、段差・空白・拍のずれがない`, r.長さ >= 24.95 && r.out.every(o => o.段差 < 1.5 && o.頭 > 0.003 && o.前 > 0.003 && o.後 > 0.003 && o.周のずれ < 0.001), JSON.stringify(r))
  }
  await d.context().close()
}

/** BGMの設定。以前の保存、別のタブ、画面ごとの並び */
async function bgmSettings() {
  const c = await browser.newContext({ viewport: { width: 900, height: 700 } }), [a, b] = [await c.newPage(), await c.newPage()]
  await a.goto('http://localhost:5178/'); await a.evaluate(() => localStorage.setItem('toron.v1', '{"bestScore":1230,"volume":0.5,"guided":true}'))
  for (const q of [a, b]) { await q.goto('http://localhost:5178/'); await q.waitForFunction(() => document.documentElement.dataset.ready) }
  const old = await a.evaluate(() => { const s = window.toron.saved; return [s.bgmVolume, s.bestScore, s.volume, document.getElementById('bgm').value].join() })
  await b.evaluate(() => { const e = document.getElementById('bgm'); e.value = 0; e.dispatchEvent(new Event('input')) }); await a.waitForTimeout(300); const now = await a.evaluate(() => { const s = window.toron.saved, w = JSON.parse(localStorage.getItem('toron.v1')); return [s.bgmVolume, document.getElementById('bgm').value, w.bestScore, w.volume].join() })
  ok('以前の保存には初期値を補い、別のタブで替えた値が届き、記録は残る', old === '0.25,1230,0.5,25' && now === '0,0,1230,0.5', `${old} / ${now}`); await c.close()

  for (const [w, h, touch] of [[1280, 800, 0], [320, 568, 1], [568, 320, 1], [390, 844, 1], [844, 390, 1]]) {
    const p = await open({ viewport: { width: w, height: h }, ...(touch ? { isMobile: true, hasTouch: true } : {}) }); await (touch ? p.tap('#play') : p.click('#play')); await hold(p); await p.evaluate(() => window.toron.setPaused(true)); await p.waitForTimeout(300)
    const bad = await p.evaluate(() => { const e = [...document.querySelectorAll('#resume, .settings label, #restart, #home')].map(e => [e.textContent.slice(0, 5), e.getBoundingClientRect()]), out = []; for (const [i, [a, r]] of e.entries()) { if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) out.push(`${a} 画面の外`); if (r.height < 43.9) out.push(`${a} 低い ${r.height}`); for (const [b, s] of e.slice(i + 1)) if (Math.min(r.right, s.right) - Math.max(r.left, s.left) > 1 && Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 1) out.push(`${a}×${b}`) } return out })
    const r = await p.locator('#bgm').boundingBox(), to = [r.x + r.width * 0.8, r.y + r.height / 2]; await (touch ? p.touchscreen.tap(...to) : p.mouse.click(...to)); const v = await p.evaluate(() => [window.toron.saved.bgmVolume, window.toron.audio.bgm.volume, window.toron.saved.volume])
    ok(`${w}×${h}: 設定が重ならず収まり、${touch ? '指' : 'マウス'}でBGMだけを替えられる`, !bad.length && v[0] > 0.7 && v[0] < 0.95 && v[1] === v[0] && v[2] === 0.8, `${bad.join(' ')} ${v}`)
    if (process.argv[2]) await p.screenshot({ path: `${process.argv[2]}bgm-${w}x${h}.png` }); await p.context().close()
  }
}

/** 友だちとの対戦の曲。npm run room も動かしておく */
async function bgmRooms() {
  if ((await fetch('http://localhost:5178/room').catch(() => null))?.status !== 403) { ok('npm run room が動いている', false); return }
  const VIEW = { viewport: { width: 700, height: 560 } }, [a, b] = [await open(VIEW), await open(VIEW)], asked = songsAsked(a), wait = ms => a.waitForTimeout(ms), both = f => Promise.all([f(a), f(b)])
  const playing = (p, n) => p.waitForFunction(n => window.toron?.arena?.match === n && !window.toron.arena.over && window.toron.game.phase === 'hold', n, { timeout: 15000 }), over = p => p.waitForSelector('#over:visible', { timeout: 20000 })
  const enter = async (wide, rule) => {
    await a.click('#versus'); await a.click(`#lobby label:has([value="${wide}"])`); await a.click(`#lobby label:has([value="${rule}"])`); await a.click('#make'); await a.waitForSelector('#invite:visible'); await wait(250); const s = [await song(a)]
    await b.goto(`http://localhost:5178/?room=${await a.evaluate(() => document.querySelector('.number').textContent)}`); await both(p => p.waitForSelector('#ready:visible', { timeout: 15000 })); await a.click('#ready'); await wait(250); s.push(await song(a)); await b.click('#ready'); return s
  }
  await a.click('#play'); await playsSong(a, 'solo'); await a.keyboard.press('Escape'); await a.click('#home'); await wait(300)
  const quiet = await enter(4, 'junk'); await a.waitForSelector('#count:visible'); await wait(1500); const count = await song(a), ready = await a.evaluate(() => window.toron.audio.bgm.songs.has('duel')); await playing(a, 1); await playsSong(a, 'duel'); const s0 = await song(a)
  ok('入口・待機室・数えている間は鳴らず、曲の用意だけ済ませる', quiet.every(silent) && silent(count) && ready, JSON.stringify([quiet, count])); ok('始まると Prism Rally が先頭から鳴る', s0.位置 < 0.6 && s0.数 === 1 && asked.join() === 'jelly-cafe,prism-rally', JSON.stringify([s0, asked]))
  /** f の間も、頭に戻らず途切れずに進んだか */
  const goes = async f => { const t = performance.now(), x = await song(a); await f(); const y = await song(a), d = y.位置 - x.位置 - (performance.now() - t) / 1000; return [y.鳴 && y.数 === 1 && y.大きさ > 1e-3 && Math.abs(d) < 0.35, +d.toFixed(2)] }
  const cut = () => a.evaluate(() => { const l = window.toron.arena.link, o = l.open.bind(l); l.open = () => {}; l.ws.close(); window.join = () => { l.open = o; l.open() } })
  const on = [await goes(async () => { await a.keyboard.press('Escape'); await a.evaluate(() => dispatchEvent(new Event('blur'))); await wait(600); await a.evaluate(() => dispatchEvent(new Event('focus'))); await a.keyboard.press('Escape') }), await goes(async () => { await cut(); await wait(600); await a.evaluate(() => window.join()); await wait(600) }), await goes(async () => { await a.evaluate(() => window.toron.arena.hear({ t: 'time', left: 100000 })); await wait(300) })]
  ok('設定・別の窓・通信の切断と復帰・残り時間の補正では、途切れず頭にも戻らない', on.every(v => v[0]), JSON.stringify(on))
  await a.keyboard.press('Escape'); await hidden(a, true); await wait(400); const h = await song(a); await hidden(a, false); await playsSong(a, 'duel'); await wait(400); const r = await song(a); ok('設定を開いたまま裏へ回すと止まり、戻ると続きから鳴る', silent(h) && r.位置 > h.位置 && r.位置 - h.位置 < 1 && r.大きさ > 1e-3 && await a.isVisible('#resume'), JSON.stringify([h, r])); await a.keyboard.press('Escape')
  await hidden(a, true); await wait(400); await b.keyboard.press('Escape'); await b.click('#quit'); await a.waitForFunction(() => window.toron.arena.over); await wait(300); await hidden(a, false); await wait(500); const won = await song(a); await over(a); ok('裏へ回している間に決まったら、戻っても鳴らない', silent(won), JSON.stringify(won))
  await a.click('#again'); await wait(400); const w = await song(a); await b.click('#again'); await playing(a, 2); await playsSong(a, 'duel'); const s2 = await song(a); ok('再戦を待つ間は鳴らず、始まると先頭から', silent(w) && s2.位置 < 0.6 && s2.数 === 1, JSON.stringify([w, s2]))
  await wait(700); await a.keyboard.press('Escape'); await a.click('#quit'); await wait(350); const f = await both(song); ok('降参が決まると、どちらも引いて消える', f.every(s => !s.鳴), JSON.stringify(f)); await wait(900); ok('  引き終える', (await both(song)).every(silent))
  await b.click('#exit'); await a.click('#exit'); await wait(300); ok('退室すると鳴らない', silent(await song(a)))
  await enter(5, 'score'); await playing(a, 1); await both(p => playsSong(p, 'duel')); await wait(600)
  // 自分だけ先に終わる。あいてが上回るまで待つ間、こちらは鳴らない
  await a.keyboard.press('Space'); await a.waitForFunction(() => window.toron.game.score === 10 && window.toron.game.phase === 'hold'); await a.evaluate(() => { const g = window.toron.game; g.stuck = true; g.end() }); await wait(1300); const [me, you] = await both(song)
  ok('スコアの対戦で先に終えると消え、続けているあいては鳴り続ける', silent(me) && you.鳴 && !(await a.isVisible('#over')), JSON.stringify([me, you])); await wait(700); ok('  待つ間も鳴り直さない', silent(await song(a)))
  await b.keyboard.press('Escape'); await b.click('#quit'); await over(a); await a.click('#exit'); await wait(300); await a.click('#play'); await playsSong(a, 'solo'); const last = await song(a); await wait(600); ok('ひとり用へ戻ると Jelly Café が先頭から、一つだけ', last.位置 < 0.6 && (await song(a)).数 === 1 && asked.length === 2, JSON.stringify([last, asked]))
  await a.context().close(); await b.context().close()
}

/** 友だちとの対戦。npm run room も動かしておく */
async function rooms() {
  if ((await fetch('http://localhost:5178/room').catch(() => null))?.status !== 403) { ok('npm run room が動いている', false); return }
  const PC = { viewport: { width: 1440, height: 900 } }, phone = (w, h) => ({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true })
  const text = (p, s) => p.evaluate(s => document.querySelector(s).innerText.replace(/\s+/g, ' ').trim(), s), seen = (p, s) => p.waitForSelector(`${s}:visible`, { timeout: 15000 })
  const at = (p, f, a) => p.waitForFunction(f, a, { timeout: 15000 }), playing = (p, n) => at(p, n => window.toron.arena?.match === n && window.toron.game.phase === 'hold', n)
  /** 重なりと、画面からのはみ出し */
  const clash = (p, list) => p.evaluate(list => { const e = list.map(s => [s, document.querySelector(s)]).filter(([, e]) => e && e.checkVisibility({ opacityProperty: true, visibilityProperty: true })).map(([s, e]) => { const g = document.createRange(); g.selectNodeContents(e); return [s, e.matches('button, canvas, form, fieldset, .due') ? e.getBoundingClientRect() : g.getBoundingClientRect()] }).filter(([, r]) => r.width), out = []; for (const [i, [a, r]] of e.entries()) { if (r.left < 0 || r.right > innerWidth + .5 || r.top < 0 || r.bottom > innerHeight + .5) out.push(`${a} 画面の外`); for (const [b, s] of e.slice(i + 1)) if (Math.min(r.right, s.right) - Math.max(r.left, s.left) > 1 && Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 1) out.push(`${a}×${b}`) } return out }, list)
  const make = async (p, wide = '4', rule = 'junk') => { await p.click('#versus'); await p.click(`#lobby label:has([value="${wide}"])`); await p.click(`#lobby label:has([value="${rule}"])`); await p.click('#make'); await seen(p, '#invite'); return p.evaluate(() => document.querySelector('.number').textContent) }
  const a = await open(PC), b = await open(phone(390, 844)), before = await a.evaluate(() => localStorage.getItem('toron.v1'))
  const n = await make(a, '5'); ok('部屋を作ると6桁の番号が出て、住所にも残る', /^\d{6}$/.test(n) && a.url().endsWith(`?room=${n}`), n)
  await b.click('#versus'); await b.fill('#join input', '000000'); await b.click('#join button'); await seen(b, '#lobby'); ok('ない番号では、部屋が見つからない', (await text(b, '#lobby .note')) === '部屋が見つかりません' && !b.url().includes('room'))
  await b.goto(`http://localhost:5178/?room=${n}`); await seen(b, '#ready'); await seen(a, '#ready'); ok('リンクから、同じ広さとルールの部屋に入る', /5×5 じゃまあり/.test(await text(b, '#room')))
  const c = await open(PC, `?room=${n}`); await seen(c, '#lobby'); ok('三人目は満員で断る', (await text(c, '#lobby .note')) === '満員です'); await c.context().close()
  await a.click('#ready'); await a.waitForTimeout(200); ok('先に押した側は、あいてを待つ', /あいてを待っています/.test(await text(a, '#room')) && !(await a.isVisible('#ready')))
  await b.click('#ready'); await seen(a, '#count'); ok('数えている間は、まだ始まらない', await a.evaluate(() => window.toron.game.tickCount === 0 && document.getElementById('count').textContent === '3'))
  await Promise.all([playing(a, 1), playing(b, 1)])
  const s = p => p.evaluate(() => { const g = window.toron.game; return { 種: g.seed, 形: g.piece?.shape, 広さ: document.querySelectorAll('#next').length && window.toron.stage.world.constructor && g.board.heights().length, 残り: document.querySelector('#clock b').textContent } }), x = await s(a), y = await s(b)
  ok('二人とも同じ並び、同じ広さ、同じ残り時間で始まる', x.種 === y.種 && x.形 === y.形 && x.広さ === 5 && y.広さ === 5 && Math.abs(parseInt(x.残り.slice(2)) - parseInt(y.残り.slice(2))) <= 1, JSON.stringify([x, y]))
  await a.keyboard.press('Space'); await at(b, () => window.toron.arena.rival.score === 10); await b.waitForTimeout(100)
  ok('あいての点と箱が、手が着くたびに変わる', await b.evaluate(() => { const c = document.querySelector('#rival canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 250) n++; return n > 100 && document.querySelector('#rival b').textContent === '10' }))
  await a.evaluate(() => window.toron.arena.heard({ type: 'attack', plates: 2 })); await playing(a, 1); await a.keyboard.press('Space'); await at(b, () => window.toron.game.owed === 2); ok('送った板が、あいてに届く', (await b.evaluate(() => document.querySelectorAll('#clock .due i').length)) === 2)
  // 切れている間も手元は進み、つなぎ直すと両方の分が届く
  await b.evaluate(() => { const l = window.toron.arena.link, o = l.open.bind(l); l.open = () => {}; l.ws.close(); window.join = () => { l.open = o; l.open() } }); await at(a, () => /離れています/.test(document.getElementById('say').textContent) && document.getElementById('say').classList.contains('on'))
  ok('切れたことが、二人ともにわかる', await at(b, () => document.getElementById('say').textContent === 'つなぎ直しています' && document.getElementById('say').classList.contains('on')).then(() => true, () => false))
  await a.evaluate(() => window.toron.arena.heard({ type: 'attack', plates: 1 })); await playing(a, 1); await a.keyboard.press('Space'); await playing(b, 1); await b.click('[data-do=drop]'); await at(b, () => [...window.toron.game.board.blobs.values()].filter(v => v.color === 6).length === 2); await b.waitForTimeout(600)
  await b.evaluate(() => window.join()); await at(b, () => window.toron.arena.got === 3 && window.toron.game.owed + [...window.toron.game.board.blobs.values()].filter(v => v.color === 6).length === 3); await at(a, n => window.toron.arena.rival.score >= n && n > 0, await b.evaluate(() => window.toron.game.score)); await a.waitForTimeout(200)
  ok('つなぎ直すと、板も点も一度ずつ届き、知らせが消える', await a.evaluate(() => !document.getElementById('say').classList.contains('on')) && await b.evaluate(() => !document.getElementById('say').classList.contains('on')))
  // 設定を開いても、別の窓を触っても止まらない
  const ticks = () => a.evaluate(() => window.toron.game.tickCount); await a.keyboard.press('Escape'); await a.evaluate(() => dispatchEvent(new Event('blur'))); const t0 = await ticks(); await a.waitForTimeout(500)
  ok('設定を開いても、試合は止まらない', (await ticks()) > t0 + 15 && await a.isVisible('#quit') && !(await a.isVisible('#restart')) && !(await a.isVisible('#home')))
  await a.keyboard.press('Escape'); await a.evaluate(() => { const t = window.toron, g = t.game; g.stuck = true; g.end() }); await Promise.all([seen(a, '#over'), seen(b, '#over')])
  ok('置けなくなると、まけとかちが出る', /^まけ/.test(await text(a, '#over')) && /^かち/.test(await text(b, '#over')), `${await text(a, '#over')} | ${await text(b, '#over')}`)
  await a.click('#again'); await a.waitForTimeout(200); ok('もういちどは、あいてを待つ', /あいてを待っています/.test(await text(a, '#over')) && !(await a.isVisible('#again'))); await b.click('#again'); await Promise.all([playing(a, 2), playing(b, 2)])
  ok('次の試合は、別の並びで初めから', await a.evaluate(s => window.toron.game.seed !== s && window.toron.game.score === 0 && window.toron.arena.rival.score === 0, x.種))
  await a.keyboard.press('Escape'); await a.click('#quit'); await Promise.all([seen(a, '#over'), seen(b, '#over')]); ok('降参すると、すぐに決まる', /^まけ/.test(await text(a, '#over')) && /^かち.*あいてが降参しました/.test(await text(b, '#over')))
  await b.click('#exit'); await b.waitForTimeout(300); ok('部屋を出ると、あいてに伝わる', /あいてが部屋を出ました/.test(await text(a, '#over')) && !(await a.isVisible('#again'))); await a.click('#exit'); await a.waitForTimeout(300)
  ok('最初の画面へ戻り、選んであった広さも住所も元のまま', await a.evaluate(() => document.getElementById('start').classList.contains('open') && window.toron.game && !window.toron.arena && document.querySelector('#wide input:checked').value === '4' && location.search === '' && document.body.className === ''))
  const best = await a.evaluate(() => JSON.parse(localStorage.getItem('toron.v1') ?? '{}')); ok('対戦の点は、自己ベストに入らない', !best.bestScore && !best.bestScore5, `${before} → ${JSON.stringify(best)}`)
  await a.click('#play'); await hold(a); await a.keyboard.press('Escape'); const t1 = await ticks(); await a.waitForTimeout(300); ok('ひとり用は、これまでどおり止まる', (await ticks()) === t1 && await a.isVisible('#restart') && !(await a.isVisible('#quit'))); await a.context().close(); await b.context().close()
  // どの画面でも、はみ出しも重なりもない
  for (const [w, h, touch] of [[1440, 900, 0], [700, 560, 0], [390, 844, 1], [360, 640, 1], [844, 390, 1]]) {
    const opt = touch ? phone(w, h) : { viewport: { width: w, height: h } }, [p, q] = await Promise.all([open(opt), open(PC)]), out = [], see = async (n, list) => { await p.waitForTimeout(350); for (const v of await clash(p, list)) out.push(`${n}: ${v}`) }
    await see('最初', ['#start h1 svg', '#wide', '#play', '#versus']); await p.click('#versus'); await see('入口', ['#lobby h2', '#lobby fieldset:nth-of-type(1)', '#lobby fieldset:nth-of-type(2)', '#make', '#join', '#lobby .note', '#lobby .back']); await p.click('#lobby .back')
    const room = await make(p, w === 1440 || w === 360 || w === 844 ? '7' : '4'); await see('待ち', ['#room .kind', '#room .number', '#invite', '#room .note', '#room .back']); await q.goto(`http://localhost:5178/?room=${room}`); await seen(q, '#ready'); await seen(p, '#ready'); await see('部屋', ['#room .kind', '#room .number', '#ready', '#room .back']); await p.click('#ready'); await q.click('#ready')
    await playing(p, 1); await p.evaluate(() => { document.getElementById('score').textContent = '12,340'; window.toron.game.receive(7) }); await see('試合', ['#score', '#clock b', '#clock .due', '#next', '#rival canvas', '#rival b', '.tools', '#dock', '#say'])
    await p.evaluate(() => window.toron.setPaused(true)); await see('設定', ['#resume', '.settings', '#quit']); await q.keyboard.press('Escape'); await q.click('#quit'); await seen(p, '#over'); await see('結果', ['#over h2', '#rscore', '#rbest', '#rtotal', '#again', '#exit'])
    ok(`${w}×${h}: 対戦のどの画面も、重ならず収まる`, !out.length, out.join(' ')); await p.context().close(); await q.context().close()
  }
}

// 全部を一度に描くと音の時刻が乱れるので、組に分けて順に流す。ONLY=touch のように一つだけも選べる
const all = { entry, desktop, moveSilent, mouse, touch, residue, fixtures, toy, noShow, melt, half, fallback, pauses, interrupted, frozen, refocus, mix, idle, score, tabs, wall, wide, wider, battle, facing, next, rooms, comeback, carry, bgm, bgmArena, bgmEdges, bgmSettings, bgmRooms, twiceMouse, twicePhone, twiceWide, twiceNarrow }, only = process.env.ONLY
const done = []
for (const set of only ? [[only]] : [['desktop', 'moveSilent', 'entry'], ['mouse', 'touch'], ['fixtures', 'toy', 'noShow'], ['residue'], ['melt', 'fallback', 'frozen'], ['pauses'], ['interrupted'], ['refocus'], ['mix'], ['idle'], ['half'], ['score', 'tabs', 'wall'], ['wide'], ['wider'], ['battle'], ['facing', 'next', 'carry'], ['rooms'], ['comeback'], ['bgm', 'bgmArena'], ['bgmEdges', 'bgmSettings'], ['bgmRooms'], ['twiceMouse', 'twicePhone'], ['twiceWide', 'twiceNarrow']]) {
  done.push(...await Promise.allSettled(set.map(n => all[n]())))
  // 終わった組の画面が裏で描き続けると、次の組の間隔が延びて時刻の検査が乱れる
  const left = browser.contexts(); if (process.env.VERBOSE) console.log(`      閉じ残し ${left.length}`)
  await Promise.all(left.map(c => c.close()))
}
for (const r of done) if (r.status === 'rejected') ok('完走', false, String(r.reason).slice(0, 400))
console.log(bad ? `失敗 ${bad}` : 'すべて通過')
await browser.close()
process.exit(bad ? 1 : 0)
