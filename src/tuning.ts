import type { Wide } from './game/types'

/**
 * 調整値はここだけに置く。長さはマス、時間は秒、質量は1マス=1。
 * 本番と検証場(?lab)で同じ値を使う。
 */
export const RULES = {
  tickHz: 60,
  gravity: 24,            // マス/秒²
  hoverGap: 2.5,          // 通常の構え。いちばん高い山からの高さ
  hoverMin: 3.2,          // 空の箱でも、ある程度の高さから落とす
  hoverMax: 6.5,
  lowGap: 0.4,            // 「そっと」の高さ
  gentleWait: 4,          // 「そっと」で構えが静まってから離すまで tick
  liftSpeed: 16,          // 構えの上下移動の上限 マス/秒
  carryRate: 24,          // 構えが目標へ寄る速さ(臨界減衰) rad/秒
  lowerRate: 11,          // 低い構えへ下ろす速さ rad/秒
  tailRate: 17,           // 柔らかい先端が構えに追いつく速さ rad/秒
  turnRate: 17,           // 回転が目標へ寄る速さ 1/秒
  carryMargin: 0.2,       // 山を越えるときに空ける高さ
  appearGap: 0.9,         // 現れるときに構えより上から寄ってくる高さ
  impactWait: 9,          // 到着から次の判定まで tick(約0.15秒)
  squeezeTicks: 27,       // 完成層が溶け、上の塊を放すまで tick(0.45秒)
  supplyWait: 16,         // 判定後、次のピースが現れるまで tick
}

/** 次に出てくるゼリー。画面の #next の枠のまんなかに、本物と同じ描き方で小さく浮かべる */
export const NEXT = {
  appear: 9,              // 替わるときに現れる速さ 1/秒
  near: 8.5,              // 箱の中心よりどれだけ手前に置くか マス。箱に隠れず、奥行きの範囲(10)にも収まる
  small: 0.7,             // 現れ始めの大きさ
  shine: 0.4,             // 表の照り返し。小さな姿では上面が白く飛び、形と色が読みにくくなるので弱める
}

/** 得点。盤面の出来事だけで決まり、落とし方・速さ・眺めた時間では変わらない */
export const SCORE = {
  place: 10,              // 操作ピースが盤面に着いた
  layer: 100,             // 1波で消したN面に、これ × N² × その手の何波目か
}

/** 対戦。じゃまは平たい板で、消した点 ÷ 100 枚を送る */
export const BATTLE = {
  plate: { 4: [2, 2], 5: [3, 3], 6: [3, 4], 7: [4, 4] } as Record<Wide, readonly [number, number]>,
  /** 入らないときは、この順に小さくする */
  smaller: [[4, 4], [3, 4], [3, 3], [2, 3], [2, 2], [1, 2], [1, 1]] as readonly (readonly [number, number])[],
  most: 3,                // 一度に落ちる枚数
  holdSec: 10,            // 一手の持ち時間
  matchSec: { 4: 180, 5: 300, 6: 420, 7: 600 } as Record<Wide, number>,
  from: 7.3, gap: 1.25,   // 板が落ち始める高さと、続く板との間 マス
  color: 6,               // JELLIES の番号。ピースには出ない
}

