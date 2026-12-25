// 画面を通した確認。npm run dev を動かしてから node scripts/e2e.mjs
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
const hold = p => p.waitForFunction(() => window.toron.game.phase === 'hold', null, { timeout: 9000 })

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

async function touch() {
  const p = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
  await p.tap('#play'); await hold(p); await p.waitForTimeout(500)
  const small = await p.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.offsetParent && (b.offsetWidth < 44 || b.offsetHeight < 44)).map(b => b.id || b.dataset.do || b.textContent))
  ok('ボタンは44px以上', small.length === 0, small.join())
  ok('横にはみ出さない', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#dock button')].every(b => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight })))
  const cdp = await p.context().newCDPSession(p)
  const drag = async (x0, y0, x1, y1) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] })
    for (let i = 1; i <= 8; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (x1 - x0) * i / 8, y: y0 + (y1 - y0) * i / 8 }] }); await p.waitForTimeout(16) }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  const s = await screenOf(p), sx = (s[0] + 1) / 2 * 390, sy = (s[1] + 1) / 2 * 844
  const a = await p.evaluate(() => [window.toron.game.piece.x, window.toron.game.piece.z, window.toron.view.rig.turn])
  await drag(sx, sy, sx - 90, sy)
  const b = await p.evaluate(() => [window.toron.game.piece.x, window.toron.game.piece.z, window.toron.view.rig.turn])
  ok('箱の上のドラッグでピースだけ動く', (a[0] !== b[0] || a[1] !== b[1]) && a[2] === b[2], JSON.stringify([a, b]))
  await drag(60, 640, 190, 640)
  const c = await p.evaluate(() => [window.toron.game.piece.x, window.toron.game.piece.z, window.toron.view.rig.turn])
  ok('台座のスワイプで視点だけ回る', c[2] !== b[2] && c[0] === b[0] && c[1] === b[1], JSON.stringify(c))
  const tapAt = await p.evaluate(() => [window.toron.game.phase, window.toron.game.tickCount])
  await p.tap('[data-do=drop]')
  const fell = await p.waitForFunction(() => window.toron.game.board.blobs.size === 1, null, { timeout: 4000 }).then(() => true, () => false)
  ok('落とすボタン', fell, JSON.stringify([tapAt, await p.evaluate(() => { const g = window.toron.game; return [g.phase, g.tickCount, g.drops, Math.round(window.toron.frameTimes.reduce((a, b) => Math.max(a, b), 0))] })]))
  // 片方の指を箱に置いたまま、もう片方で押す
  await hold(p); await p.waitForTimeout(300)
  const n = await p.evaluate(() => window.toron.game.drops), box = await p.locator('[data-do=drop]').boundingBox()
  await p.evaluate(() => { window.seen = []; for (const t of ['pointerdown', 'pointerup', 'click', 'pointercancel']) addEventListener(t, e => window.seen.push(t + ':' + (e.target.closest?.('[data-do]')?.dataset.do ?? e.target.id)), true) })
  const f1 = { x: 60, y: 640, id: 1 }, f2 = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 2 }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [f1] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [f2] })
  await p.waitForTimeout(60)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [f2] })
  await p.waitForTimeout(200)
  ok('指を残したままでも押せて、二重に落ちない', await p.evaluate(() => window.toron.game.drops) === n + 1, (await p.evaluate(() => window.seen)).join(' '))
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  if (process.argv[2]) await p.screenshot({ path: process.argv[2] + 'touch.png' })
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
const melting = (p, from, to) => p.waitForFunction(([a, b]) => { const m = window.toron.stage.melt; return m && m.steps >= a && m.steps < b }, [from, to], { timeout: 9000, polling: 4 })
const settledAt = p => p.waitForFunction(() => { const t = window.toron; return ['hold', 'over'].includes(t.game.phase) && !t.stage.melt }, null, { timeout: 9000 })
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
  ok('途中のやり直しで、溶けた形も音も残らない', await p.evaluate(() => { const t = window.toron; return !t.stage.melt && t.view.flows.length === 0 && t.audio.pouring.length === 0 && t.stage.world.bodies.size === (t.game.piece ? 1 : 0) }))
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
  const count = () => p.evaluate(() => { const v = window.toron.view, a = window.toron.audio; return { 形: v.gl.info.memory.geometries, 画: v.gl.info.memory.textures, 番号: v.freeSlots.length, 流れ: v.flows.length, 音: a.pouring.length + a.sticking.length } })
  const n = []
  for (let i = 0; i < 6; i++) { await clearing(p, 'cascade'); await settledAt(p); await p.waitForTimeout(300); n.push(await count()) }
  ok('繰り返しても、形・画像・音の部品が増えない', n.slice(2).every(q => JSON.stringify(q) === JSON.stringify(n[1])) && n.every(q => q.流れ === 0 && q.音 === 0), JSON.stringify([n[1], n[5]]))
  ok('繰り返しても同じ盤面', (await board(p)) === want.cascade)
}

