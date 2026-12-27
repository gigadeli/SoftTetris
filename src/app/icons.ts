const svg = (d: string): string => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`
export const ICONS = {
  spin: svg('<rect x="8" y="4" width="8" height="8" rx="2" fill="currentColor" stroke="none"/><path d="M2.500 12c1.500 7.500 15.500 8.200 18.500 1.500"/><path d="M22 17.800 21.200 13.200l-4.400 1.300"/>'),
  tilt: svg('<rect x="12" y="8" width="8" height="8" rx="2" fill="currentColor" stroke="none"/><path d="M12 2.500C4.500 4 3.800 18 10.500 21"/><path d="M6.200 22 10.800 21.200 9.500 16.800"/>'),
  roll: svg('<rect x="8" y="8" width="8" height="8" rx="2" fill="currentColor" stroke="none"/><path d="M21.500 12a9.500 9.500 0 1 1-3-6.900"/><path d="M19 .8v4.600h-4.600"/>'),
  left: svg('<path d="M14.500 5 8 12l6.500 7"/>'),
  right: svg('<path d="M9.500 5 16 12l-6.500 7"/>'),
  top: svg('<rect x="5" y="5" width="14" height="14" rx="3.500"/><path d="M12 5v14M5 12h14"/>'),
  sound: svg('<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z"/><path d="M15.500 9.500a4 4 0 0 1 0 5M18 7a7.500 7.500 0 0 1 0 10"/>'),
  muted: svg('<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z"/><path d="m16 10 4 4M20 10l-4 4"/>'),
  pause: svg('<path d="M9 6v12M15 6v12"/>'),
}
