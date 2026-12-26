// 「下からほどけて沈む消去」と「置いていない間の小さな音」の、変更前後の比較素材を作る。npm run dev を動かしてから:
//   node scripts/presence.mjs stills 出力先の頭 [場面,…] [視点=side|front|top] [画質=high]  … 消去の開始から 0/5/10/15/20/27/29 tick。OLD=変更前の版のURL で上下に並べる
//   node scripts/presence.mjs video 出力先の頭 [場面,…] [視点] [画質]                       … 同じ場面を実時間で録り、変更前後を左右に並べる(要 ffmpeg)
//   node scripts/presence.mjs sound 出力先の頭                                             … 一つ置く→30秒考える→次を落とす、と、満杯に近い盤面の30秒を、足した音なし・ありで書き出す
// 場面: floor 床に接した層、hollow 下に空きのある中段、pair 隣り合う2層、apart 間を空けた2層、chain 連鎖
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { base, open } from './scenes.mjs'
const [mode = 'stills', out = 'presence-', scenes = 'floor,hollow,pair,apart,chain', eye = 'side', quality = 'high'] = process.argv.slice(2)
const OLD = process.env.OLD, TILE = +(process.env.TILE ?? 460), TICKS = (process.env.TICKS ?? '0,5,10,15,20,27,29').split(',').map(Number)
const LABEL = { floor: '床に接した層', hollow: '下に空きのある中段', pair: '隣り合う2層', apart: '間を空けた2層', chain: '連鎖' }

/** ページの中へ、場面の組み方を足す。apart は1手では作れないので、そろった盤面をいま着いたところから始める */
async function prepare(p, wide) {
  await p.evaluate(async ([eye, wide]) => {
    // 編集した直後の開発サーバーでは同じ部品が別の番地で読まれている。動いている方の値を変える
    const t = window.toron, used = performance.getEntriesByType('resource').map(r => r.name).find(n => /\/src\/tuning\.ts/.test(n)), { CAMERA, RULES } = await import(used)
    if (eye === 'side') { CAMERA.elevation = 17 }
    window.fixed = true; window.wide = wide
    const IDS = { floor: 'rear-corner', hollow: 'sample', pair: 'two-at-once', chain: 'cascade', apart: 'two-at-once' }
    const apart = [['####', '####', '####', '####'], ['..##', '####', '####', '####'], ['####', '####', '####', '####'], ['....', '.#..', '....', '...#']]
    window.scene = async name => {
      await window.setup(IDS[name], eye === 'top' ? 'top' : 'front')
      if (eye !== 'top') t.view.rig.frameHalf = 1.85
      t.view.rig.snap()
      if (name !== 'apart') return
      const g = t.game, st = t.stage
      t.startGame(3); const h = t.game
      apart.forEach((L, y) => L.forEach((row, z) => { for (let x = 0; x < 4; x++) if (row[x] === '#') { const c = [[x, y, z]]; if (row[x + 1] === '#') c.push([++x, y, z]); const q = h.board.add(c, (y * 2 + z + x) % 6); st.place(q.id, q.cells, q.color) } }))
      const rig = t.view.rig, guides = t.guides; void g
      window.frameHeld = () => { rig.frameTop = 4 + wide }; window.frameHeld(); if (t.guides === guides) t.guides = function () { guides.call(this); window.frameHeld() }
      h.supply = () => { h.phase = 'idle' }; h.enter('idle', 1e9); rig.top = eye === 'top'; rig.snap()
    }
    window.fire = name => {
      const g = t.game
      if (name !== 'apart') { g.release(false); return }
      g.enter('impact', RULES.impactWait); t.stage.handle({ type: 'land', blob: [...g.board.blobs.values()].at(-1) }, g)
    }
  }, [eye, wide])
}

