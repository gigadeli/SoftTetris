import { WIDES, type Wide } from '../game/types'
import { BGM, QUALITY, type QualityName } from '../tuning'

const MARKS = ['bestScore', 'bestCleared', 'bestChain'] as const
type Mark = (typeof MARKS)[number]
type BestKey = Mark | `${Mark}${Exclude<Wide, 4>}`
/** 記録は箱の広さごとに持つ。4×4 は以前からの名前のまま、ほかは末尾に一辺のマス数を付ける */
export const bestKey = (m: Mark, wide: Wide): BestKey => (wide === 4 ? m : `${m}${wide}`)

export type Saved = {
  volume: number
  /** 曲だけの音量 0..1。0なら鳴らさない */
  bgmVolume: number
  muted: boolean; quality: 'auto' | QualityName; auto: number
  /** 選んである箱の広さ */
  wide: Wide
  /** 箱の壁の濃さ 0..100。0なら壁を描かない */
  wallOpacity: number
  /** hinted は以前の案内、guided は二度押しも含めた今の案内を見たか */
  hinted: boolean; guided: boolean
} & Record<BestKey, number>
export const KEY = 'toron.v1'
const BESTS = WIDES.flatMap(w => MARKS.map(m => bestKey(m, w)))
const DEFAULT: Saved = { volume: 0.8, bgmVolume: BGM.volume, muted: false, quality: 'auto', auto: 0, wide: 4, wallOpacity: 100, hinted: false, guided: false, ...(Object.fromEntries(BESTS.map(k => [k, 0])) as Record<BestKey, number>) }
/** 自動で落とすまでの秒数。設定の選択肢と同じ */
const AUTOS = [0, 7, 12]

/** 保存した中身を読む。足りない項目と壊れた値だけを初期値に戻し、ほかの設定と記録は保つ */
export function parse(text: string | null): Saved {
  let raw: unknown = null
  try { raw = JSON.parse(text ?? '{}') } catch { /* 壊れた保存は、初めてと同じに扱う */ }
  const s: Saved = { ...DEFAULT, ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<Saved>) : {}) }
  const number = (k: 'volume' | 'bgmVolume' | 'wallOpacity' | BestKey, hi: number, tidy: (v: number) => number = v => v): void => { s[k] = Number.isFinite(s[k]) ? Math.min(hi, Math.max(0, tidy(s[k]))) : DEFAULT[k] }
  number('volume', 1); number('bgmVolume', 1); number('wallOpacity', 100, Math.round)
  for (const k of BESTS) number(k, Number.MAX_SAFE_INTEGER, Math.floor)
  for (const k of ['muted', 'hinted', 'guided'] as const) if (typeof s[k] !== 'boolean') s[k] = DEFAULT[k]
  if (s.quality !== 'auto' && !Object.keys(QUALITY).includes(s.quality)) s.quality = DEFAULT.quality
  if (!AUTOS.includes(s.auto)) s.auto = DEFAULT.auto
  if (!WIDES.includes(s.wide)) s.wide = DEFAULT.wide
  return s
}

/** いま保存されている中身。まだ無いか、読めない端末なら null */
function stored(): Saved | null { try { const t = localStorage.getItem(KEY); return t === null ? null : parse(t) } catch { return null } }
export function load(): Saved { return stored() ?? { ...DEFAULT } }

/** a の記録に、b より高いものがあるか */
export const ahead = (a: Saved, b: Saved): boolean => BESTS.some(k => a[k] > b[k])
/** その広さの記録だけを替える形にする */
export const marks = (wide: Wide, m: Partial<Record<Mark, number>>): Partial<Saved> => Object.fromEntries(Object.entries(m).map(([k, v]) => [bestKey(k as Mark, wide), v]))

/** 記録だけを、別のタブが残したものも含めて高いほうにそろえる */
export function raise(s: Saved, by: Partial<Saved> | null = stored()): void { for (const k of BESTS) s[k] = Math.max(s[k], by?.[k] ?? 0) }

/**
 * 変えた項目だけを、いま保存されている中身に重ねて書く。別のタブが替えた設定と、より高い記録は消さない。
 * 保存できない端末でも、s には残る
 */
export function save(s: Saved, patch: Partial<Saved>): void {
  const now = stored(), best = { ...s }
  raise(best, now); raise(best, patch)
  Object.assign(s, patch); raise(s, best)
  const out: Saved = { ...(now ?? s), ...patch }
  raise(out, s)
  try { localStorage.setItem(KEY, JSON.stringify(out)) } catch { /* 保存できなくても遊べる */ }
}

/** 引っ越す前の住所。ここから来たときだけ、記録を受け取る */
const OLD = 'https://toron-91g.pages.dev'
/**
 * 引っ越す前の住所から運ばれてきた記録を合わせる。記録は高いほうを残し、設定はここにまだ何もないときだけ使う。
 * hash は住所の # から後ろ、from は直前に開いていたページ。sure は、遊ぶ人が引き継ぐと選んだとき。
 * none 以外なら運ばれてきた形なので、呼んだ側が住所から消す
 */
export function adopt(hash: string, from: string, sure = false): Carried {
  if (!hash.startsWith('#carry=')) return 'none'
  try {
    // よそのページが細工したリンクで、記録を書き換えられないようにする
    if (from && !sure && new URL(from).origin !== OLD) return 'other'
    const text = decodeURIComponent(hash.slice(7)), raw: unknown = JSON.parse(text)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'failed'
    const old = parse(text), now = stored()
    // どこから来たかを知らせないブラウザでは、勝手に書かず、本人に選んでもらう
    if (!from && !sure) return ahead(old, now ?? DEFAULT) ? 'ask' : 'other'
    if (now) raise(now, old)
    localStorage.setItem(KEY, JSON.stringify(now ?? old))
    return 'done'
  } catch { return 'failed' }
}
/** none 運ばれてきていない、done 引き継いだ、ask 本人に確かめる、other 受け取らない、failed 読めないか保存できない */
export type Carried = 'none' | 'done' | 'ask' | 'other' | 'failed'