export const PHYS = {
  hz: 120,                // 接触収集と記録の刻み
  substeps: 6,            // 6反復×1回の代わりに6分割×1反復。同じ計算量で硬さと減衰が安定する
  sub: 3,                 // 1マスの分割数(各軸)
  gravity: RULES.gravity,
  inset: 0.012,           // 表示面と接触面を格子面からわずかに内側へ
  cornerRadius: 0.2,      // 接触形状の角丸
  // --- 弾性 ---
  edgeStiffness: 1900,    // 辺ばね。小さいほどよく曲がる
  edgeDampTime: 0.007,   // 内部粘性の時定数。揺れの本数を決める
  bulk: 52000,            // 体積弾性。大きいほど潰れても体積を失わない
  drag: 0.5,              // 全体の減衰 1/秒
  settleDrag: 9,          // 静まる段階の減衰 1/秒
  settleFrom: 0.62,       // 着地後この時刻から静まる
  settleTo: 1.15,
  // --- 配置姿勢への復元(角速度 rad/秒) ---
  heldPivot: 46, heldRim: 12.4, heldGravity: 0.42,
  fallNode: 7, fallRigid: 16,
  restRigid0: 13, restRigid1: 24,   // 着地直後 → 静止
  restNode0: 1.5, restNode1: 10,
  restRampFrom: 0.04, restRampTo: 0.75,
  poseDamping: 0.32,
  // --- 接触 ---
  friction: 0.55,
  contactCompliance: 2.0e-6,
  wakeSpeed: 0.7,
  sleepSpeed: 0.035, sleepAfter: 0.18,
  mergeGap: 0.03,         // 同じ接触をまとめる時間
  releaseGrace: 0.09,     // 離れてから終了とみなすまで
  clusterRadius: 1.25,
}

export const LOOK = {
  roundWidth: 0.4,        // 表示メッシュの角丸の幅。広いほど面がふくらみ、反射が帯になる
  scatter: 0.72,          // 濁り。小さいほど奥が透ける
  haze: 0.045,            // 奥の景色のぼけ。厚さ1マスあたり
  ember: 0.54,            // 光の抜ける側に溜まる明るさ
  shade: 0.30,            // 光の入る側が沈む割合
  touch: 0.2,             // 接した境目に落ちる影の幅(マス)
  touchPress: 0.8,        // 潰れに応じて影が広がる割合
  film: 0.075,            // 境目を満たす濡れた膜の幅(マス)
  // --- 受けのくぼみ。物理の潰れを表示の上で深く見せる。物理と音には影響しない ---
  dent: 1.35,             // 潰れ1あたりに足す深さ(マス)
  dentRest: 0.055,        // 載っているだけのときの沈み(マス)
  dentMax: 0.26,
  dentWidth: 0.42,        // 足の外へ広がる裾(マス)
  dentRim: 0.17,          // ふちの盛り上がり(深さに対する割合)
  dentFloor: 0.6,         // 台座に着いたとき、潰れ1あたりに足元をつぶす深さ(マス)
  dentFlare: 1.55,         // 足元の裾の、横への張り出し(深さに対する割合)
  dentCling: 6,           // 広がった裾が、面に粘りながら戻る速さ 1/秒
  dentRate: 55,           // 潰れに追いつく速さ 1/秒
  dentLoose: 5,           // 支えを失った沈みが戻る速さ 1/秒
  ior: 1.35,
  bubblesPerCell: 7,
  faceParams: {
    high: [0, 0.055, 0.13, 0.22, 0.34, 0.5, 0.66, 0.78, 0.87, 0.945, 1],
    low: [0, 0.09, 0.22, 0.5, 0.78, 0.91, 1],
  },
}

/**
 * 消える層が溶ける動き。時刻は消去の開始からの tick(60 Hz)、長さはマス。
 * 解放は RULES.squeezeTicks。液膜は swap で残液(RESIDUE)に替わり、糸だけが end まで残る。
 */
