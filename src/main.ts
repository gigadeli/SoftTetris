import { App } from './app/app'
import { openLab } from './app/lab'

const q = new URLSearchParams(location.search)
// 3D表示の準備は数百ミリ秒かかる。題名とボタンを先に描いてから始める
await new Promise(r => requestAnimationFrame(() => setTimeout(r)))
try {
  const app = new App(q.has('lab'))
  if (q.has('lab')) openLab(app)
  if (q.has('seed')) app.startGame(Number(q.get('seed')))
  // 検証用の入口。開発時と ?lab のときだけ公開する
  if (import.meta.env.DEV || q.has('lab')) (window as unknown as { toron: App }).toron = app
} catch (e) {
  console.error(e)
  const p = document.querySelector('#start p')
  if (p) p.textContent = 'この端末では3D表示を開始できませんでした。WebGL 2に対応したブラウザで開いてください。'
  document.querySelectorAll('#start button, #start small').forEach(b => b.remove())
}
