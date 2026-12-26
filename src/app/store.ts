export type Saved = {
  volume: number; muted: boolean; quality: string; auto: number
  bestScore: number; bestCleared: number; bestChain: number
  /** 箱の壁の濃さ 0..100。0なら壁を描かない */
  wallOpacity: number
  /** hinted は以前の案内、guided は二度押しも含めた今の案内を見たか */
  hinted: boolean; guided: boolean
}
const KEY = 'toron.v1'
const DEFAULT: Saved = { volume: 0.8, muted: false, quality: 'auto', auto: 0, bestScore: 0, bestCleared: 0, bestChain: 0, wallOpacity: 100, hinted: false, guided: false }

/** 保存した中身を読む。足りない項目と壊れた値は初期値に戻し、ほかの設定と記録は保つ */
export function parse(text: string | null): Saved {
  let raw: unknown = null
  try { raw = JSON.parse(text ?? '{}') } catch { /* 壊れた保存は、初めてと同じに扱う */ }
  const s: Saved = { ...DEFAULT, ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<Saved>) : {}) }
  s.wallOpacity = Number.isFinite(s.wallOpacity) ? Math.min(100, Math.max(0, Math.round(s.wallOpacity))) : DEFAULT.wallOpacity
  s.bestScore = Number.isFinite(s.bestScore) ? Math.max(0, Math.floor(s.bestScore)) : 0
  return s
}
export function load(): Saved { try { return parse(localStorage.getItem(KEY)) } catch { return { ...DEFAULT } } }
export function save(s: Saved): void { try { localStorage.setItem(KEY, JSON.stringify(s)) } catch { /* 保存できなくても遊べる */ } }
