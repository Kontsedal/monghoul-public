/**
 * Lightweight, dependency-free fuzzy matching for the command palette.
 *
 * `fuzzyMatch` does case-insensitive subsequence matching with scoring tuned
 * for short identifiers (names, titles, breadcrumbs) and returns the matched
 * character indices so the view can highlight them.
 *
 * Code is matched separately with `findCodeSnippet` using a *contiguous*
 * substring match — fuzzy subsequence over long code blobs matches almost
 * everything and produces meaningless highlights.
 */

export type FuzzyResult = { score: number; positions: number[] };

const WORD_BOUNDARY = new Set([' ', '_', '-', '.', ':', '/', '\\', '(', '[', '{', ',']);

function isUpper(ch: string): boolean {
  return ch >= 'A' && ch <= 'Z';
}

/**
 * Returns a score + matched indices if every char of `query` appears in `text`
 * in order (a subsequence), otherwise null. Higher score = better match.
 */
export function fuzzyMatch(text: string, query: string): FuzzyResult | null {
  if (!query) return null;
  if (!text) return null;

  const t = text.toLowerCase();
  const q = query.toLowerCase();
  const positions: number[] = [];

  let score = 0;
  let textIdx = 0;
  let prevMatch = -2; // so the first char is never counted as "consecutive"
  let runLength = 0;

  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    let found = -1;
    for (let i = textIdx; i < t.length; i++) {
      if (t[i] === ch) {
        found = i;
        break;
      }
    }
    if (found === -1) return null;

    let charScore = 1;
    if (found === prevMatch + 1) {
      runLength += 1;
      charScore += runLength * 4; // reward contiguous runs
    } else {
      runLength = 0;
    }

    if (found === 0) {
      charScore += 10; // match at the very start
    } else if (WORD_BOUNDARY.has(t[found - 1] ?? '')) {
      charScore += 6; // start of a word
    } else if (isUpper(text[found] ?? '') && !isUpper(text[found - 1] ?? '')) {
      charScore += 4; // camelCase boundary
    }

    score += charScore;
    positions.push(found);
    prevMatch = found;
    textIdx = found + 1;
  }

  // Prefer matches in shorter text (the query covers more of it).
  score += Math.max(0, 8 - (t.length - q.length) * 0.05);
  // Strong bonus when the query is a contiguous substring, and the highlight is that substring:
  // "orders" in "Slow orders" lights the word, not the "o" of "Slow". An
  // occurrence at the start of a word comes before an earlier one inside a word.
  if (t.includes(q)) {
    score += 20;
    let at = t.indexOf(q);
    for (let i = at; i !== -1; i = t.indexOf(q, i + 1)) {
      if (i === 0 || WORD_BOUNDARY.has(t[i - 1] ?? '')) {
        at = i;
        break;
      }
    }
    return { score, positions: Array.from({ length: q.length }, (_, k) => at + k) };
  }

  return { score, positions };
}

export type CodeSnippet = { text: string; positions: number[] };

const SNIPPET_MAX = 90;
const SNIPPET_LEAD = 28;

/**
 * Finds the first contiguous occurrence of `query` in `code` and returns the
 * containing line (trimmed and windowed to ~SNIPPET_MAX chars), plus the
 * matched character indices within the returned snippet text.
 */
export function findCodeSnippet(
  code: string | undefined | null,
  query: string
): CodeSnippet | null {
  if (!query || !code) return null;
  const idx = code.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return null;

  const lineStart = code.lastIndexOf('\n', idx - 1) + 1;
  let lineEnd = code.indexOf('\n', idx);
  if (lineEnd === -1) lineEnd = code.length;

  let line = code.slice(lineStart, lineEnd);
  let matchStart = idx - lineStart;

  // Drop leading indentation.
  const leading = line.length - line.trimStart().length;
  line = line.trimStart();
  matchStart -= leading;

  // Window long lines around the match.
  if (line.length > SNIPPET_MAX) {
    if (matchStart > SNIPPET_LEAD) {
      const cut = matchStart - SNIPPET_LEAD;
      line = `…${line.slice(cut)}`;
      matchStart = matchStart - cut + 1; // +1 for the ellipsis char
    }
    if (line.length > SNIPPET_MAX) {
      line = `${line.slice(0, SNIPPET_MAX)}…`;
    }
  }

  const positions: number[] = [];
  for (let i = 0; i < query.length; i++) {
    const p = matchStart + i;
    if (p >= 0 && p < line.length) positions.push(p);
  }

  return { text: line.trimEnd(), positions };
}