export const MELT = {
  end: 36,                // 糸が引き戻され、短い演出の描画資源を返す
  swap: 29,               // 液膜を残液へ渡す。渡す直前には、形も色も残液と同じになっている
  gather: [12, 15] as const,  // 液が寄り集まり始める、縁が現れ始める
  level: [[0, 1], [5, 0.94], [12, 0.66], [18, 0.36], [24, 0.15], [27, 0.11]] as const,   // 液面の高さ。元の厚みを1とする
  // --- 下から上へほどける。時刻のずれは、溶ける前の高さだけで決まる ---
  climb: 7,               // 底がほどけ始めてから、上の角がほどけ始めるまで tick
  loosen: 12,             // 一つの高さが、ほどけ始めてから液になりきるまで tick
  corner: [1, 9] as const,    // 角の丸みと溝が埋まる(底での時刻。上は climb だけ遅れる)
  hem: 0.2,               // 裾が壁まで広がり、上がまだ残っている間の、上の引っ込み(マス)
  hemAt: [1, 8, 13, 22] as const,   // 裾が見え始め、いちばん広がり、上が崩れて追いつき始め、差がなくなる
  hemHigh: [0.1, 0.62] as const,    // 裾が広がりきった高さと、上の輪郭へ移りきる高さ(元の厚みを1とする)
  hemRound: 0.16,         // 箱の四隅で、裾の角を丸く残す幅(マス)
  lip: 0.6,               // 裾の縁が丸いまま広がる間の、壁ぎわの埋まり方。残りは液がなじむときに埋まる
  sag: [5, 21] as const,      // 縁で垂れる
  sagOpen: [3, 17] as const,  // 下が空いた所で垂れる
  bulge: 0.42,            // 渦に沿って押し流される道のり。色の境目が曲がる
  droop: 0.25,            // 垂れの最大
  mound: 0.07,            // 色ごとの盛り上がり。境目がこの深さだけ浅い谷になる
  wave: 0.07,             // 液面の起伏
  lag: 2,                 // 場所による溶け始めの遅れ tick。上下の順が読めるよう、climb より小さくする
  meniscus: 0.15,         // 糸の根元が液面を引き上げる高さ
  draw: 34, hurry: 10,     // 液だまりの芯へ引く強さ、解放までに寄り集まりを急がせる倍率
  neck: [[3, 0.27], [9, 0.21], [15, 0.115], [20, 0.05], [24, 0.022]] as const,   // 糸の太さ(半径)
  snap: [24.2, 26.2] as const,   // 糸が切れる時刻。複数あれば順にずらす
  recoil: 4.5,            // 切れた糸が引き戻されるまで tick
  drip: 0.125,            // 落ちる雫の半径
  dense: 7.5,             // 薄くなっても色が残るよう、色を濃く集める上限
  dropDense: 3.4,         // 糸と雫の色の濃さ
}

/**
 * 解放のあとに残る液。表示専用で、盤面・衝突・音には何も返さない。
 * 時刻は放してからの tick、長さはマス。
 */
export const RESIDUE = {
  life: 360,              // 放してから、最後の一滴が消えるまで(6秒)
  rim: 0.105,             // 縁の厚み
  dip: 0.42,              // 広い所の中ほどが、縁より薄い割合
  swell: 0.05,            // 押し寄せて粒が詰まった所の盛り上がり
  grain: [0.42, 0.58] as const,  // 粒の半径。ばらつきが輪郭の不揃いを作る
  gain: 0.42,             // 粒1つの濃さ。小さいほど、いくつか集まって初めて液に見える
  dense0: 2.4,           // 粒が落ち着く詰まり具合
  mood: { pull: 5, push: 9, near: 1.2, visc: 9, drag: 9 },   // 寄り合う・押し返す・離れる強さ、粘り、抵抗。溶けている膜も同じ値で動く
  thin: { visc: 6.5, drag: 7.5, rim: 0.095, over: 0.3 },   // 残液になってから、over 秒かけて移る粘り、抵抗、縁の厚み。小さいほど水っぽい
  tighten: 0.75, drift: 0.09,   // 時間とともに寄り集まる割合、ゆっくりした流れの速さ マス/秒
  wall: 0.13,             // 粒が箱の壁に近づける距離
  creep: 0.11,            // 塞がったマスの下や、支えの端へはみ出す幅
  lip: 0.24, groove: 0.075,   // 端で垂れる深さ、塊の間の溝を満たす深さ
  squeeze: 3.4,           // 載ってきた塊の下から押し出される速さ マス/秒
  splash: 1.5,            // 着地で外へ押される速さ マス/秒
  ripple: 0.05,           // 着地で縁へ伝わる波の高さ
  rippleSpeed: 3.1,       // その速さ マス/秒
  roll: 0.055,            // 液面のゆっくりしたうねりの傾き
  fade: 66, last: 24,     // 一つの粒と、最後に残る滴が薄れて消えるまで tick
}

