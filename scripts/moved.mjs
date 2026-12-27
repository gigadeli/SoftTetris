// 元の住所(Pages)に残す案内のページを、行き先を入れて dist-moved/ に作る
// 使い方: node scripts/moved.mjs https://softtetris.〈名前〉.workers.dev/
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
const to = new URL(process.argv[2] ?? '')
if (to.protocol !== 'https:' || to.pathname !== '/' || to.search || to.hash) throw new Error('行き先は https://…/ の形で渡してください')
const dir = new URL('../dist-moved/', import.meta.url)
mkdirSync(dir, { recursive: true })
writeFileSync(new URL('index.html', dir), readFileSync(new URL('../moved/index.html', import.meta.url), 'utf8').replaceAll('%NEW%', to.href))
console.log(`dist-moved/index.html → ${to.href}`)
