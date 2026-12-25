// プロジェクト直下から node review/low-step.mjs。描画と音声出力は使わない。
// 描画だけをスタブにし、実際の Game と Stage を60 Hz / 120 Hzで駆動する。
import { createServer } from 'vite'

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
})
try {
  const { Game } = await vite.ssrLoadModule('/src/game/game.ts')
  const { Stage } = await vite.ssrLoadModule('/src/app/stage.ts')
  const { PHYS } = await vite.ssrLoadModule('/src/tuning.ts')
  for (const substeps of [6, 4]) for (const wait of [3, 45]) {
    PHYS.substeps = substeps
    const g = new Game(1)
    const stage = new Stage(new Proxy({}, { get: () => () => {} }))
    for (let y = 0; y < 4; y++) {
      const row = g.board.add([[2, y, 1], [2, y, 2]], 1)
      stage.place(row.id, row.cells, row.color)
    }
    const piece = g.hold('bar', 0, { x: 0, z: 1 })
    const hits = []
    function tick() {
      g.tick()
      for (const event of g.drain()) stage.handle(event, g)
      stage.follow(g.piece)
      for (let i = 0; i < 2; i++) for (const c of stage.step()) {
        if (c.phase === 'begin' && c.pair.includes(piece.id)) hits.push(c.approach)
      }
    }
    g.setLow(true)
    for (let i = 0; i < 120; i++) tick()
    g.move(1, 0)
    for (let i = 0; i < wait; i++) tick()
    const body = stage.world.bodies.get(piece.id)
    const y0 = body.pos[1]
    g.release(true)
    tick()
    const y1 = body.pos[1], phase = g.phase
    for (let i = 0; i < 240; i++) tick()
    const maxError = Math.max(...body.x.map((x, i) => Math.abs(x - body.goal[i])))
    console.log({ substeps, wait, y0, y1, phase, maxApproach: Math.max(0, ...hits),
      maxError, asleep: body.asleep, drops: g.drops, faults: stage.world.faults })
  }
} finally {
  await vite.close()
}