async function shots(url, scene) {
  const { b, p } = await open({ width: Math.max(620, TILE), height: Math.round((Math.max(620, TILE) * 560) / 620), quality, url }), pics = []
  await p.addStyleTag({ content: 'body>:not(canvas){opacity:0!important}' }); await prepare(p, 0.2)
  await p.evaluate(async name => {
    const t = window.toron
    window.byHand(); await window.scene(name); window.go(160); window.fire(name)
    for (let i = 0; i < 400 && t.game.phase !== 'squeeze'; i++) window.go(1)
  }, scene)
  let at = 0
  for (const k of TICKS) {
    await p.evaluate(n => window.go(n), Math.round(k * 2) - at); at = Math.round(k * 2)
    await p.waitForTimeout(90); pics.push([`${k} tick`, (await p.screenshot()).toString('base64')])
  }
  await b.close()
  return pics
}

/** 録画。消えた瞬間の、録画の中での時刻も返す */
async function film(url, scene) {
  const { b, p } = await open({ width: 720, height: 720, quality, url })
  await p.addStyleTag({ content: 'body>:not(canvas){opacity:0!important}' }); await prepare(p, 1.2)
  const r = await p.evaluate(async name => {
    const t = window.toron, wait = ms => new Promise(r => setTimeout(r, ms))
    await t.audio.start(); t.audio.leadSec = () => 0
    const tap = t.audio.ctx.createMediaStreamDestination(); t.audio.master.connect(tap)
    await window.scene(name); await wait(900)
    const s = t.canvas.captureStream(60); s.addTrack(tap.stream.getAudioTracks()[0])
    const rec = new MediaRecorder(s, { mimeType: 'video/webm;codecs=vp9,opus', videoBitsPerSecond: 20e6, audioBitsPerSecond: 256e3 }), parts = [], marks = []
    let from = 0
    const handle = t.stage.handle.bind(t.stage)
    t.stage.handle = (e, g) => { handle(e, g); if (e.type === 'clear') marks.push((performance.now() - from) / 1000) }
    rec.ondataavailable = e => parts.push(e.data)
    await new Promise(r => { rec.onstart = r; rec.start() }); from = performance.now(); t.frameTimes.length = 0
    await wait(500); window.fire(name)
    const g = t.game; g.supply = () => { g.phase = 'idle' }
    while (!marks.length) await wait(10)
    while (g.phase !== 'idle') await wait(20)
    await wait(1500)
    const f = t.frameTimes.slice().sort((a, b) => a - b)
    await new Promise(r => { rec.onstop = r; rec.stop() })
    const u = new Uint8Array(await new Blob(parts).arrayBuffer())
    let x = ''; for (let i = 0; i < u.length; i += 32768) x += String.fromCharCode(...u.subarray(i, i + 32768))
    return { data: btoa(x), marks, frame: [f[f.length >> 1], f[Math.floor(f.length * 0.95)]] }
  }, scene)
  await b.close()
  return r
}

/** 二本の録画の、いちばん似る重ね方。後の方が何コマ遅れているか */
function shift(a, b) {
  const N = 48 * 48, [A, B] = [a, b].map(f => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', 'fps=60,scale=48:48,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 }))
  let best = 0, least = Infinity
  for (let s = -30; s <= 30; s++) {
    let sum = 0, n = 0
    for (let i = 30; i < 130; i++) { const p = i * N, q = (i + s) * N; if (p + N > A.length || q + N > B.length) break; for (let k = 0; k < N; k++) sum += (A[p + k] - B[q + k]) ** 2; n++ }
    if (n > 40 && sum / n < least) { least = sum / n; best = s }
  }
  console.log('ずれ', best, 'コマ'); return best
}

