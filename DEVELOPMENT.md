# 開発の手引き

## よく使うコマンド

| コマンド | すること |
|---|---|
| `npm run dev` | 開発サーバー（http://localhost:5178/） |
| `npm run build` | 型検査して `dist/` へ組み立てる |
| `npm run preview` | `dist/` を確認する |
| `npm test` | 規則と物理の試験。ブラウザは不要 |
| `npm run e2e` | 画面を通した検査 |
| `npm run room` | 対戦の部屋。先に `npm run build` が要る |
| `npm run wasm` | `src/physics/solve.rs` を `solve.wasm` に作り直す。Rustが要る。直したときだけ |
| `npm run deploy` | 組み立てて公開する |

## 画面を通した検査

1. `npm run build`
2. 別の端末で `npm run room`
3. 別の端末で `npm run dev`。`src/` を変えたあとは起動し直す
4. `npm run e2e`

Chrome が要ります。1組だけなら、環境変数 `ONLY` に組の名前を渡します（例 `ONLY=pauses`）。

## コードの場所

| 場所 | 役割 |
|---|---|
| `src/tuning.ts` | 調整値のすべて。意味と単位も書いてある |
| `src/game` | 規則、形、得点 |
| `src/physics` | 柔体、触れている時間 |
| `src/render` | 描画。くぼみ、溶け、残液、融け合い、ラメ |
| `src/audio` | 音 |
| `src/app` | 画面、操作、保存 |
| `src/battle`、`src/net` | 対戦の画面、通信 |
| `server` | 対戦の部屋。規則は `room.ts`、Durable Object に載せる層は `worker.ts` |

保存データの鍵、`window.toron`、パッケージ名には、旧名「とろん」（toron）が残っています。鍵を変えると記録が読めなくなります。

## 変えるときの約束

**描画**
- くぼみ、溶け、残液、融け合い、ラメは表示だけの処理です。規則と物理へ何も返しません。
- 一時停止中は、形も残液の寿命も止まります。
- 画の比較は、待ち時間がそろう `npm run shots` で撮ります。検証場の速度0では、待つ長さで画が変わります。

**音**
- 溶ける音は1波に1回だけ鳴らします。
- 鳴る前に一時停止した音は、取り消して再開後に入れ直します。
- 鳴り始めた溶ける音は、短く消して鳴らし直しません。着地の音は、続きから鳴らします。
- 音の時計だけが止まった間に過ぎた音は捨てます。
- 曲は `src/audio/bgm.ts` が受け持ち、効果音をまとめる回路を通しません。鳴らすかどうかは `src/app/app.ts` の `music()` だけで決めます。
- 曲のつなぎ目は、ファイルの作り方（`scripts/cut-bgm.mjs`）と `BGM.loopFrom` の組で合っています。片方だけを変えません。
- 着地の音は、約0.2秒前に物理の先読みで決めます。描画の間隔で変えてはいけません。

**箱の広さ**
- 候補は `src/game/types.ts` の `WIDES` です。足すときは `index.html` の `#wide`、`BATTLE` の `plate` と `matchSec`、`src/net/talk.ts` の `oldest` も合わせます。

**物理の速い計算**
- `src/physics/solve.rs` は `World.substep` と同じ式を、同じ順で解きます。片方を直したらもう片方も直し、`npm run wasm` と `npm test` を通します。結果は末尾の桁まで一致します。

**対戦**
- 盤面は各端末が進めます。部屋が決めるのは、並びの種、時間、勝ち負けだけです。
- `src/net/talk.ts` のやりとりの形を変えたら、`VERSION` を上げます。

## 測る・撮る・書き出す

`npm run dev` を動かしてから使います。引数と環境変数は、各スクリプトの先頭にあります。

| コマンド | 使いどころ |
|---|---|
| `npm run bench` | 描画の負荷 |
| `npm run start:check` | 起動から最初の落下までの引っかかり |
| `npm run shots` | 描画の変更前後を、同じ瞬間の画で比べる |
| `npm run slime` | 着地と消去 |
| `npm run melt` | 層が溶けるところ |
| `npm run knead` | 融け合いと、離れるところ |
| `npm run gameplay` | 箱の壁、得点、残液、二度押し |
| `npm run presence` | 下からほどける消去、置いていない間の音 |
| `npm run listen` | 音を本番の経路で書き出す |
| `npm run bgm` | 曲と効果音を重ねた、約50秒の試聴素材を録る |

例：

```
npm run bench -- 30 1920 1080 1 high
npm run listen -- out.wav 10 10
```

録音からの切り出しは `npm run audio:cut` と `npm run audio:slime`（後者は ffmpeg が必要）。配信用の曲は `npm run audio:bgm` で、`review/bgm-demos/` の原音から作ります（ffmpeg が必要）。どれも開発サーバーは要りません。出どころは [溶ける音](./handoff/melt/SOURCES.md) と [着地まわり](./handoff/slime-mix/SOURCES.md) にあります。

## 公開

`npm run deploy` で、Cloudflare Workers の `softtetris` へ公開します。設定は `wrangler.jsonc` です。

元の住所（Cloudflare Pages の `toron`）には、記録と設定を新しい住所へ運ぶ案内のページを置いています。作り直すときは次を実行し、できた `dist-moved/` を配ります。

```
node scripts/moved.mjs https://softtetris.k3k.workers.dev/
```

受け取る側は `src/app/store.ts` の `adopt` です。記録は高いほうを残し、設定は新しい住所にまだないときだけ使います。
