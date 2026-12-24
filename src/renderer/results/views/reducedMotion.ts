/** True while the system asks for reduced motion. */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/**
 * A chart's option with its entrance turned off while the system asks for reduced motion, so the
 * chart draws in place. The CSS answers every other animation (`main.css`), and a canvas is out of
 * its reach.
 */
export function chartOptionForMotion<T>(option: T): T {
  if (!prefersReducedMotion() || option === null || typeof option !== 'object') return option;
  return { ...option, animation: false };
}
