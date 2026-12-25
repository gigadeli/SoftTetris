# とろん

ひとつ落として、押し合いと余韻をながめる立体ゼリーパズル。体験の意図は [DESIGN.md](./DESIGN.md)、実装の前提は [IMPLEMENTATION.md](./IMPLEMENTATION.md)。

## 動かす

Node.js 22 以降と、WebGL 2 が使えるブラウザが要ります。

```
npm install
npm run dev        # http://localhost:5178/
npm run build      # 型検査して dist/ へ
npm run preview    # dist/ を確認
```

| 入口 | 内容 |
|---|---|
| `/` | はじめの画面。「ひとつだけ落としてみる」が基準シーン、「はじめる」がパズル |
| `/?lab` | 調整用。速度・硬さ・粘りを変え、圧縮量、接触時刻、音の強さ、フレーム時間を読む |
| `/?seed=4` | ピースの順番を固定する |

## 操作

| 操作 | キー | タッチ |
|---|---|---|
| 動かす | 矢印（見えている向き） | 箱の上をドラッグ |
| 回す / 倒す / 転がす | Q / W / E | 下のボタン |
| 視点を回す / 真上 | A・D / V | 台座をスワイプ / 下のボタン |
| 落とす | Space | 下のボタン |
| そっと置く | S を押したまま Space | 「そっと」 |
| 一時停止 | Esc | 右上のボタン |

## 確かめる

```
npm test                       # 規則と物理（ブラウザ不要）
npm run e2e                    # 画面を通した確認。npm run dev と Chrome が必要
npm run bench -- 30 1920 1080 1 high   # 負荷。秒 幅 高さ dpr 画質。溶ける場面では、下ごしらえの準備完了率と、消える直前からの最長フレームも出す
npm run start:check            # 起動から最初の落下までの引っかかり。定常時とは分けて測る
npm run shots -- out/a-        # 同じ瞬間の画を撮り、描画の変更前後を見比べる
npm run listen -- out.wav 10 10   # ふつう10回、そっと10回、床、角、消去の音を本番の経路で書き出す
npm run melt -- stills out/a-  # 層が溶ける 0/150/300/450/600 ms の画。場面・視点・画質も選べる
npm run melt -- video out.webm sample,rear-corner,cascade   # 同じ場面を実時間で、ゲームの音ごと録る
#   環境変数 LATENCY=100 を付けると、出力が100 ms遅れる端末とみなし、先読みの予約を働かせたまま録る
npm run audio:cut              # 原音から短い実音と、面が離れる音を切り出し直す
```

調整値はすべて `src/tuning.ts`。音の配合は `AUDIO` の `core`〜`peel`、接点の影と膜は `LOOK` の `touch`・`film`、受けのくぼみは `dent`〜`dentRate`、体の透け感は `scatter`・`haze`・`ember`・`shade`。くぼみは表示だけの処理（`src/render/dents.ts`）で、物理と音には影響しません。`npm run listen` は4つめの引数で配合を一時的に変えられます（例 `'{"body":0,"peel":0.5}'`）。

層が溶ける動きは `MELT`（厚みの時刻表 `level`、垂れ `droop`、色ごとの盛り上がり `mound`、糸の太さ `neck` と切れる時刻 `snap`、膜の残る面積の時刻表 `film`、しずく `bead`）。形は `src/render/melt.ts` が消去からの刻みだけで決め、物理・規則・音へは何も返しません。糸・しずく・雫の本数の上限は `QUALITY` の `strings`・`beads`・`drips`・`loose`（1回の消去の合計。`drips` は糸の先に下がる雫も含み、`loose` はそのうち単独で落ちる分）。残った塊を放す時刻は `RULES.squeezeTicks`。溶ける音の大きさは `AUDIO` の `melt`、着地に足す粘りは `stick`（ふつう）と `stickLight`（そっと）で、この2つを0にすると足す前の着地音に戻ります。溶ける音は1波につき1回だけ鳴ります。先に予約した音は、鳴る前に一時停止すれば取り消して再開後に入れ直し、鳴り始めていれば短く消して鳴らし直しません。実録の出どころは [素材台帳](./handoff/melt/SOURCES.md)。

`src/game` は規則、`src/physics` は柔体、`src/render` は光、`src/audio` は音、`src/app` は画面と操作。
