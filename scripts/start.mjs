// 起動から最初の落下までの引っかかりを、定常時とは分けて測る。毎回まっさらなプロファイルで開く。
//   npm run start:check -- [回数=3] [URL=http://localhost:5178/]
import { chromium } from 'playwright-core'
const [runs = 3, url = 'http://localhost:5178/'] = process.argv.slice(2)
const rows = []
for (let n = 0; n < +runs; n++) {
  const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu', '--autoplay-policy=no-user-gesture-required'] })
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } })
  p.on('pageerror', e => { console.error(e.message); process.exitCode = 1 })
  await p.addInitScript(() => {
    window.gaps = []
    let last = performance.now()
    const loop = () => { const t = performance.now(); window.gaps.push([t, t - last]); last = t; requestAnimationFrame(loop) }
    requestAnimationFrame(loop)
  })
  await p.goto(url)
  const now = () => p.evaluate(() => performance.now())
  // 最初の画が出て、入力を受けられるまで
  await p.waitForFunction(() => document.documentElement.dataset.ready !== undefined || performance.now() > 6000, null, { timeout: 15000 })
  const ready = await p.evaluate(() => +(document.documentElement.dataset.ready ?? NaN))
  const t0 = await now(); await p.waitForTimeout(700)
  const t1 = await now(); await p.click('#play'); await p.waitForTimeout(1200)
  const t2 = await now(); await p.keyboard.press('Space'); await p.waitForTimeout(1600)
  const t3 = await now(); await p.keyboard.press('Space'); await p.waitForTimeout(1600)
  const t4 = await now()
  const row = await p.evaluate(([t0, t1, t2, t3, t4]) => {
    const pick = (a, b) => window.gaps.filter(g => g[0] > a && g[0] <= b).map(g => g[1]).sort((x, y) => x - y)
    const top = (a, b) => +(pick(a, b).at(-1) ?? 0).toFixed(1), s = pick(t3 + 500, t4)
    return { 起動中の最長: top(0, t0), 開始画面の最長: top(t0, t1), はじめるの最長: top(t1, t2), 最初の落下の最長: top(t2, t3), 二度目の落下の最長: top(t3, t4), 定常の中央値: +s[s.length >> 1].toFixed(1), 定常99: +s[Math.floor(s.length * 0.99)].toFixed(1) }
  }, [t0, t1, t2, t3, t4])
  rows.push({ 操作できるまで: Number.isFinite(ready) ? Math.round(ready) : '印なし', ...row })
  await b.close()
}
console.table(rows)
