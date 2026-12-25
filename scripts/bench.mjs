// 負荷試験。別の端末で npm run dev を動かしてから:
//   npm run bench -- [秒=30] [幅=1920] [高さ=1080] [dpr=1] [画質=auto]
import { chromium } from 'playwright-core'
const [sec = 30, w = 1920, h = 1080, dpr = 1, quality = 'auto'] = process.argv.slice(2)
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu', '--autoplay-policy=no-user-gesture-required'] })
const page = await browser.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: +dpr })
page.on('pageerror', e => console.log('ERR', e.message))
await page.addInitScript(q => localStorage.setItem('toron.v1', JSON.stringify({ quality: q })), quality)
await page.goto('http://localhost:5178/?lab')
await page.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 })
await page.waitForTimeout(800)
const gpu = await page.evaluate(() => { const g = window.toron.view.gl.getContext(), e = g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : '?' })
console.log(gpu, `${w}×${h} dpr${dpr}`)
for (const full of [false, true]) {
  const r = await page.evaluate(async ([full, sec]) => {
    const app = window.toron, wait = ms => new Promise(r => setTimeout(r, ms))
    await app.audio.start()
    app.startGame(7)
    const g = app.game
    if (full) for (let y = 0; y < 5; y++) {
      const f = y % 2 ? (x, z) => [3 - x, y, z] : (x, z) => [x, y, 3 - z]
      for (const c of [[[0, 0], [1, 0], [0, 1], [1, 1]], [[2, 0], [3, 0], [2, 1], [3, 1]], [[0, 2], [1, 2], [0, 3], [1, 3]], [[2, 2], [3, 2], [2, 3]]]) {
        const b = g.board.add(c.map(([x, z]) => f(x, z)), (y * 4 + c.length + c[0][0] + c[0][1]) % 6)
        app.stage.place(b.id, b.cells, b.color)
      }
    }
    await wait(1500)
    app.frameTimes.length = app.cpuTimes.length = 0
    const end = performance.now() + sec * 1000
    let live = 0, voices = 0, drops = 0, heap = performance.memory?.usedJSHeapSize ?? 0
    const probe = setInterval(() => { live = Math.max(live, app.stage.world.activeCount); voices = Math.max(voices, app.audio.voiceCount) }, 30)
    // 供給を止め、上に収まる平たい形だけを同じ条件で落とし続ける
    g.supply = () => { g.phase = 'idle' }
    if (g.piece) { app.stage.world.remove(g.piece.id); app.view.drop(g.piece.id); g.piece = null; g.phase = 'idle' }
    const shapes = full ? ['square', 'elbow', 'bar'] : ['twist', 'corner', 'elbow', 'square', 'bar']
    while (performance.now() < end) {
      const p = g.hold(shapes[drops % shapes.length], drops % 6, { x: drops % 3, z: (drops * 2) % 3 })
      app.act(drops % 3 ? 'right' : 'left')
      await wait(450)
      g.release(false); drops++
      await wait(1250)
      if (g.board.blobs.delete(p.id)) { app.stage.world.remove(p.id); app.view.drop(p.id) }
    }
    clearInterval(probe)
    const q = (a, k) => [...a].sort((x, y) => x - y)[Math.floor(a.length * k)]?.toFixed(2)
    return {
      盤面: full ? '約8割' : '空', 描画: app.qualityLabel, 回数: drops, フレーム数: app.frameTimes.length,
      間隔中央値: q(app.frameTimes, 0.5), 間隔95: q(app.frameTimes, 0.95), 間隔99: q(app.frameTimes, 0.99), CPU中央値: q(app.cpuTimes, 0.5), CPU95: q(app.cpuTimes, 0.95), CPU最大: q(app.cpuTimes, 0.9999),
      活動中の柔体: live, 発音数: voices, 異常: app.stage.world.faults, ヒープ増MB: (((performance.memory?.usedJSHeapSize ?? 0) - heap) / 1e6).toFixed(1),
    }
  }, [full, +sec])
  console.log(JSON.stringify(r))
}
// 層が溶けている間だけの描画。1段目がそろい、上に2つ残る盤面を繰り返し消す
console.log(JSON.stringify(await page.evaluate(async sec => {
  const app = window.toron, wait = ms => new Promise(r => setTimeout(r, ms)), T = [], C = [], first = [], ready = []
  // 消える瞬間に、下ごしらえが全部済んで使われたか
  const pour = app.view.pour.bind(app.view)
  let mark = 0
  app.view.pour = p => { const d = app.view.draft, left = app.stage.warm.length; pour(p); ready.push(!!d && !left && app.view.flows.at(-1).melt.sheets === d.sheets); mark = app.frameTimes.length }
  const end = performance.now() + sec * 1000
  let n = 0
  while (performance.now() < end) {
    app.startGame(3)
    const g = app.game
    const put = (cells, color) => { const b = g.board.add(cells, color); app.stage.place(b.id, b.cells, b.color) }
    for (let z = 0; z < 4; z++) { if (z) put([[0, 0, z], [1, 0, z]], z); put([[2, 0, z], [3, 0, z]], z + 2) }
    put([[3, 1, 1]], 0); put([[2, 1, 3], [3, 1, 3]], 4)
    await wait(300)
    // 構えのピースは外し、最後の2マスを直に埋めて着地したことにする
    if (g.piece) { app.stage.world.remove(g.piece.id); app.view.drop(g.piece.id); g.piece = null }
    g.drain()
    put([[0, 0, 0], [1, 0, 0]], 1)
    app.stage.handle({ type: 'land', blob: [...g.board.blobs.values()].at(-1) }, g)
    g.supply = () => { g.phase = 'idle' }
    g.enter('impact', 9)
    app.frameTimes.length = app.cpuTimes.length = 0
    while (!app.stage.melt) await wait(1)
    while (app.stage.melt) await wait(1)
    T.push(...app.frameTimes.slice(mark)); C.push(...app.cpuTimes.slice(mark)); first.push(Math.max(...app.frameTimes.slice(Math.max(0, mark - 2), mark + 6))); n++
    await wait(250)
  }
  const q = (a, k) => [...a].sort((x, y) => x - y)[Math.floor(a.length * k)]?.toFixed(2)
  return { 盤面: '溶けている間', 描画: app.qualityLabel, 回数: n, フレーム数: T.length, 間隔中央値: q(T, 0.5), 間隔95: q(T, 0.95), 間隔99: q(T, 0.99), 間隔最大: q(T, 0.9999), CPU中央値: q(C, 0.5), CPU95: q(C, 0.95), CPU最大: q(C, 0.9999), 準備完了率: `${ready.filter(v => v).length}/${ready.length}`, 消える直前からの最長: first.map(v => +v.toFixed(0)).join() }
}, Math.min(+sec, 15))))
await browser.close()