/**
 * 長く触れた塊どうしの融け合い。age は安定して面で触れてからの秒、長さはマス。
 * 接触の経過は物理の刻みで進み、描画と音が同じ値を読む。盤面・衝突・得点には何も返さない。
 */
export const FUSE = {
  // --- 触れているかの判定 ---
  near: 0.05,             // 向かい合う面のすき間がこれより小さければ、触れている
  slack: 0.3,             // 面に沿ったずれが、これを超えたら同じ面とはみなさない
  calm: 2.2,              // 触れ始めとみなす、向かい合う面の相対速度の上限 マス/秒
  hold: 0.03,             // これだけ続いて初めて、安定した接触と数える(秒)
  grace: 0.12,            // 揺れで離れても、これまでは続いているとみなす(秒)
  tear: 0.1,              // すき間がこれを超えたら、揺れではなく離れ始め
  // --- 進み方 ---
  shape: [[0, 0], [0.5, 0.02], [2, 0.44], [5, 0.86], [10, 1]] as const,     // 溝が埋まり、反射がつながる割合
  clear: [[0, 0], [0.7, 0], [2, 0.3], [5, 0.8], [10, 1]] as const,          // 内側の合わせ目が見えなくなる割合
  depth: [[0, 0], [0.6, 0], [2, 0.03], [5, 0.065], [10, 0.095]] as const,   // 色が片側へにじむ深さ
  streak: [[0, 0], [1, 0], [2, 0.06], [5, 0.19], [10, 0.24]] as const,      // 色の筋が、にじみのさらに先へ入り込む長さ
  late: 1.2,              // 片方の色が先に入り、もう片方が遅れて回り込む差(秒)
  press: 0.5,             // 強く押し込まれた面ほど筋が長くなる割合
  swirl: 0.9,             // うねりが収まるまでに模様が進む量(rad)
  // --- 引き離されるとき ---
  reach: [0.1, 0.56] as const,    // 切れるまでに伸びる長さ。弱い密着から、なじみきった密着まで
  neck: [0.05, 0.17] as const,    // 首の太さ(半径)。同じく
  bulge: 0.13,            // 首の根元で面が引かれる高さの上限
  recoil: 0.26,           // 切れた首が両端へ戻るまで(秒)
  relax: 0.1,             // 離れた面の溝が、元の丸みへ戻る速さの時定数(秒)
  stain: 4.5,             // 離れたあと、端に残った色がなじんで薄れる時定数(秒)
  threads: 5,             // 同時に描く首と糸の上限
} as const

/** 吸収(線形空間・1マスあたり)と散乱色。名前は果物の色。 */
export const JELLIES = [
  { name: '水色', absorb: [2.7, 0.34, 0.42], scatter: [0.012, 0.55, 0.52] },
  { name: '赤', absorb: [0.16, 3.1, 1.75], scatter: [0.84, 0.035, 0.15] },
  { name: '橙', absorb: [0.08, 1.15, 3.6], scatter: [0.98, 0.27, 0.02] },
  { name: '黄', absorb: [0.05, 0.17, 2.9], scatter: [1.0, 0.78, 0.05] },
  { name: '紫', absorb: [0.80, 1.85, 0.32], scatter: [0.42, 0.15, 0.68] },
  { name: '緑', absorb: [1.45, 0.22, 1.7], scatter: [0.22, 0.68, 0.20] },
  // 対戦のじゃまの板だけに使う
  { name: '黒', absorb: [2.6, 3.0, 2.7], scatter: [0.045, 0.030, 0.050] },
] as const

/** じゃまの板に散らすラメ。大小とも [1マスの分割数, 密度, 半径(分割した1マスに対して)] */
export const GLITTER = {
  big: [6, 0.22, 0.42], fine: [13, 0.20, 0.42],
  reach: 1.0,             // 表からこの深さまで描く(マス)。奥の箔は黒い地に沈んで見えない
  gone: [2, 13],          // 溶け始めてから、この間に液へ紛れて消える(刻み)
  rim: [0.20, 0.17, 0.30], // 板どうしの境目が分かるように、縁へ足す光
} as const

