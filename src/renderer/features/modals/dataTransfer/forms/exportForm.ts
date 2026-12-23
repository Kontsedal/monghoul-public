/**
 * The option set an export collects, the set the shared `mongodbExportOptions` view renders
 * (vocabulary from `@shared/dataTransfer`). One consumer today (`ExportCollectionModal`), but it
 * lives beside `importForm()` because the shape belongs to the shared view. No `format` or
 * `reset()`: nothing reads them, and the modal tracks the destination itself. No `ctx`: plain
 * signals with nothing to dispose.
 */
import { type Signal, signal } from '@kontsedal/olas-core';
import type { EjsonMode, JSONFormat } from '@shared/dataTransfer';

export interface ExportFormSignals {
  ejsonMode: Signal<EjsonMode>;
  jsonFormat: Signal<JSONFormat>;
  prettyPrint: Signal<boolean>;
  compress: Signal<boolean>;
  csvDelimiter: Signal<string>;
  csvFlattenArrays: Signal<boolean>;
  /**
   * Lead the CSV with a UTF-8 byte-order mark. ON by default: without it Excel decodes the file in
   * the system codepage and every non-ASCII value opens as mojibake. See `exportWriters.ts`'s
   * `CSV_BOM` for the cost of the other direction.
   */
  csvBom: Signal<boolean>;
  /** Put a `'` before text a spreadsheet would run. OFF by default: it changes the text. */
  csvEscapeFormulas: Signal<boolean>;
  /** Raw text, not a number: the input is free-form and "" means "all". */
  limit: Signal<string>;
  /** Raw JSON text, parsed server-side. */
  filter: Signal<string>;
}

/** These defaults are user-visible — changing one changes what the export dialog offers. */
export function exportForm(): ExportFormSignals {
  return {
    ejsonMode: signal<EjsonMode>('relaxed'),
    jsonFormat: signal<JSONFormat>('array'),
    prettyPrint: signal(true),
    compress: signal(false),
    csvDelimiter: signal(','),
    csvFlattenArrays: signal(false),
    csvBom: signal(true),
    csvEscapeFormulas: signal(false),
    limit: signal(''),
    filter: signal('')
  };
}
