/**
 * A conservative regex check for code that may mutate data (write, delete, drop, rename,
 * `$out`/`$merge`), so "Export all matching" confirms before re-running a script that would
 * double-write. False positives cost one prompt, false negatives risk data, so matches inside
 * strings or comments are accepted.
 */
const MUTATING_PATTERNS: RegExp[] = [
  // Document writes
  /\.update(One|Many)?\s*\(/,
  /\.delete(One|Many)?\s*\(/,
  /\.replace(One)?\s*\(/,
  /\.insert(One|Many)?\s*\(/,
  /\.bulkWrite\s*\(/,
  /\.findOneAnd(Update|Delete|Replace)\s*\(/,
  // Schema/index changes
  /\.drop(Index|Indexes|Database)?\s*\(/,
  /\.createIndex(es)?\s*\(/,
  /\.rename(Collection)?\s*\(/,
  // Aggregation write stages
  /\$out\b/,
  /\$merge\b/
];

export function looksLikeMutation(code: string): boolean {
  if (!code) return false;
  return MUTATING_PATTERNS.some((p) => p.test(code));
}
