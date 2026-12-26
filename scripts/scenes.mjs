// 撮影用の共通部分。見本と固定例の盤面を、本番の部品のまま組み立てる
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'

export const base = process.env.URL ?? 'http://localhost:5178/'
const cases = JSON.parse(readFileSync(new URL('../handoff/cases.json', import.meta.url), 'utf8')).drops

/** 検証場つきでページを開き(lab が null なら通常の開始画面のまま)、window.setup(場面, 視点) を使えるようにする */
export async function open({ width = 1200, height = 900, quality = 'high', dpr = 1, touch = false, lab = true, args = [], url = base, before } = {}) {
  const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu', '--autoplay-policy=no-user-gesture-required', ...args] })
  const c = await b.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, hasTouch: touch, isMobile: touch }), p = await c.newPage()
  p.on('pageerror', e => { console.error(e.message); process.exitCode = 1 })
  p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log(m.type(), m.text().slice(0, 400)) })
  await p.addInitScript(q => localStorage.setItem('toron.v1', JSON.stringify({ quality: q })), quality)
  await before?.(p)
  await p.goto(url + (lab === null ? '' : lab ? '?lab&seed=4' : '?seed=4'))
  await p.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 })
  await p.evaluate(() => { document.getElementById('lab')?.remove() })
  await p.evaluate(install, cases)
  return { b, p }
}

/** ページの中で動く。本番の部品だけで盤面を組む */
function install(cases) {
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
  window.setup = async (name, eye = 'front', { frame = true } = {}) => {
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
    if (frame) {
      rig.frameTop = high + (window.wide ?? 0.5); rig.frameLow = -0.35; rig.frameHalf = 2.2
      window.frameHeld = () => { rig.frameTop = high + (window.wide ?? 0.5) }
      const guides = t.guides
      if (window.fixed) t.guides = function () { guides.call(this); window.frameHeld() }
    }
    rig.top = eye === 'top'
    if (eye === 'side') { rig.base = 0; window.low = true }
    rig.snap()
  }
  /** 物理の時計を止め、描画も含めて手で進める。待ち時間が画に混ざらない */
  window.byHand = () => {
    t.speed = 0; t.acc = 0.99 / 120
    if (window.go) return
    const draw = t.view.render.bind(t.view)
    t.view.render = (_, a) => draw(0, a)
    window.go = n => { for (let i = 0; i < n; i++) { t.advance(); draw(1 / 120, 0.99) } }
  }
}

export const hush = p => p.evaluate(() => { for (const id of ['hud', 'dock', 'toybar', 'say']) { const e = document.getElementById(id); if (e) e.style.visibility = 'hidden' } })
