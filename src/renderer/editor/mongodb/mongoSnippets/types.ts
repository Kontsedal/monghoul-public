/**
 * The shapes every snippet family in this folder is built from.
 *
 * `operator` is what Monaco filters on, so it is the bare operator name even where `label`
 * carries a qualifier — `'$lookup (pipeline)'` filters as `$lookup`.
 */
export interface MongoSnippet {
  label: string;
  operator: string;
  detail: string;
  insertText: string;
  sortText: string;
  documentation?: string;
  kind: 'stage' | 'operator' | 'expression' | 'accumulator';
}

/** A completion offered INSIDE a string literal, where the valid values are a closed set. */
export interface StringValueSuggestion {
  value: string;
  detail: string;
}

/** A `$$`-prefixed variable available in any aggregation expression. */
export interface SystemVariable {
  name: string;
  detail: string;
  documentation?: string;
}

export interface ShellConstructor {
  label: string;
  insertText: string;
  detail: string;
  documentation?: string;
  filterText: string;
}
