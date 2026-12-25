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
| `/` | はじめの画面。「はじめる」で、すぐパズルに入る |
| `/?lab` | 調整用。水色の肘形を赤いゼリーへ落とす基準シーンもここから開く。速度・硬さ・粘りを変え、圧縮量、接触時刻、音の強さ、フレーム時間を読む |
| `/?seed=4` | ピースの順番を固定する |

## 操作

| 操作 | マウス | 指 | キー |
|---|---|---|---|
| 動かす | 箱の中を左ドラッグ。クリックした列へ移すこともできる | 箱の中のどこからでも1本指でドラッグ。軽いタップでもその列へ移る | 矢印（見えている向き） |
| 回す / 倒す / 転がす | 下のボタン | 下のボタン | Q / W / E |
| 視点を回す | 箱の外を横にドラッグ、または左右のボタン | 箱の外を横に払う、または左右のボタン | A・D |
| 真上から見る | 下のボタン | 下のボタン | V |
| 落とす | 「落とす」 | 「落とす」 | Space |
| そっと置く | 「そっと」 | 「そっと」 | S を押したまま Space |
| 一時停止 | 右上のボタン | 右上のボタン | Esc |

ドラッグを終えたり、指が画面の外へ出たりしても落ちません。落とすのはボタンか Space だけです。

## 確かめる

```
npm test                       # 規則と物理（ブラウザ不要）
npm run e2e                    # 画面を通した確認。npm run dev と Chrome が必要
npm run bench -- 30 1920 1080 1 high   # 負荷。秒 幅 高さ dpr 画質。溶ける場面では、下ごしらえの準備完了率と、消える直前からの最長フレームも出す。最後は、連鎖のあと液が残る上で次の2手を落とす場面
npm run start:check            # 起動から最初の落下までの引っかかり。定常時とは分けて測る
npm run shots -- out/a-        # 同じ瞬間の画を撮り、描画の変更前後を見比べる
npm run listen -- out.wav 10 10   # ふつう10回、そっと10回、床、角、消去の音を本番の経路で書き出す
npm run melt -- stills out/a-  # 層が溶ける 0/150/300/450/600 ms の画。場面・視点・画質も選べる
npm run melt -- video out.webm sample,rear-corner,cascade   # 同じ場面を実時間で、ゲームの音ごと録る
#   環境変数 LATENCY=100 を付けると、出力が100 ms遅れる端末とみなし、先読みの予約を働かせたまま録る
npm run slime -- land out/a- normal      # 着地の 接触/最大圧縮/戻り/落ち着き/静止 の画
npm run slime -- clear out/a- sample     # 消去の開始から450 msまでと、上の塊を放して1・3・5・6.5秒後の画
npm run slime -- film out.webm sample    # 画面のボタンや指の動きも含めて、実時間で音ごと録る。sample のほか next・mouse・phone
#   環境変数 URL=http://localhost:5179/ を付けると、別の版を同じ条件で撮る
npm run audio:cut              # 原音から短い実音と、面が離れる音を切り出し直す
```

調整値はすべて `src/tuning.ts`。音の配合は `AUDIO` の `core`〜`peel`、接点の影と膜は `LOOK` の `touch`・`film`、受けのくぼみは `dent`〜`dentRate`（`dentRim` が受けのふちの盛り上がり、`dentFloor`・`dentFlare` が足元のつぶれと裾の広がり、`dentCling` が裾の粘り）、体の透け感は `scatter`・`haze`・`ember`・`shade`。くぼみは表示だけの処理（`src/render/dents.ts`）で、物理と音には影響しません。一時停止は、くぼみや膜も含めてその瞬間の画を保ちます。検証画面の速度0と手送りは、刻みを止めたまま形だけを落ち着かせるので、同じ刻みでも待つ長さで画が変わります。見比べる画は `npm run shots` のように待ち時間をそろえて撮ってください。`npm run listen` は4つめの引数で配合を一時的に変えられます（例 `'{"body":0,"peel":0.5}'`）。

消える層は、`MELT` の短い演出（溶け始めから約0.45秒で上の塊を放す）と、`RESIDUE` の残液（放してから約6秒）の二段で描きます。`MELT` は、液面の高さの時刻表 `level`、角のほどけ `soften`、垂れ `sag`・`droop`、色の境目の曲がり `bulge`、糸の太さ `neck` と切れる時刻 `snap`、液膜を残液へ渡す時刻 `swap`。`RESIDUE` は、寿命 `life`、縁の厚み `rim`、広い所の薄さ `dip`、寄り合いと粘り `mood`、押し出し `squeeze`、着地の波 `ripple`、消えぎわ `fade`・`last`。溶ける形は `src/render/melt.ts`、残液は `src/render/residue.ts`、両方が使う粒と輪郭の式は `src/render/liquid.ts` にあります。残液はゲームの刻みで進むので、一時停止中は形も寿命も止まり、次の消去が来ても前の液は消えません。どちらも表示だけの処理で、物理・規則・音へは何も返しません。糸と雫の本数は `QUALITY` の `strings`・`drips`・`loose`、残液の細かさは `pool`・`grains`・`seek`。残った塊を放す時刻は `RULES.squeezeTicks`。

ドラッグの遊び、マスの境目での踏みとどまり、視点を回す距離は `POINTER`。押した所から列を選ぶ計算は `src/app/grip.ts` にあります。

溶ける音の大きさは `AUDIO` の `melt`、着地に足す粘りは `stick`（ふつう）と `stickLight`（そっと）で、この2つを0にすると足す前の着地音に戻ります。溶ける音は1波につき1回だけ鳴ります。先に予約した音は、鳴る前に一時停止すれば取り消して再開後に入れ直し、鳴り始めていれば短く消して鳴らし直しません。端末の割り込みなどで音の時計だけが止まり、遊びが進んだときは、その間に過ぎた着地と消去の音を捨て、時計が戻っても鳴らしません。アプリが再開を頼んだ直後だけは、起きた瞬間に鳴るよう `AUDIO` の `wakeWait`（0.2秒）まで待ちます。実録の出どころは [素材台帳](./handoff/melt/SOURCES.md)。

`src/game` は規則、`src/physics` は柔体、`src/render` は光、`src/audio` は音、`src/app` は画面と操作。
