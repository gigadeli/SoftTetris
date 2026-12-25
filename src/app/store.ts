export type Saved = { volume: number; muted: boolean; quality: string; auto: number; bestCleared: number; bestChain: number; hinted: boolean }
const KEY = 'toron.v1'
const DEFAULT: Saved = { volume: 0.8, muted: false, quality: 'auto', auto: 0, bestCleared: 0, bestChain: 0, hinted: false }
export function load(): Saved {
  try { return { ...DEFAULT, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved>) } } catch { return { ...DEFAULT } }
}
export function save(s: Saved): void { try { localStorage.setItem(KEY, JSON.stringify(s)) } catch { /* 保存できなくても遊べる */ } }
