// 本番と同じ規則・物理・発音経路で、聴き比べ用の音を書き出す。npm run dev を動かしてから:
//   npm run listen -- [出力先=listen.wav] [ふつうの回数=10] [そっとの回数=10] [配合の上書きJSON]
// 並びは ふつう → そっと → 床 → 角 → 広い面×3 → 長くなじんだ面が離れる → 連鎖。
// 環境変数: OLD=1 で以前の音、LEAD=ミリ秒 で先回り、FPS=描画の間隔、LOG=記録の出力先(JSON)。
// 音量はゲームの初期設定(80%)のまま。正規化や補正はしない。
import { chromium } from 'playwright-core'
import { writeFileSync } from 'node:fs'
const [out = 'listen.wav', normal = 10, low = 10, mix = '{}'] = process.argv.slice(2), { OLD, LEAD = 0, FPS = 60, LOG } = process.env
const b = await chromium.launch({ channel: 'chrome', headless: true })
const p = await b.newPage()
p.on('pageerror', e => { console.error(e.message); process.exitCode = 1 })
await p.goto(`${process.env.URL ?? 'http://localhost:5178/'}src/app/icons.ts`)
const r = await p.evaluate(async ({ normal, low, mix, old, lead, fps }) => {
  const [{ JellyAudio, AUDIO }, { Stage }, { SoftBody }, { TOY }, { KNEAD }, { Game }, { ROTATIONS }, { SLIME, RULES }, { sounding, landingsAhead, meltAhead }, { drops }] = await Promise.all([
    ...['audio/engine', 'app/stage', 'physics/body', 'app/toy', 'app/knead', 'game/game', 'game/shapes', 'tuning', 'app/ahead'].map(m => import(`/src/${m}.ts`)), fetch('/handoff/cases.json').then(q => q.json())])
  for (const [k, v] of Object.entries(mix)) (k in SLIME ? SLIME : AUDIO)[k] = v
  const plan = [...Array(normal).fill('normal'), ...Array(low).fill('low'), 'floor', 'corner', 'wide', 'wide', 'wide', 'part', 'cascade'], span = k => (k === 'part' ? 2.6 : k === 'cascade' ? 4.2 : 1.5)
  const WIDE = { base: [{ cells: [[0, 0, 1], [1, 0, 1], [2, 0, 1]], color: 1 }], cells: [[0, 1, 1], [1, 1, 1], [1, 2, 1]], pivot: [1, 2, 1], gap: TOY.normal.gap }
  const ctx = new OfflineAudioContext(2, Math.ceil(48000 * (plan.reduce((s, k) => s + span(k), 0) + 0.5)), 48000), az = Math.PI / 6
  const au = new JellyAudio(([px, , pz]) => {
    const x = px - 2, z = pz - 2
    return { pan: Math.max(-1, Math.min(1, (x * Math.cos(az) - z * Math.sin(az)) / 2.4)), depth: Math.max(0, Math.min(1, 0.5 - (x * Math.sin(az) + z * Math.cos(az)) / 5)) }
  })
  await au.attach(ctx)
  au.classic = old
  // 書き出し用の文脈の時計は進まないので、場面の時計を代わりに見せる。使い終えた声を切り離すタイマーは、書き出しより先に動かさない
  let clock = 0
  Object.defineProperty(au, 'now', { get: () => clock })
  const later = window.setTimeout
  window.setTimeout = () => 0
  const seen = []
  const touch = au.touch.bind(au)
  au.touch = (e, at) => { for (const q of e) seen.push({ kind: q.kind, sec: q.timeSec, strength: q.strength, length: q.length, pair: q.pair }); touch(e, at) }
  const st = new Stage(new Proxy({}, { get: () => () => {} })), world = st.world, marks = [], batch = Math.round(120 / fps)
  let start = 0
  for (const kind of plan) {
    const s = kind === 'wide' ? WIDE : TOY[kind]
    au.reset(); st.reset()
    let game = null, half = 0
    if (s) s.base.forEach((q, n) => st.place(n + 1, q.cells, q.color))
    else {
      game = new Game(3)
      if (kind === 'part') for (const [cells, color] of KNEAD.part.blobs) { const q = game.board.add(cells.map(c => [...c]), color); st.place(q.id, q.cells, q.color) }
      else {
        const c = drops.find(q => q.id === kind), key = a => a.map(v => v.join()).sort().join(' ')
        c.layers.forEach((L, y) => L.forEach((row, z) => { for (let x = 0; x < 4; x++) if (row[x] === '#') { const cells = [[x, y, z]]; if (row[x + 1] === '#') cells.push([++x, y, z]); const q = game.board.add(cells, y % 6); st.place(q.id, q.cells, q.color) } }))
        const goal = key(c.local.map(v => [v[0] + c.originXZ[0], v[1] + c.expected.landingY, v[2] + c.originXZ[1]])), back = game.drain()
        let last = []
        find: for (const mat of ROTATIONS) for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) { game.hold(c.shape, 0, { mat, x, z }); last = game.drain(); const t = game.target(); if (t && key(t.cells) === goal) break find }
        for (const e of [...back, ...last]) st.handle(e, game)
      }
    }
    // 落ち着くまで(離れる場面では8秒なじむまで)は聞かない
    for (let n = 0; n < (kind === 'part' ? 960 : 240); n++) { st.step(); st.bonds.drain() }
    if (s) {
      const e = world.add(new SoftBody(9, s.cells, 0, s.pivot))
      e.setPose([e.pivot[0], e.pivot[1] + s.gap, e.pivot[2]], [0, 0, 0, 1]); e.drop(e.pivot[1])
    } else if (kind === 'part') { game.drain(); game.enter('impact', RULES.impactWait); st.handle({ type: 'land', blob: [...game.board.blobs.values()].at(-1) }, game) }
    else game.release(false)
    // 落下の長さによらず、着地が場面の0.6秒目に来るようにする
    const at = start + (s ? 0.6 - Math.sqrt(2 * s.gap / 24) : 0.1), steps = Math.floor((span(kind) - (at - start) - 0.12) * 120)
    marks.push({ kind, at: start, first: world.time })
    clock = Math.max(0, at)
    for (let n = 1; n <= steps; n++) {
      if (game) {
        if (half === 0 && !['supply', 'hold', 'over'].includes(game.phase)) { game.tick(); for (const e of game.drain()) { st.handle(e, game); if (e.type === 'clear') au.dissolve(game.tickCount, e.wave.layers.length, clock) } }
        half ^= 1
      }
      sounding(au, st, true)
      if (n % batch) continue
      clock = Math.max(0, at + n / 120)
      if (lead) { landingsAhead(au, st, lead, 1 / fps); if (game) meltAhead(au, game, half, lead, 1 / fps) }
    }
    const round = v => (v === undefined ? undefined : +v.toFixed(4)), m = marks.at(-1), sec = v => (v === undefined ? undefined : round(v - m.first))
    m.hits = au.stats.splice(0).filter(q => q.id >= 0).map(q => ({ name: q.name, power: round(q.power), touched: sec(q.contactSec), started: round(q.ctxSec - at), detail: q.detail ?? null, ...(old ? { peels: q.peels ?? 0, stick: q.stick !== undefined } : {}) }))
    m.fines = au.fines.splice(0).map(q => ({ kind: q.kind, name: q.name, touched: sec(q.sec), started: round(q.ctxSec - at), level: round(q.level), pair: q.pair }))
    m.melts = au.melts.splice(0).map(q => ({ take: q.take + 1, started: round(q.ctxSec - at), layers: q.layers }))
    m.bonds = seen.splice(0).map(q => ({ ...q, sec: sec(q.sec), strength: round(q.strength), length: round(q.length) }))
    m.begin = round(at); delete m.first
    start += span(kind); clock = start - 0.12
    for (const v of [...au.voices.values()]) au.close(v, 0.1, clock)
    au.voices.clear()
  }
  const buf = await ctx.startRendering()
  window.setTimeout = later
  const L = buf.getChannelData(0), R = buf.getChannelData(1), o = new Int16Array(L.length * 2)
  for (let i = 0; i < L.length; i++) { o[i * 2] = Math.max(-1, Math.min(1, L[i])) * 32767; o[i * 2 + 1] = Math.max(-1, Math.min(1, R[i])) * 32767 }
  let s = ''; const u = new Uint8Array(o.buffer)
  for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768))
  return { pcm: btoa(s), marks }
}, { normal: +normal, low: +low, mix: JSON.parse(mix), old: !!OLD, lead: +LEAD / 1000, fps: +FPS })
await b.close()
const pcm = Buffer.from(r.pcm, 'base64'), h = Buffer.alloc(44)
h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22)
h.writeUInt32LE(48000, 24); h.writeUInt32LE(192000, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
writeFileSync(out, Buffer.concat([h, pcm]))
if (LOG) writeFileSync(LOG, JSON.stringify(r.marks, null, 1))
for (const m of r.marks) {
  const at = v => (m.begin + v).toFixed(2), hit = m.hits.filter(q => q.power > 0.06).map(q => `${at(q.started)} ${q.name}(${q.power.toFixed(2)})${q.peels ? `+離れ際${q.peels}` : ''}${q.stick ? '+粘り' : ''}`)
  console.log(`${m.at.toFixed(1)}秒`.padStart(7), m.kind.padEnd(8), [...hit, ...m.fines.map(q => `${at(q.started)} 〔${q.name}〕`), ...m.melts.map(q => `${at(q.started)} 溶ける${q.take}`)].join('  '))
}