if (mode === 'stills') for (const scene of scenes.split(',')) {
  const rows = OLD ? await Promise.all([shots(OLD, scene), shots(base, scene)]) : [await shots(base, scene)]
  const { b } = await open({ width: 200, height: 200, quality: 'low', lab: null }), w = TILE, h = Math.round((w * 560) / 620)
  const p = await b.newPage({ viewport: { width: w * TICKS.length, height: rows.length * h } })
  await p.setContent(`<style>*{margin:0}body{display:grid;grid-template-columns:repeat(${TICKS.length},${w}px);font:600 21px sans-serif;color:#3a2856}div{position:relative;height:${h}px}b{position:absolute;left:14px;top:10px}</style>${rows.flatMap((r, i) => r.map(([t, d]) => `<div><img src="data:image/png;base64,${d}" width=${w}><b>${OLD ? (i ? '変更後 ' : '変更前 ') : ''}${t}</b></div>`)).join('')}`)
  await p.waitForFunction(() => [...document.images].every(i => i.complete))
  await p.screenshot({ path: `${out}${scene}.jpg`, type: 'jpeg', quality: 90 }); await b.close()
  console.log(`${out}${scene}.jpg`)
} else if (mode === 'video') {
  const dir = mkdtempSync(join(tmpdir(), 'presence-')), parts = []
  for (const scene of scenes.split(',')) {
    // 同時に録ると互いに遅くなるので、一本ずつ
    const pair = []
    for (const [k, url] of [['old', OLD], ['new', base]]) { const r = await film(url, scene), f = join(dir, `${scene}-${k}.webm`); writeFileSync(f, Buffer.from(r.data, 'base64')); pair.push([f, r]); console.log(scene, k, '消えた時刻', r.marks.map(v => v.toFixed(2)).join(' '), '描画の間隔', r.frame.map(v => v.toFixed(1)).join(' / 95% '), 'ms') }
    // 録画の始まりは一本ごとに数コマずれるので、画素を突き合わせてそろえ、消える少し前から並べる。音は変更後の側を使う(消去の音は変更前と同じ)
    const start = Math.max(0, pair[0][1].marks[0] - 0.6), slip = shift(pair[0][0], pair[1][0]), cut = slip < 0 ? [start - slip / 60, start] : [start, start + slip / 60], f = join(dir, `${scene}.mp4`), font = "fontfile='C\\:/Windows/Fonts/meiryo.ttc'", text = (s, x) => `drawtext=${font}:text='${s}':fontsize=26:fontcolor=0x3a2856:x=${x}:y=20`
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(cut[0]), '-i', pair[0][0], '-ss', String(cut[1]), '-i', pair[1][0], '-filter_complex',
      `[0:v]fps=60,scale=720:720,setsar=1,${text('変更前', 24)}[a];[1:v]fps=60,scale=720:720,setsar=1,${text(`変更後  ${LABEL[scene]}`, 24)}[b];[a][b]hstack=shortest=1[v]`, '-map', '[v]', '-map', '1:a', '-shortest', '-c:v', 'libx264', '-crf', '17', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', f])
    parts.push(f)
  }
  const list = join(dir, 'list.txt'); writeFileSync(list, parts.map(f => `file '${f.replaceAll('\\', '/')}'`).join('\n'))
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', out.endsWith('.mp4') ? out : `${out}melt.mp4`])
  rmSync(dir, { recursive: true })
} else if (mode === 'sound') {
  const { b, p } = await open({ width: 200, height: 200, quality: 'low', lab: null }), log = {}
  for (const board of ['one', 'full']) {
    const r = await p.evaluate(render, [board, +(process.env.LEN ?? 34)])
    for (const k of ['off', 'on']) writeFileSync(`${out}${board === 'one' ? 'think' : 'nearfull'}-${k}.wav`, wav(Buffer.from(r[k], 'base64')))
    log[board] = r.log
    console.log(board, '着地の山', r.log.landing, 'dB / 足した音', r.log.grains.map(g => `${g.at}s ${g.name} ${g.under}`).join(' | '), '/ 足した音の外の差', r.log.elsewhere)
  }
  writeFileSync(`${out}sound.json`, JSON.stringify(log, null, 1))
  await b.close()
}

