import { PHYS } from '../tuning'
import type { App } from './app'

/** 検証パネル。?lab を付けたときだけ現れる。 */
export function openLab(app: App): void {
  app.show('toy')
  const box = document.createElement('div')
  box.id = 'lab'
  box.innerHTML = `<label>速度<select id="lspeed"><option value="1">1倍</option><option value="0.25">0.25倍(無音)</option><option value="0">停止</option></select></label>
<label>硬さ<input id="lk" type="range" min="700" max="4000" step="50"></label><label>粘り<input id="ld" type="range" min="0" max="0.03" step="0.001"></label><div id="ltext"></div>`
  document.body.append(box)
  const speed = box.querySelector<HTMLSelectElement>('#lspeed')!, k = box.querySelector<HTMLInputElement>('#lk')!, d = box.querySelector<HTMLInputElement>('#ld')!
  k.value = String(PHYS.edgeStiffness); d.value = String(PHYS.edgeDampTime)
  speed.onchange = () => { app.speed = +speed.value }
  k.oninput = () => { PHYS.edgeStiffness = +k.value; app.toy.setup() }
  d.oninput = () => { PHYS.edgeDampTime = +d.value }
  const text = box.querySelector('#ltext')!
  let log: string[] = [], peak = 0
  app.onContacts = cs => {
    for (const c of cs) {
      if (app.toy.state !== 'dropped' || (c.pair[0] !== app.toy.pieceId)) continue
      peak = Math.max(peak, c.compression)
      if (c.phase === 'begin') log.push(`${((c.timeSec - app.toy.droppedAt) * 1000).toFixed(0)}ms 速${c.approach.toFixed(1)} → ${c.pair[1]}`)
    }
  }
  setInterval(() => {
    if (app.toy.state === 'ready') { log = []; peak = 0 }
    const f = app.frameTimes.slice(-120).sort((a, b) => a - b), c = app.cpuTimes.slice(-120).sort((a, b) => a - b)
    const q = (a: number[], p: number) => (a[Math.floor(a.length * p)] ?? 0).toFixed(1)
    const s = app.audio.stats.at(-1)
    text.textContent = `間隔 ${q(f, 0.5)} / 95% ${q(f, 0.95)} ms\nCPU ${q(c, 0.5)} / 95% ${q(c, 0.95)} ms\n${app.qualityLabel}\n柔体 ${app.stage.world.activeCount} 接点 ${app.stage.world.contactCount} 声 ${app.audio.voiceCount}\n局所圧縮 最大 ${(peak * 100).toFixed(1)}%\n音 強さ${s ? s.power.toFixed(2) : '-'} 出力遅延 ${app.audio.latencyMs.toFixed(0)}ms\n${log.slice(-4).join('\n')}`
  }, 200)
}