/** 消去の音を先に予約した前後で止めて再開しても、1波に1回だけ鳴る。音源の start と、実際に出た音で確かめる */
async function pauses() {
  const run = async list => {
    const p = await open({ viewport: { width: 700, height: 500 } })
    await p.keyboard.press('Shift')
    await p.evaluate(() => {
      const t = window.toron, a = t.audio, P = AudioBufferSourceNode.prototype, start = P.start, hold = a.hold.bind(a), handle = t.stage.handle.bind(t.stage)
      a.leadSec = () => 0.05
      window.rec = []; window.plan = null
      const stop = () => { const q = window.plan; window.plan = null; setTimeout(() => {
        q.from = window.rec.length; q.phase = t.game.phase; q.now = a.now; t.setPaused(true)
        setTimeout(() => {
          q.back = a.now; t.setPaused(false); q.watch = true
          // 長く止めると音の時計も眠る。起きて進み始めた時刻を実測する
          const id = setInterval(() => { if (a.now > q.back) { clearInterval(id); q.run = performance.now() } }, 1)
        }, q.ms)
      }, 0) }
      P.start = function (w = 0, ...r) { const k = a.pours.indexOf(this.buffer); if (k >= 0) window.rec.push({ take: k, at: w, loud: 0 }); return start.call(this, w, ...r) }
      a.hold = (l, s) => {
        hold(l, s)
        if (l !== a.pouring) return
        const r = window.rec.at(-1), tap = a.ctx.createAnalyser(), x = new Float32Array(2048); tap.fftSize = 2048; s.gain.connect(tap)
        r.id = setInterval(() => { if (!window.watching) return; tap.getFloatTimeDomainData(x); r.loud = Math.max(r.loud, x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)) }, 5)
        const q = window.plan
        if (q && window.rec.length === q.wave && q.when === '直前') stop()
        if (q && window.rec.length === q.wave && q.when === '直後') { const id = setInterval(() => { if (a.now > r.at) { clearInterval(id); stop() } }, 1) }
      }
      window.shown = []; window.seen = []
      t.stage.handle = (e, g) => { handle(e, g); if (e.type !== 'clear') return; window.shown.push(a.now); window.seen.push(performance.now()); const q = window.plan; if (q && window.shown.length === q.wave && q.when === '消えた直後') stop() }
    })
    const out = []
    for (const [id, wave, when, ms] of list) {
      await p.evaluate(q => { clearTimeout(window.w); window.watching = false; for (const r of window.rec) clearInterval(r.id); window.rec = []; window.shown = []; window.seen = []; window.toron.audio.melts.length = 0; window.plan = window.last = q
        // 停止の前に鳴っていた音源は、再開から60 ms後には何も出していないはず
        window.w = setInterval(() => { const a = window.toron.audio; if (q.watch && a.now > q.back + 0.06) { clearInterval(window.w); window.watching = true; window.old = window.rec.slice(0, q.from) } }, 2) }, { wave, when, ms })
      await clearing(p, id); await settledAt(p)
      out.push(await p.evaluate(([id, when, ms]) => { const a = window.toron.audio, q = window.last, on = a.melts.filter(m => m.cut === undefined); return { id, when, ms, phase: q.phase, takes: a.melts.map(m => m.take + (m.cut === undefined ? '' : '取消')), waves: on.length, distinct: new Set(on.map(m => m.wave)).size, old: Math.max(0, ...(window.old ?? []).map(r => r.loud)), lead: on.map((m, i) => Math.round((window.shown[i] - m.ctxSec) * 1000)), left: a.pouring.length, room: Math.round(window.seen[q.wave - 1] - q.run), wave: q.wave } }, [id, when, ms]))
    }
    await p.context().close(); return out
  }
  const all = [], ways = ['直前', '直後', '消えた直後']
  for (const ms of [60, 250]) for (const when of ways) { all.push(['rear-corner', 1, when, ms]); all.push(['cascade', 2, when, ms]) }
  // 入れ直した音は、残り時間から決めた 50 ms 前か、間に合わなければ時計が起きた瞬間に鳴る。時計は約10 ms刻みで進む。
  // 止めていた時間を足し込めば 100 ms を超える
  const inTime = r => { const d = r.lead[r.wave - 1]; return d < 100 && d >= Math.min(50, r.room) - 12 }
  const rows = (await Promise.all([0, 1, 2].map(k => run(all.filter((_, i) => i % 3 === k))))).flat()
  for (const r of rows) {
    const n = r.id === 'cascade' ? 2 : 1, early = r.when !== '消えた直後' ? 'impact' : 'squeeze'
    ok(`${r.id} 鳴り始める${r.when}に${r.ms} ms停止: 1波に1回だけ鳴り、前の音は残らない`.replace('鳴り始める消えた', '消えた'), r.phase === early && r.waves === n && r.distinct === n && r.old < 1e-4 && r.left === 0 && (r.when !== '直前' || inTime(r)), `素材 ${r.takes.join()} 前の音 ${r.old.toFixed(5)} 先回り ${r.lead.join()}ms${r.when === '直前' ? ` 時計が起きてから消えるまで ${r.room}ms` : ''}`)
  }
}

