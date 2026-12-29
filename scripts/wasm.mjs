// 柔体の解 src/physics/solve.rs を solve.wasm に作り直す。Rust と、rustup target add wasm32-unknown-unknown が要る
//   npm run wasm
import { execFileSync } from 'node:child_process'
const C = v => ['-C', v]
execFileSync('rustc', ['--edition', '2021', '--crate-type', 'cdylib', '--target', 'wasm32-unknown-unknown', ...C('opt-level=3'), ...C('panic=abort'), ...C('target-feature=+simd128'), ...C('lto'),
  ...['--no-entry', '--strip-all', '--export=__heap_base'].flatMap(a => C(`link-arg=${a}`)), '-o', 'src/physics/solve.wasm', 'src/physics/solve.rs'], { stdio: 'inherit' })
