import { cloneElement, Fragment, isValidElement, type ReactNode } from 'react';

/**
 * Wrap search matches inside an already-rendered node tree. Highlighting a re-derived string would
 * draw a matched cell differently (an object as `Object{3}`, a date without its format and suffix),
 * change its width, and break the column auto-fit. Walking the rendered tree keeps the cell as it
 * is, and a match inside an inline preview still highlights.
 *
 * Strings and numbers are split, arrays mapped, and DOM elements and fragments cloned with
 * highlighted children. A component element is returned untouched, because its output is not in
 * this tree. Fragments matter: `formatDateNode` returns one.
 *
 * It does not promise a visible mark in every matched cell: the search matches `getRawValue`, a
 * third derivation, so a term can match a raw ISO date the cell shows formatted. The cell still
 * carries `.tv-cell--match`.
 */
export function highlightNodeText(
  node: ReactNode,
  search: string,
  markClassName: string
): ReactNode {
  if (!search) return node;
  return walk(node, search.toLowerCase(), search.length, markClassName, 'h');
}

function walk(
  node: ReactNode,
  lowerSearch: string,
  searchLength: number,
  markClassName: string,
  keyPath: string
): ReactNode {
  if (typeof node === 'string') {
    return splitRuns(node, lowerSearch, searchLength, markClassName, keyPath);
  }

  // React renders a number as its own text, so it is a leaf that can hold a match — `42` matching
  // a search for "4" is not a special case worth losing.
  if (typeof node === 'number') {
    return splitRuns(String(node), lowerSearch, searchLength, markClassName, keyPath);
  }

  if (Array.isArray(node)) {
    // Each mapped child is wrapped in a KEYED fragment rather than returned bare. `walk` can
    // answer with an array of its own — `splitRuns` does, for any leaf holding a match — and an
    // array nested inside a mapped array is a child React has no key for, however well-keyed the
    // elements inside it are. That is a reconciliation hazard rather than a cosmetic warning: the
    // runs are rebuilt on every keystroke of the find bar.
    return node.map((child, i) => (
      <Fragment key={`${keyPath}.${i}`}>
        {walk(child, lowerSearch, searchLength, markClassName, `${keyPath}.${i}`)}
      </Fragment>
    ));
  }

  if (isValidElement(node)) {
    // Components are left alone — see the header. A DOM tag and a Fragment are both safe to
    // rebuild: their children ARE what renders.
    if (typeof node.type !== 'string' && node.type !== Fragment) return node;
    const props = node.props as { children?: ReactNode };
    if (props.children === undefined) return node;
    return cloneElement(
      node,
      undefined,
      walk(props.children, lowerSearch, searchLength, markClassName, `${keyPath}c`)
    );
  }

  // null / undefined / boolean — React renders nothing for these.
  return node;
}

/** Split one text leaf into alternating plain and marked runs. */
function splitRuns(
  text: string,
  lowerSearch: string,
  searchLength: number,
  markClassName: string,
  keyPath: string
): ReactNode {
  const lower = text.toLowerCase();
  let idx = lower.indexOf(lowerSearch);
  if (idx === -1) return text;

  const parts: ReactNode[] = [];
  let cursor = 0;
  while (idx !== -1) {
    if (idx > cursor) parts.push(text.slice(cursor, idx));
    parts.push(
      <span key={`${keyPath}m${idx}`} className={markClassName}>
        {text.slice(idx, idx + searchLength)}
      </span>
    );
    cursor = idx + searchLength;
    idx = lower.indexOf(lowerSearch, cursor);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}