export const CAMERA = {
  fov: 21, elevation: 36, azimuth: 30, topElevation: 86,
  // 基準シーンだけの向き。箱の手前の角が、水色の自由な先端に重ならない
  toyAzimuth: 16,
}

/** 指とマウス。長さの単位は、断りがなければ CSS px */
export const POINTER = {
  slackMouse: 4, slackTouch: 8,   // 動かし始めたとみなすまでの遊び
  stick: 0.08,                    // マスの境目で、今のマスに留まる幅(マス)
  tapMs: 450,                     // これより長く押したら、列を選ぶ一押しとはみなさない
  twiceMouse: 300, twiceTouch: 350,   // 同じ狙いを二度押して落とすときの、離してから次に離すまで(ms)
  nearMouse: 6, nearTouch: 16,    // その二度の、離した所どうしの距離(CSS px)
  margin: 0.1,                    // 箱の外でも、箱の中とみなす幅(マス)
  turnSpan: 260, turnMax: 0.9,    // 視点が指に付いて回る距離と、その角度(rad)
  turnMin: 48,                    // これだけ払うと、離したときに90°回る
}

export type QualityName = 'high' | 'medium' | 'low'
export type Quality = {
  layers: number; scale: number; maxPixels: number; mesh: 'high' | 'low'
  march: number; lightSteps: number; bubbles: boolean; lightMap: number
  /** 接した境目の影と濡れた膜 */
  touch: boolean
  /** 柔体の小刻み数。4でも圧縮率と揺れの時刻はほぼ変わらない */
  substeps: number
  /**
   * 1回の消去での上限。軽い設定では先にこれを減らす。
   * strings は糸、drips は空いた所へ落ちる雫の総数(糸の先に下がる雫も数える)、
   * loose はそのうち糸と別に落ちてよい数。
   */
  strings: number; drips: number; loose: number
  /** 残液の計算格子(1マスの分割数)と、1マスあたりの粒の数。軽い設定でも輪郭と光沢、残る時間は変えない */
  pool: number; grains: number
  /** 縁の断面を視線に沿って探す歩数 */
  seek: number
  /** 溶ける面を細かく割る */
  fineMelt: boolean
  /** 融け合う色の地図の細かさ(1マスの分割数)と、細い筋まで描くか */
  dye: number; veins: boolean
  /** ラメを探すマスの数の上限と、細かい粒まで描くか */
  flakes: number; fine: boolean
}
export const QUALITY: Record<QualityName, Quality> = {
  high: { layers: 3, scale: 1.5, maxPixels: 4.4e6, mesh: 'high', march: 5, lightSteps: 4, bubbles: true, lightMap: 512, touch: true, substeps: 6, strings: 3, drips: 4, loose: 4, pool: 14, seek: 7, grains: 12, fineMelt: true, dye: 14, veins: true, flakes: 28, fine: true },
  medium: { layers: 2, scale: 1.15, maxPixels: 2.0e6, mesh: 'high', march: 3, lightSteps: 3, bubbles: true, lightMap: 384, touch: true, substeps: 4, strings: 2, drips: 2, loose: 2, pool: 12, seek: 5, grains: 12, fineMelt: false, dye: 10, veins: true, flakes: 24, fine: true },
  low: { layers: 2, scale: 0.8, maxPixels: 0.75e6, mesh: 'low', march: 2, lightSteps: 2, bubbles: false, lightMap: 256, touch: false, substeps: 4, strings: 1, drips: 1, loose: 1, pool: 9, seek: 4, grains: 9, fineMelt: true, dye: 6, veins: false, flakes: 12, fine: false },
}

