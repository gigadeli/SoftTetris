import { QUALITY, type QualityName } from '../tuning'

export type Saved = {
  volume: number; muted: boolean; quality: 'auto' | QualityName; auto: number
  bestScore: number; bestCleared: number; bestChain: number
  /** 箱の壁の濃さ 0..100。0なら壁を描かない */
  wallOpacity: number
  /** hinted は以前の案内、guided は二度押しも含めた今の案内を見たか */
  hinted: boolean; guided: boolean
}
export const KEY = 'toron.v1'
const DEFAULT: Saved = { volume: 0.8, muted: false, quality: 'auto', auto: 0, bestScore: 0, bestCleared: 0, bestChain: 0, wallOpacity: 100, hinted: false, guided: false }
const BESTS = ['bestScore', 'bestCleared', 'bestChain'] as const
/** 自動で落とすまでの秒数。設定の選択肢と同じ */
const AUTOS = [0, 7, 12]

/** 保存した中身を読む。足りない項目と壊れた値だけを初期値に戻し、ほかの設定と記録は保つ */
export function parse(text: string | null): Saved {
  let raw: unknown = null
  try { raw = JSON.parse(text ?? '{}') } catch { /* 壊れた保存は、初めてと同じに扱う */ }
  const s: Saved = { ...DEFAULT, ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<Saved>) : {}) }
  const number = (k: 'volume' | 'wallOpacity' | (typeof BESTS)[number], hi: number, tidy: (v: number) => number = v => v): void => { s[k] = Number.isFinite(s[k]) ? Math.min(hi, Math.max(0, tidy(s[k]))) : DEFAULT[k] }
  number('volume', 1); number('wallOpacity', 100, Math.round)
  for (const k of BESTS) number(k, Number.MAX_SAFE_INTEGER, Math.floor)
  for (const k of ['muted', 'hinted', 'guided'] as const) if (typeof s[k] !== 'boolean') s[k] = DEFAULT[k]
  if (s.quality !== 'auto' && !Object.keys(QUALITY).includes(s.quality)) s.quality = DEFAULT.quality
  if (!AUTOS.includes(s.auto)) s.auto = DEFAULT.auto
  return s
}

/** いま保存されている中身。まだ無いか、読めない端末なら null */
function stored(): Saved | null { try { const t = localStorage.getItem(KEY); return t === null ? null : parse(t) } catch { return null } }
export function load(): Saved { return stored() ?? { ...DEFAULT } }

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
