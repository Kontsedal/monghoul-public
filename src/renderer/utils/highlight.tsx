import type React from 'react';

/**
 * `--color-highlight`, not `--color-warning`: a search match is not a warning. The token defaults
 * to the theme's own `warning` value — see `shared/theme/types.ts`'s `highlight`.
 */

const HIGHLIGHT_STYLE: React.CSSProperties = {
  backgroundColor: 'color-mix(in srgb, var(--color-highlight) 30%, transparent)',
  borderRadius: '2px',
  padding: '0 1px'
};

/** Highlight the first case-insensitive substring occurrence of `search` in `text`. */
export function highlightText(text: string, search: string): React.ReactNode {
  if (!search) return text;
  const idx = text.toLowerCase().indexOf(search.toLowerCase());
  if (idx === -1) return text;

  return (
    <>
      {text.slice(0, idx)}
      <span style={HIGHLIGHT_STYLE}>{text.slice(idx, idx + search.length)}</span>
      {text.slice(idx + search.length)}
    </>
  );
}

/**
 * Highlight a set of (possibly non-contiguous) character indices in `text` —
 * used for fuzzy matches where matched characters aren't a single substring.
 * `positions` may be unsorted/duplicated; it's normalized here.
 */
export function highlightPositions(text: string, positions: number[]): React.ReactNode {
  if (!positions.length) return text;
  const marked = new Set(positions);

  const parts: React.ReactNode[] = [];
  let buffer = '';
  let bufferHighlighted = false;
  let key = 0;

  const flush = () => {
    if (!buffer) return;
    parts.push(
      bufferHighlighted ? (
        <span key={key++} style={HIGHLIGHT_STYLE}>
          {buffer}
        </span>
      ) : (
        buffer
      )
    );
    buffer = '';
  };

  for (let i = 0; i < text.length; i++) {
    const highlighted = marked.has(i);
    if (highlighted !== bufferHighlighted) {
      flush();
      bufferHighlighted = highlighted;
    }
    buffer += text[i];
  }
  flush();

  return <>{parts}</>;
}
