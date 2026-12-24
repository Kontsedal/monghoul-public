/**
 * Measure Monaco's fonts again when a web font arrives.
 *
 * Monaco measures a font once and keeps the answer. The first editor asks for JetBrains Mono, whose
 * file loads on first use, so the measurement reads the first installed fallback font. The line
 * number column then has the width of that font's digits, which differs between machines.
 */
export function remeasureWhenFontsLoad(
  fonts: Pick<EventTarget, 'addEventListener'> | undefined,
  remeasure: () => void
): void {
  fonts?.addEventListener('loadingdone', () => remeasure());
}