export const AUDIO = {
  maxStrong: 4,           // 同時に強く鳴る接点
  minApproach: 0.55,      // これより遅い接触は鳴らさない
  panMax: 0.45,
  rateJitter: 0.03,
  sampleLead: 0.004,      // 素材先頭の余白
  master: 1.25,
  // --- 音の配合。主役は原音から切り出した実音で、合成音は余韻をつなぐだけにとどめる ---
  core: 3.3,              // 着地の芯(実音)
  weight: 2.2,            // 重い着地の実音を遅く重ねた、低い重み
  ring: 2.2,              // 実音で鳴らす胴の共鳴
  body: 0.32,             // 合成の低い余韻。1が最初の版、比較試聴のB案が0.32
  swell: 1.6,             // 押し返しで一度だけ戻る低い胴(実音)
  squish: 0.3,            // 押し合う粒(実音の離れ際から作る)
  peel: 0.32,             // 面が離れる「ぴちっ」(実音)
  firmFrom: 0.34, firmTo: 0.72, // この強さの間で、押し返しの膨らみが無しから十分へ移る
  maxLead: 0.16,          // 出力遅延の先回りの上限(秒)
  stepLag: 0.008,         // 表示補間が物理より遅れる分
  leadMargin: 0.005,      // 音が絵を追い越さないための残し
  wakeWait: 0.2,          // 止めた音の時計を起こしてから、動き出すのを待つ上限(秒)。これより遅れた音は鳴らさず捨てる
  // --- 層が溶ける音と、着地に足す粘り。上の配合とは別に効き、どちらも0にすれば鳴らない ---
  melt: 0.57,             // 溶ける実録音。まとめ役の手前での大きさ
  meltLayer: 1.09,        // 同時に消える層が1つ増えるごとの倍率。3層で止め、+1.5 dBを超えない
  stick: 0.135,           // ゼリー同士が最初に離れ始めるときの粘り。ふつうの着地での大きさ
  stickLight: 0.068,      // 同じく、そっと置いたとき
}

/** 着地の主音の候補 [素材, 音量差をならす係数]。a〜e は以前からの実音、hit-* は低く丸い短い音 */
export type HitTake = readonly [name: string, trim: number]
/** スライムらしい鳴り分け。着地を先に決め、動きに合う細部を多くて一つだけ足す */
export const SLIME = {
  plan: 0.22,             // 着地の何秒前に、使う音を決めておくか。先回りの上限より長く取る
  adopt: 0.06,            // 予定の着地と、実際の接触を同じ出来事とみなす差(秒)
  both: 0.02,             // 予定と違う相手でも、同じ着地とみなす差(秒)
  foresight: 0.945,       // 着く前の見積もりは実際の接触より強めに出るので、その分を引く
  graze: 0.07,            // 着地のこれだけ前の弱いかすりは、その着地に任せる(秒)
  light: [['a', 1.0], ['b', 1.35], ['hit-1', 0.40], ['hit-2', 0.38], ['hit-3', 0.38]] as HitTake[],
  mid: [['c', 1.12], ['a', 1.1], ['d', 0.92], ['hit-4', 0.49], ['hit-2', 0.45]] as HitTake[],
  full: [['e', 0.66], ['d', 0.92], ['a', 1.42], ['hit-5', 0.45], ['hit-6', 0.45]] as HitTake[],
  heavy: [['e', 0.66], ['d', 0.92], ['hit-5', 0.43], ['hit-6', 0.49], ['hit-7', 0.43]] as HitTake[],
  // --- 細部の大きさ。素材はどれも同じ大きさにそろえてある ---
  stick: 0.13, stickLight: 0.045,   // 離れ始めの粘り
  bubble: 0.13,           // 空気が一粒抜ける
  crush: 0.16,            // 広く押し潰された粒の集まり
  rub: 0.05,              // くっついたままずれる擦れ
  snap: 0.075,            // 糸が切れる
  stretch: 0.05,          // 引き離され始めの粘り
  // --- 選ばれやすさ [何も足さない, 粘り, 離れ際, 気泡] ---
  soft: [0.5, 0.3, 0.2, 0], firm: [0.3, 0.3, 0.2, 0.2], wide: [0.24, 0.24, 0.16, 0.36],
  crushOdds: 0.6,         // 一度離れた塊が広く着いたとき、粒の集まりを選ぶ割合
  crushArea: 1.5, crushPower: 0.42, apart: 3,   // その条件: 足の広さ、強さ、離れてからの秒数
  bubbleLate: 0.05,       // 気泡の遅れのばらつき(秒)
  meltQuiet: 0.5,         // 層が溶ける音が前に出ている間は、細部を足さない(秒)
  tear: 0.06, rubGap: 0.4, snapGap: 0.25, settle: 0.25,     // 引き離されている間は細部を糸へ譲る。擦れと糸の間隔、着地のすぐ後は擦れを鳴らさない間(秒)
  bond: 0.45,             // これより浅くしかなじんでいない面が離れても、糸の音は鳴らさない
}

