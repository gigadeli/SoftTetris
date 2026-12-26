import { PHYS } from '../tuning'
import type { App } from './app'
import { KNEAD, Knead, type KneadCase } from './knead'
import './lab.css'
import { TOY, type ToyCase } from './toy'

/** 検証パネル。?lab を付けたときだけ現れる。 */
export function openLab(app: App): void {
  toybar(app)
  app.show('toy')
  const box = document.createElement('div')
  box.id = 'lab'
  box.innerHTML = `<label>速度<select id="lspeed"><option value="1">1倍</option><option value="0.25">0.25倍(無音)</option><option value="0">停止</option></select></label>
<label>硬さ<input id="lk" type="range" min="700" max="4000" step="50"></label><label>粘り<input id="ld" type="range" min="0" max="0.03" step="0.001"></label><label>音<select id="lsound"><option value="">新しい音</option><option value="1">以前の音</option></select></label><label>間の小さな音<select id="lidle"><option value="">あり</option><option value="1">なし</option></select></label><button id="ltoy">基準シーンへ</button>
<label>融け合い<select id="lknead"><option value="">場面を選ぶ</option></select></label><div id="lage"></div><div id="ltext"></div>`
  document.body.append(box)
  const speed = box.querySelector<HTMLSelectElement>('#lspeed')!, k = box.querySelector<HTMLInputElement>('#lk')!, d = box.querySelector<HTMLInputElement>('#ld')!
  k.value = String(PHYS.edgeStiffness); d.value = String(PHYS.edgeDampTime)
  box.querySelector<HTMLButtonElement>('#ltoy')!.onclick = () => app.show('toy')
  kneadbar(app, box)
  box.querySelector<HTMLSelectElement>('#lsound')!.onchange = e => { app.audio.reset(); app.audio.classic = !!(e.target as HTMLSelectElement).value }
  box.querySelector<HTMLSelectElement>('#lidle')!.onchange = e => { app.audio.hushed = !!(e.target as HTMLSelectElement).value }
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
    const s = app.audio.stats.at(-1), n = app.audio.fines.at(-1)
    text.textContent = `間隔 ${q(f, 0.5)} / 95% ${q(f, 0.95)} ms\nCPU ${q(c, 0.5)} / 95% ${q(c, 0.95)} ms\n${app.qualityLabel}\n柔体 ${app.stage.world.activeCount} 接点 ${app.stage.world.contactCount} 声 ${app.audio.voiceCount}\n局所圧縮 最大 ${(peak * 100).toFixed(1)}%\n音 強さ${s ? `${s.power.toFixed(2)} ${s.name}` : '-'}${n ? ` 細部 ${n.name}` : ''} 出力遅延 ${app.audio.latencyMs.toFixed(0)}ms\n${log.slice(-4).join('\n')}`
  }, 200)
}

/** 触れ続けたときの融け合いを、時間を飛ばして見比べる */
function kneadbar(app: App, box: HTMLElement): void {
  const pick = box.querySelector<HTMLSelectElement>('#lknead')!, row = box.querySelector('#lage')!
  let now: Knead | null = null
  for (const k of Object.keys(KNEAD) as KneadCase[]) pick.add(new Option(KNEAD[k].label, k))
  const set = (sec: number): void => { if (!pick.value) return; now = new Knead(app, pick.value as KneadCase); now.age(sec) }
  pick.onchange = () => set(0)
  for (const sec of [0, 0.5, 2, 5, 10]) { const b = document.createElement('button'); b.textContent = `${sec}秒`; b.onclick = () => set(sec); row.append(b) }
  const melt = document.createElement('button')
  melt.textContent = '下を溶かす'; melt.onclick = () => now?.melt()
  row.append(melt)
}

/** 基準シーンを同じ条件で落とし比べる操作列 */
function toybar(app: App): void {
  const bar = document.createElement('div')
  bar.id = 'toybar'
  bar.innerHTML = '<div class="cases" role="radiogroup" aria-label="落とし方"></div><button id="toydrop" class="drop"><span>落とす</span><kbd>Space</kbd></button>'
  const cases = bar.querySelector('.cases')!, drop = bar.querySelector<HTMLButtonElement>('#toydrop')!
  for (const k of Object.keys(TOY) as ToyCase[]) {
    const b = document.createElement('button')
    b.textContent = TOY[k].label; b.dataset.kind = k; b.setAttribute('role', 'radio')
    b.onclick = () => { app.toy.kind = k; app.show('toy') }
    cases.append(b)
  }
  drop.onclick = () => app.toyPress()
  document.body.append(bar)
  app.onToy = () => {
    drop.querySelector('span')!.textContent = app.toy.state === 'ready' && !app.toy.waiting ? '落とす' : 'もう一度'
    for (const b of cases.querySelectorAll<HTMLElement>('button')) b.setAttribute('aria-checked', String(b.dataset.kind === app.toy.kind))
  }
}
