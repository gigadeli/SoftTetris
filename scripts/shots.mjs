// 同じ瞬間の画を撮り、描画の変更前後を見比べる。npm run dev を動かしてから:
//   node scripts/shots.mjs 出力先の頭 [幅 高さ]
import { chromium } from 'playwright-core'
const [out = 'shot-', w = 1200, h = 900] = process.argv.slice(2)
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu'] })
const p = await b.newPage({ viewport: { width: +w, height: +h } })
p.on('pageerror', e => { console.error(e.message); process.exitCode = 1 })
p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log(m.type(), m.text().slice(0, 400)) })
await p.goto('http://localhost:5178/?seed=4')
await p.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 })
const shot = async name => { await p.waitForTimeout(900); await p.screenshot({ path: out + name + '.png' }) }
/** 物理の時計を止め、狙った刻みまで手で進める */
const toy = (kind, steps) => p.evaluate(([kind, steps]) => {
  const t = window.toron
  if (t.screen !== 'toy') t.show('toy')
  t.speed = 0; t.acc = 0.99 / 120; t.toy.setup(kind)
  for (let i = 0; i < 90; i++) t.advance()
  if (steps < 0) return
  t.toy.drop()
  // 接触の始まりから steps 刻み
  let hit = -1
  for (let i = 0; i < 200 && (hit < 0 || i < hit + steps); i++) {
    const old = t.onContacts; t.onContacts = c => { if (hit < 0 && c.some(q => q.phase === 'begin' && q.approach > 1)) hit = i }
    t.advance(); t.onContacts = old
  }
}, [kind, steps])
await toy('normal', -1); await shot('ready')
await toy('normal', 7); await shot('press')
await toy('normal', 20); await shot('swing')
await toy('normal', 170); await shot('rest')
await p.evaluate(() => {
  const t = window.toron; t.speed = 1; t.startGame(4)
  const cells = [[[0, 0, 0], [0, 0, 1], [0, 1, 0]], [[1, 0, 1], [1, 0, 2]], [[2, 0, 0], [3, 0, 0], [3, 1, 0]], [[0, 0, 3], [1, 0, 3], [0, 0, 2]], [[2, 0, 2], [2, 0, 3], [2, 1, 3]], [[3, 0, 2], [3, 1, 2], [3, 0, 1]]]
  cells.forEach((c, i) => { const q = t.game.board.add(c, [5, 1, 4, 2, 3, 0][i]); t.stage.place(q.id, q.cells, q.color) })
})
await p.waitForTimeout(1500); await shot('stack')
await b.close()