/** 溶けている途中で止めたら、くぼみ・膜・糸・塊の見た目もそのまま保つ */
async function frozen() {
  const p = await open({ viewport: { width: 700, height: 500 } })
  await p.keyboard.press('Shift')
  for (const at of [52, 56]) {
    await clearing(p, 'cascade')
    const r = await p.evaluate(async at => {
      const t = window.toron, v = t.view, step = t.stage.step.bind(t.stage), wait = ms => new Promise(r => setTimeout(r, ms)), frame = () => new Promise(r => requestAnimationFrame(r))
      await new Promise(done => { t.stage.step = () => { const c = step(); if (t.stage.melt?.steps === at) { delete t.stage.step; t.setPaused(true); done() } return c } })
      await frame(); await frame()
      const look = () => JSON.stringify([t.stage.melt.steps, v.dents.count, [...v.dents.a.slice(0, v.dents.count * 4)], [...v.dents.b.slice(0, v.dents.count * 4)], v.flows.map(f => f.parts.map(p => [p.fade, p.data.pos.reduce((h, x) => (h * 31 + x * 1e4) % 1e9, 7)])), [...v.views.values()].map(w => [w.fade, w.press, w.morph, w.pos.reduce((h, x) => (h * 31 + x * 1e4) % 1e9, 7)])])
      const a = look(), n = v.dents.count; await wait(500); const b = look(), steps = t.stage.melt.steps
      t.setPaused(false); while (t.stage.melt?.steps >= at) await wait(4)
      return { same: a === b, n, steps, after: v.dents.count }
    }, at)
    await settledAt(p)
    ok(`溶けて${at}刻み目で止めると、くぼみ・膜・糸・塊の形が500 ms後も同じ`, r.same && r.n > 0 && r.steps >= at, JSON.stringify(r))
  }
  ok('再開後はくぼみも戻り、最後まで進む', await p.evaluate(() => window.toron.view.dents.count === 0 && window.toron.game.cleared === 2), await board(p))
}

