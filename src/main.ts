import { App, LEFT } from './app/app'
import { adopt } from './app/store'
import { solver } from './physics/solve'

// 待たない。届くまでは、同じ結果を出すこれまでの計算で動く
void solver.load()
const q = new URLSearchParams(location.search)
const { hash } = location, carried = adopt(hash, document.referrer)
if (carried !== 'none') history.replaceState(null, '', location.pathname + location.search)
// 3D表示の準備は数百ミリ秒かかる。題名とボタンを先に描いてから始める
await new Promise(r => requestAnimationFrame(() => setTimeout(r)))
try {
  // 検証場の操作は ?lab のときだけ読み込む
  const lab = q.has('lab') ? await import('./app/lab') : null
  const app = new App(!!lab)
  lab?.openLab(app)
  if (carried === 'ask') app.offer(() => adopt(hash, '', true) === 'done')
  else if (carried === 'failed') app.say(LEFT, 5000)
  // 対戦の試作。相手は自動で、通信はしない
  if (q.has('battle')) (await import('./battle/arena')).openArena(app)
  // 友だちから届いたリンク
  else if (q.has('room')) await app.versus(q.get('room')!)
  if (q.has('seed')) app.startGame(Number(q.get('seed')))
  // 検証用の入口。開発時と ?lab のときだけ公開する
  if (import.meta.env.DEV || q.has('lab') || q.has('battle')) (window as unknown as { toron: App }).toron = app
} catch (e) {
  console.error(e)
  const p = document.createElement('p')
  p.textContent = 'この端末では3D表示を開始できませんでした。WebGL 2に対応したブラウザで開いてください。'
  document.querySelector('#play')?.replaceWith(p)
}
