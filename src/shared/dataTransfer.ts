/**
 * The import/export option vocabulary, in one place for both runtimes.
 *
 * It lives in `shared/` and not in `renderer/types/` because the sidecar's `sidecar/dataTransfer/`
 * uses the same unions and cannot import a renderer module.
 *
 * `ExportDestination` is in `types.ts`. It is the export target (a file format or a
 * collection), a different axis from the file formats here.
 */

/** What an import reads. Mirrors the extensions `importService` accepts. */
export type ImportFormat = 'json' | 'csv' | 'excel';

/** What an export writes. Same three, kept separate so the two can diverge. */
export type ExportFormat = 'json' | 'csv' | 'excel';

/** How an import applies its documents to the target collection. */
export type WriteStrategy = 'insert' | 'upsert' | 'drop-insert';

/** Extended JSON fidelity: `canonical` keeps type wrappers, `relaxed` reads more naturally. */
export type EjsonMode = 'canonical' | 'relaxed';

/** One JSON array, or one document per line. */
export type JSONFormat = 'array' | 'ndjson';

/** What a spreadsheet reads as the start of a formula. */
const FORMULA_START = /^[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/;
const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/**
 * A CSV field's text with a `'` in front when a spreadsheet would run it as a formula. A plain
 * number such as `-5` stays as it is.
 */
export function escapeFormula(text: string): string {
  return FORMULA_START.test(text) && !PLAIN_NUMBER.test(text) ? `'${text}` : text;
}
