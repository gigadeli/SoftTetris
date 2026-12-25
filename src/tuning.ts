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
  heldPivot: 46, heldRim: 13, heldGravity: 0.42,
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
  dentRim: 0.12,          // ふちの盛り上がり(深さに対する割合)
  dentFlare: 0.55,        // 合わせ目の横への張り出し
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
 * 解放は RULES.squeezeTicks。それより後は、物理を持たない残液だけが残る。
 */
export const MELT = {
  end: 36,                // 残液まで消える
  level: [[0, 1], [5, 0.95], [15, 0.55], [24, 0.12], [27, 0.05]] as const,   // 液面の高さ。元の厚みを1とする
  soften: [1, 13] as const,   // 角がほどけ、隣との溝が埋まる
  sag: [6, 23] as const,      // 縁とすき間で垂れる
  /** 液膜の残る面積の割合。壁ぎわから退き、糸の根元としずくのまわりが最後まで残る。初めの3%分は、ふちが薄くなるだけ */
  film: [[17.5, 1], [19.5, 0.97], [22, 0.86], [24, 0.61], [26, 0.25], [27.4, 0]] as const,
  bulge: 0.10,            // 横へ押し出される最大
  droop: 0.25,            // 垂れの最大
  mound: 0.07,            // 色ごとの盛り上がり。境目がこの深さだけ浅い谷になる
  wave: 0.06,             // 液面の起伏
  lag: 1.8,               // 場所による溶け始めの遅れ tick
  meniscus: 0.15,         // 糸の根元が液面を引き上げる高さ
  neck: [[3, 0.27], [9, 0.21], [15, 0.115], [20, 0.05], [24, 0.022]] as const,   // 糸の太さ(半径)
  snap: [24.2, 26.2] as const,   // 糸が切れる時刻。複数あれば順にずらす
  recoil: 4.5,            // 切れた糸が引き戻されるまで tick
  bead: 0.28,             // しずくの半径
  beadHeight: 0.42,       // しずくの高さ(半径に対する割合)
  dense: 3.0,             // 薄くなっても色が残るよう、色を濃く集める上限
  dropDense: 3.4,         // 糸としずくの色の濃さ
}

/** 吸収(線形空間・1マスあたり)と散乱色。名前は果物の色。 */
export const JELLIES = [
  { name: '水色', absorb: [2.7, 0.34, 0.42], scatter: [0.012, 0.55, 0.52] },
  { name: '赤', absorb: [0.16, 3.1, 1.75], scatter: [0.84, 0.035, 0.15] },
  { name: '橙', absorb: [0.08, 1.15, 3.6], scatter: [0.98, 0.27, 0.02] },
  { name: '黄', absorb: [0.05, 0.17, 2.9], scatter: [1.0, 0.78, 0.05] },
  { name: '紫', absorb: [0.80, 1.85, 0.32], scatter: [0.42, 0.15, 0.68] },
  { name: '緑', absorb: [1.45, 0.22, 1.7], scatter: [0.22, 0.68, 0.20] },
] as const

export const CAMERA = {
  fov: 21, elevation: 36, azimuth: 30, topElevation: 86,
  // 基準シーンだけの向き。箱の手前の角が、水色の自由な先端に重ならない
  toyAzimuth: 16,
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
   * loose はそのうち糸と別に落ちてよい数、beads は支えの上に残るしずく。
   */
  strings: number; drips: number; loose: number; beads: number
  /** 溶ける面を細かく割る */
  fineMelt: boolean
}
export const QUALITY: Record<QualityName, Quality> = {
  high: { layers: 3, scale: 1.5, maxPixels: 4.4e6, mesh: 'high', march: 5, lightSteps: 4, bubbles: true, lightMap: 512, touch: true, substeps: 6, strings: 3, drips: 2, loose: 2, beads: 10, fineMelt: true },
  medium: { layers: 2, scale: 1.15, maxPixels: 2.0e6, mesh: 'high', march: 3, lightSteps: 3, bubbles: true, lightMap: 384, touch: true, substeps: 4, strings: 2, drips: 1, loose: 1, beads: 7, fineMelt: false },
  low: { layers: 2, scale: 0.8, maxPixels: 0.75e6, mesh: 'low', march: 2, lightSteps: 2, bubbles: false, lightMap: 256, touch: false, substeps: 4, strings: 1, drips: 1, loose: 0, beads: 4, fineMelt: false },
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
  // --- 層が溶ける音と、着地に足す粘り。上の配合とは別に効き、どちらも0にすれば鳴らない ---
  melt: 0.57,             // 溶ける実録音。まとめ役の手前での大きさ
  meltLayer: 1.09,        // 同時に消える層が1つ増えるごとの倍率。3層で止め、+1.5 dBを超えない
  stick: 0.135,           // ゼリー同士が最初に離れ始めるときの粘り。ふつうの着地での大きさ
  stickLight: 0.068,      // 同じく、そっと置いたとき
}

/** 基準シーンの「もう一度」で、次のゼリーが姿を見せてから落ちるまで */
export const TOY_LEAD_SEC = 0.3
