/**
 * The date display for React: the hook that follows the format, and a drawn date with its
 * relative suffix. The format and the text are in `dateDisplayText.ts`.
 */
import type { CSSProperties, ReactNode } from 'react';
import { useSyncExternalStore } from 'react';
import {
  type DateDisplayFormat,
  dateDisplayParts,
  getCurrentDateDisplayFormat,
  RELATIVE_SUFFIX_GAP_EM,
  RELATIVE_SUFFIX_SCALE,
  subscribeDateDisplayFormat
} from './dateDisplayText';

export * from './dateDisplayText';

export function useDateDisplayFormat(): DateDisplayFormat {
  return useSyncExternalStore(
    subscribeDateDisplayFormat,
    getCurrentDateDisplayFormat,
    getCurrentDateDisplayFormat
  );
}

const RELATIVE_SUFFIX_STYLE: CSSProperties = {
  marginLeft: `${RELATIVE_SUFFIX_GAP_EM}em`,
  fontSize: `${RELATIVE_SUFFIX_SCALE}em`,
  color: 'var(--color-foreground-tertiary)'
};

/**
 * Render a formatted date with the relative-time suffix in a smaller, muted span.
 * For the `relative` format, only the relative text is shown (no suffix). `renderMain` draws the
 * main text, such as with the find bar's marks; the suffix is never marked.
 */
export function formatDateNode(
  input: Date | string | number,
  renderMain: (main: string) => ReactNode = (main) => main
): ReactNode {
  const { main, suffix } = dateDisplayParts(input);
  if (!suffix) return renderMain(main);
  return (
    <>
      {renderMain(main)}
      <span style={RELATIVE_SUFFIX_STYLE}>{suffix}</span>
    </>
  );
}
