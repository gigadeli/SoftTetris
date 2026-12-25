const svg = (d: string): string => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`
export const ICONS = {
  spin: svg('<path d="M4 12.500c0-2 3.600-3.500 8-3.500s8 1.500 8 3.500-3.600 3.500-8 3.500"/><path d="M14.500 13 12 16l2.500 3"/><path d="M12 3v3"/>'),
  tilt: svg('<path d="M7 5c5 .5 9 4.500 9.500 11"/><path d="M13 13.500 16.500 17l3.500-3.500"/><rect x="4" y="11" width="7" height="8" rx="2"/>'),
  roll: svg('<path d="M19 12a7 7 0 1 1-2.300-5.200"/><path d="M17.500 3v4.200h-4.200"/>'),
  left: svg('<path d="M14.500 5 8 12l6.500 7"/>'),
  right: svg('<path d="M9.500 5 16 12l-6.500 7"/>'),
  top: svg('<rect x="5" y="5" width="14" height="14" rx="3.500"/><path d="M12 5v14M5 12h14"/>'),
  sound: svg('<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z"/><path d="M15.500 9.500a4 4 0 0 1 0 5M18 7a7.500 7.500 0 0 1 0 10"/>'),
  muted: svg('<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z"/><path d="m16 10 4 4M20 10l-4 4"/>'),
  pause: svg('<path d="M9 6v12M15 6v12"/>'),
}