/** 描画が30 fpsでも、同じ盤面・同じ溶け方・同じ接触になる */
async function half() {
  const run = async fps => {
    const x = await browser.newContext({ viewport: { width: 700, height: 500 } }), p = await x.newPage()
    p.on('pageerror', e => ok('例外なし', false, e.message))
    await p.addInitScript(fps => {
      // 画面の更新が何Hzでも、指定の間隔より早い描画は次へ見送る
      const raf = window.requestAnimationFrame.bind(window); let next = 0, open = -1
      window.requestAnimationFrame = f => { const go = t => { if (t !== open) { if (t < next - 1) return raf(go); next = Math.max(next, t - 1000 / fps) + 1000 / fps; open = t } f(t) }; return raf(go) }
    }, fps)
    await p.goto('http://localhost:5178/'); await p.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 })
    await p.keyboard.press('Shift')
    await p.evaluate(() => { const t = window.toron, h = t.stage.handle.bind(t.stage); window.marks = []; t.stage.handle = (e, g) => { if (['release', 'clear', 'refall'].includes(e.type)) window.marks.push(e.type + (t.game.tickCount - (window.t0 ??= t.game.tickCount))); h(e, g) } })
    await clearing(p, 'cascade'); await settledAt(p)
    const r = { board: await board(p), marks: await p.evaluate(() => window.marks.join()), melts: await p.evaluate(() => window.toron.audio.melts.length), gap: await p.evaluate(() => { const f = [...window.toron.frameTimes].sort((a, b) => a - b); return f[f.length >> 1] }) }
    await x.close(); return r
  }
  const [a, b] = await Promise.all([run(60), run(30)])
  ok('30 fpsと60 fpsで、盤面・溶ける時刻・音の回数が同じ', a.board === b.board && a.marks === b.marks && a.melts === 2 && b.melts === 2 && Math.abs(a.gap - 16.7) < 3 && Math.abs(b.gap - 33.3) < 4, `間隔 ${a.gap.toFixed(0)}/${b.gap.toFixed(0)}ms ${b.marks}`)
}

/** 溶ける音だけ読めないとき、以前の消去音で続け、着地音は鳴る */
async function fallback() {
  const x = await browser.newContext({ viewport: { width: 700, height: 500 } }), p = await x.newPage()
  let asked = 0
  p.on('pageerror', e => ok('例外なし', false, e.message))
  await p.route(/melt-\d|peel-detail/, r => { if (/[?&]url/.test(r.request().url())) return r.continue(); asked++; return r.abort() })
  await p.goto('http://localhost:5178/'); await p.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 })
  for (let i = 0; i < 6; i++) { await p.keyboard.press('Shift'); await p.waitForTimeout(120) }
  await clearing(p, 'rear-corner'); await settledAt(p)
  const r = await p.evaluate(() => { const a = window.toron.audio; return { ready: a.ready, failed: a.failed, melts: a.melts.map(m => m.take), hits: a.stats.filter(s => s.power > .15).length, tries: a.tries } })
  ok('溶ける音が読めなくても、以前の消去音と着地音で続く', r.ready && !r.failed && r.melts.join() === '-1' && r.hits >= 2 && r.tries <= 3 && asked > 0, JSON.stringify(r))
}

/** 予約と実際の接触の差(ms)。実際の接触に引き継がれていなければ null */
const foretoldError = s => Number.isFinite(s.foretold) && Number.isFinite(s.contactSec) && Number.isFinite(s.actual) && s.id > 0 ? (s.contactSec - s.foretold) * 1000 : null

/** 予約したのに接触が来ないとき、引き継ぎ済みと数えず、音も残さない。次の着地にも響かせない */
async function noShow() {
  const p = await open({ viewport: { width: 800, height: 600 } })
  await p.click('#toy'); await p.waitForTimeout(800)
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
  const p = await open({ viewport: { width: 1000, height: 700 } })
  await p.click('#toy'); await p.waitForTimeout(800)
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

// 全部を一度に描くと音の時刻が乱れるので、組に分けて順に流す。ONLY=touch のように一つだけも選べる
const all = { desktop, moveSilent, touch, fixtures, toy, noShow, melt, half, fallback, pauses, frozen }, only = process.env.ONLY
const done = []
for (const set of only ? [[only]] : [['desktop', 'moveSilent', 'touch'], ['fixtures', 'toy', 'noShow'], ['melt', 'fallback', 'frozen'], ['pauses'], ['half']]) {
  done.push(...await Promise.allSettled(set.map(n => all[n]())))
  // 終わった組の画面が裏で描き続けると、次の組の間隔が延びて時刻の検査が乱れる
  const left = browser.contexts(); if (process.env.VERBOSE) console.log(`      閉じ残し ${left.length}`)
  await Promise.all(left.map(c => c.close()))
}
for (const r of done) if (r.status === 'rejected') ok('完走', false, String(r.reason).slice(0, 400))
console.log(bad ? `失敗 ${bad}` : 'すべて通過')
await browser.close()
process.exit(bad ? 1 : 0)