function wav(pcm) {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22)
  h.writeUInt32LE(48000, 24); h.writeUInt32LE(192000, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

/** ページの中で、本番と同じ規則・物理・発音経路を、時間を飛ばして書き出す。音量はゲームの初期設定のままで、正規化しない */
async function render([board, long]) {
  const at = m => performance.getEntriesByType('resource').map(r => r.name).find(n => n.includes(`/src/${m}.ts`)) ?? `/src/${m}.ts`
  const [{ JellyAudio }, { Stage }, { Game }, { sounding, murmuring }] = await Promise.all(['audio/engine', 'app/stage', 'game/game', 'app/ahead'].map(m => import(at(m))))
  const make = async hushed => {
    const len = board === 'one' ? 36 : long, ctx = new OfflineAudioContext(2, 48000 * len, 48000), az = Math.PI / 6
    const au = new JellyAudio(([x, , z]) => { const p = x - 2, q = z - 2; return { pan: Math.max(-1, Math.min(1, (p * Math.cos(az) - q * Math.sin(az)) / 2.4)), depth: Math.max(0, Math.min(1, 0.5 - (p * Math.sin(az) + q * Math.cos(az)) / 5)) } })
    await au.attach(ctx); au.hushed = hushed
    let clock = 0
    Object.defineProperty(au, 'now', { get: () => clock })
    const later = window.setTimeout; window.setTimeout = () => 0
    const st = new Stage(new Proxy({}, { get: () => () => {} })), g = new Game(3)
    if (board === 'full') for (let y = 0; y < 5; y++) for (let z = 0; z < 4; z++) for (const x of [0, 2]) { if (z === y % 4 && x === (y & 1) * 2) continue; const q = g.board.add([[x, y, z], [x + 1, y, z]], (x + y * 2 + z) % 6); st.place(q.id, q.cells, q.color) }
    const drops = board === 'one' ? [0.8, 32.6] : [], dropped = []
    for (let n = 0; n < (len - 0.1) * 120; n++) {
      clock = n / 120
      if (n % 2 === 0) { g.tick(); for (const e of g.drain()) { st.handle(e, g); if (e.type === 'clear') au.dissolve(g.tickCount, e.wave.layers.length, clock) } st.follow(g.piece) }
      sounding(au, st, true); murmuring(au, st, g, true)
      if (drops.length && clock >= drops[0] && g.phase === 'hold') { drops.shift(); g.release(false); dropped.push(clock) }
    }
    const buf = await ctx.startRendering(); window.setTimeout = later
    return { buf, au, dropped }
  }
  const off = await make(true), on = await make(false), db = v => +(20 * Math.log10(Math.max(1e-9, v))).toFixed(1)
  const ch = r => [0, 1].map(i => r.buf.getChannelData(i)), A = ch(off), B = ch(on), peak = (from, to, f) => { let m = 0; for (let i = Math.max(0, Math.floor(from * 48000)); i < Math.min(A[0].length, to * 48000); i++) m = Math.max(m, f(0, i), f(1, i)); return m }
  const land = off.dropped.length ? peak(off.dropped[0], off.dropped[0] + 1.6, (c, i) => Math.abs(A[c][i])) : 0, diff = (c, i) => Math.abs(B[c][i] - A[c][i])
  let last = 0, elsewhere = 0
  const grains = on.au.idles.map(q => { elsewhere = Math.max(elsewhere, peak(last, q.ctxSec - 0.001, diff)); last = q.ctxSec + 0.75; const v = peak(q.ctxSec, q.ctxSec + 0.25, diff); return { at: +q.ctxSec.toFixed(2), name: q.name, spot: q.spot, second: q.second, cut: q.cut, peak: db(v), under: land ? +(db(v) - db(land)).toFixed(1) : null } })
  const pcm = r => { const [L, R] = ch(r), o = new Int16Array(L.length * 2); for (let i = 0; i < L.length; i++) { o[i * 2] = Math.max(-1, Math.min(1, L[i])) * 32767; o[i * 2 + 1] = Math.max(-1, Math.min(1, R[i])) * 32767 } let s = ''; const u = new Uint8Array(o.buffer); for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s) }
  return { off: pcm(off), on: pcm(on), log: { landing: land ? db(land) : null, hits: on.au.stats.map(s => ({ name: s.name, at: +s.ctxSec.toFixed(2), power: +s.power.toFixed(2) })), dropped: on.dropped, grains, elsewhere: Math.max(elsewhere, peak(last, 99, diff)) } }
}