/**
 * 置いていない間に、ときどき鳴る小さな音。着地や消去の配合とは別の音量で、0なら音源も作らない。
 * 時刻は遊びが進んだ秒。値は遊びの中で決めたもので、参考動画の計測値ではない
 */
export const IDLE = {
  gain: 0.175,              // 足した音の大きさ。ふつうの着地の山より、おおむね16〜24 dB低くなる値
  first: [3, 7] as const,       // 着地などが落ち着いてから、最初の一粒まで
  gap: [5, 14] as const,        // そのあとの間隔
  widen: 0.4, widenBy: 60,      // 静かなまま widenBy 秒たつまでに、間隔をこの割合だけ延ばす
  twice: 0.16,                  // まれに、弱い一粒を続ける割合
  apart: [0.08, 0.2] as const,  // その二粒の間隔
  late: 0.05,                   // 描画の遅れで二粒目がこれより遅れたら、鳴らさずに捨てる
  second: 0.62,                 // 二粒目の大きさ
  vary: 2, bend: 0.05,        // 一粒ごとの大きさ(dB)と速さのばらつき
  fade: 0.045,                  // 落下が始まったら、足した音だけを引く長さ
  fresh: 0.7, fusing: 0.9,      // 置いたばかりの塊と、融け合いが進んでいる面を、少し選ばれやすくする分
  room: 0.35,                   // 部屋の響きへ送る量
  pop: [['pop-1', 0.92], ['pop-2', 0.95], ['pop-3', 0.64], ['pop-4', 1.13]] as HitTake[],     // 小さな気泡が抜ける
  lift: [['lift-1', 1.08], ['lift-2', 0.83], ['lift-3', 0.93], ['lift-4', 0.52]] as HitTake[],  // ぬれた面がわずかに剥がれる
  ooze: [['ooze-1', 1.15], ['ooze-2', 1.19], ['ooze-3', 1.12], ['ooze-4', 1.1]] as HitTake[],   // 水分が動く丸い音
}

/** 遊んでいる間の曲。solo はひとり用の Jelly Café、duel は対戦の Prism Rally。効果音の配合とは別に効く */
export const BGM = {
  volume: 0.25,           // 設定の「BGM」の初期値 0..1
  gain: { solo: 1, duel: 0.75 },        // 曲ごとの大きさ。設定が同じとき、対戦の曲を約1 dB控えめにそろえる
  fadeIn: { solo: 0.6, duel: 0.35 },    // 先頭から始めるとき(秒)
  resume: 0.15,           // 止めた位置から続けるとき(秒)
  hold: 0.08,             // 一時停止。音の時計が止まる0.14秒より短くする(秒)
  drop: 0.12,             // 局を替えるか離れるとき。次の曲はこのあとに始める(秒)
  end: 0.8,               // 最後の手が片づくか、勝敗が決まったとき(秒)
  loopFrom: 0.8,          // 繰り返しで戻る位置(秒)。scripts/cut-bgm.mjs が、この前後を終わりと同じ波形にしてある
  loopSec: 24,            // 繰り返しの長さ(秒)。80 BPMの8小節、100 BPMの10小節
}

/** 基準シーンの「もう一度」で、次のゼリーが姿を見せてから落ちるまで */
export const TOY_LEAD_SEC = 0.3
