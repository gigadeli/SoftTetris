import { defineConfig } from 'vitest/config'

export default defineConfig({
  base: './',
  // 設計資料や試聴用ミックスを公開フォルダ経由で配信しない
  publicDir: false,
  build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 900 },
  server: { port: 5178, strictPort: true, watch: { ignored: ['**/*.zip', '**/*.wav', '**/*.png'] } },
  test: { include: ['tests/**/*.test.ts'] },
})
