import { createWriteStream, type WriteStream } from 'node:fs';
import { escapeFormula } from '@shared/dataTransfer';
import type { SerializedMongoValue } from '@shared/types';
import { CSV_BOM } from './exportWriters';

/**
 * `exceljs` and `csv-stringify` are loaded on demand, not imported at the top.
 *
 * Evaluating the module graph is most of the sidecar's boot time, and this service is constructed
 * at boot by `createProviderRuntime` even though nothing calls it until a user exports a result.
 * `exceljs` alone drags a zip implementation and a stream stack behind it. Both call sites below
 * are already `async`, so awaiting the import costs nothing measurable, and the module cache
 * makes every export after the first free.
 */
const loadExcelJS = async () => (await import('exceljs')).default;
const loadCsvStringify = async () => (await import('csv-stringify')).stringify;

export interface QueryExportOptions {
  prettyPrint?: boolean;
  csvDelimiter?: string;
  csvFlattenArrays?: boolean;
  /** See `exportWriters.ts`'s `CSV_BOM`. Defaults to `true`, as it does there. */
  csvBom?: boolean;
  /** Put a `'` before a text a spreadsheet would run as a formula (`escapeFormula`). Off by default. */
  csvEscapeFormulas?: boolean;
}

export interface QueryExportResult {
  success: boolean;
  documentCount: number;
  filePath: string;
}

/**
 * Export query results (in-memory serialized data) to files. Distinct from `ExportService`,
 * which exports directly from MongoDB.
 */
export class QueryResultExportService {
  async exportToJSON(
    data: SerializedMongoValue,
    filePath: string,
    options?: QueryExportOptions
  ): Promise<QueryExportResult> {
    const documents = this.normalizeToArray(data);
    const cleanedDocuments = documents.map((doc) => this.deserializeForExport(doc));

    const indent = options?.prettyPrint ? 2 : 0;
    const jsonContent = JSON.stringify(cleanedDocuments, null, indent);

    await this.writeFile(filePath, jsonContent);

    return {
      success: true,
      documentCount: documents.length,
      filePath
    };
  }

  async exportToCSV(
    data: SerializedMongoValue,
    filePath: string,
    options?: QueryExportOptions
  ): Promise<QueryExportResult> {
    const documents = this.normalizeToArray(data);
    const cleanedDocuments = documents.map((doc) => this.deserializeForExport(doc));

    const delimiter = options?.csvDelimiter || ',';
    const flattenArrays = options?.csvFlattenArrays ?? true;

    const flattenedDocs = cleanedDocuments.map((doc) => this.flattenObject(doc, '', flattenArrays));

    const headersSet = new Set<string>();
    for (const doc of flattenedDocs) {
      for (const key of Object.keys(doc)) headersSet.add(key);
    }
    const headers = Array.from(headersSet).sort();

    const stringify = await loadCsvStringify();

    return new Promise((resolve, reject) => {
      const writeStream = createWriteStream(filePath);
      const stringifier = stringify({
        header: true,
        columns: headers,
        delimiter,
        cast: {
          date: (value) => value.toISOString(),
          object: (value) => JSON.stringify(value),
          ...(options?.csvEscapeFormulas ? { string: escapeFormula } : {})
        }
      });

      // The export resolves on `close`, not on `finish`. See `fileClosed` below. A failed row
      // rejects there too, so the caller can remove the closed file.
      let failure: Error | undefined;
      writeStream.on('close', () => {
        if (failure) return reject(failure);
        resolve({
          success: true,
          documentCount: documents.length,
          filePath
        });
      });
      writeStream.on('error', (error) => {
        reject(error);
        stringifier.destroy();
      });
      // The writer reports a failed row as an `error` event, not as a throw from `write`. The
      // export then ends with that error and closes the file.
      stringifier.on('error', (error) => {
        failure = error;
        writeStream.destroy();
      });

      // Before the pipe, so the mark is the first thing in the file. Same default and the same
      // reasoning as the streaming writer: a loaded-results CSV goes to the same spreadsheet.
      if (options?.csvBom ?? true) writeStream.write(CSV_BOM);
      stringifier.pipe(writeStream);

      for (const doc of flattenedDocs) {
        const row: Record<string, unknown> = Object.create(null);
        for (const header of headers) {
          row[header] = doc[header] ?? '';
        }
        stringifier.write(row);
      }
      stringifier.end();
    });
  }

  async exportToExcel(
    data: SerializedMongoValue,
    filePath: string,
    options?: QueryExportOptions
  ): Promise<QueryExportResult> {
    const documents = this.normalizeToArray(data);
    const cleanedDocuments = documents.map((doc) => this.deserializeForExport(doc));

    const flattenArrays = options?.csvFlattenArrays ?? true;

    const flattenedDocs = cleanedDocuments.map((doc) => this.flattenObject(doc, '', flattenArrays));

    const headersSet = new Set<string>();
    for (const doc of flattenedDocs) {
      for (const key of Object.keys(doc)) headersSet.add(key);
    }
    const headers = Array.from(headersSet).sort();

    const ExcelJS = await loadExcelJS();
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'monghoul';
    workbook.created = new Date();

    const worksheet = workbook.addWorksheet('Query Results');

    worksheet.addRow(headers);
    const headerRow = worksheet.getRow(1);
    headerRow.font = { bold: true };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF374151' }
    };
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };

    for (const doc of flattenedDocs) {
      const row = headers.map((header) => {
        const value = doc[header];
        if (typeof value === 'object' && value !== null) {
          return JSON.stringify(value);
        }
        return value ?? '';
      });
      worksheet.addRow(row);
    }

    // Auto-fit columns, to a maximum width.
    worksheet.columns.forEach((column) => {
      let maxLength = 10;
      column.eachCell?.({ includeEmpty: true }, (cell) => {
        const cellValue = cell.value?.toString() || '';
        maxLength = Math.max(maxLength, Math.min(cellValue.length + 2, 50));
      });
      column.width = maxLength;
    });

    // `xlsx.writeFile` resolves on the file stream's `finish`. This path waits for `close`, the
    // same as the JSON and CSV paths.
    const writeStream = createWriteStream(filePath);
    const closed = fileClosed(writeStream);
    workbook.xlsx.write(writeStream).then(
      () => writeStream.end(),
      (error: unknown) => writeStream.destroy(error as Error)
    );
    await closed;

    return {
      success: true,
      documentCount: documents.length,
      filePath
    };
  }

  /**
   * Normalize a tab result (Extended JSON: usually an array of documents, sometimes one document or
   * a scalar) to the rows the writers iterate. An object is one document whatever its keys: no
   * part of the sidecar sends the `__type` envelope `SerializedMongoValue` allows, and a document
   * may have a field named `__type`.
   */
  private normalizeToArray(data: SerializedMongoValue): unknown[] {
    if (data === null || data === undefined) {
      return [];
    }

    if (Array.isArray(data)) {
      return data;
    }

    return [data];
  }

  /** Deserialize Extended JSON BSON types into clean, human-readable JavaScript values. */
  private deserializeForExport(value: unknown): unknown {
    if (value === null || value === undefined) {
      return value;
    }

    if (Array.isArray(value)) {
      return value.map((item) => this.deserializeForExport(item));
    }

    // A real `Date` has no enumerable keys of its own, so the generic object branch below would
    // rebuild it as `{}` at every depth, which also leaves the flattener's `instanceof Date`
    // branch unreachable. Hand it on intact and let the flattener render it.
    // (A tab result normally arrives as Extended JSON, so dates usually turn up as `{$date}` and
    // never reach this line; the tRPC transformer round-trips real `Date`s, so they can.)
    if (value instanceof Date) {
      return value;
    }

    if (typeof value === 'object' && value !== null) {
      const typedValue = value as Record<string, unknown>;

      const extJSONValue = this.extractExtendedJSONValue(typedValue);
      if (extJSONValue !== undefined) {
        return extJSONValue;
      }

      const result: Record<string, unknown> = Object.create(null);
      for (const [key, val] of Object.entries(typedValue)) {
        result[key] = this.deserializeForExport(val);
      }
      return result;
    }

    return value;
  }

  /** The clean value behind an Extended JSON wrapper, or `undefined` if this is not one. */
  private extractExtendedJSONValue(obj: Record<string, unknown>): unknown | undefined {
    const keys = Object.keys(obj);

    if (keys.length === 1 && '$oid' in obj) {
      return obj['$oid'];
    }

    // `$date` can be a string or a nested `{ $numberLong }`.
    if (keys.length === 1 && '$date' in obj) {
      const dateVal = obj['$date'];
      if (typeof dateVal === 'string') {
        return dateVal;
      }
      if (typeof dateVal === 'object' && dateVal !== null && '$numberLong' in dateVal) {
        const millis = Number((dateVal as { $numberLong: string }).$numberLong);
        return new Date(millis).toISOString();
      }
      return dateVal;
    }

    if (keys.length === 1 && '$numberLong' in obj) {
      return obj['$numberLong'];
    }

    if (keys.length === 1 && '$numberDecimal' in obj) {
      return obj['$numberDecimal'];
    }

    if (keys.length === 1 && '$numberInt' in obj) {
      return Number(obj['$numberInt']);
    }

    if (keys.length === 1 && '$numberDouble' in obj) {
      return Number(obj['$numberDouble']);
    }

    if ('$binary' in obj) {
      const binary = obj['$binary'] as { base64?: string; subType?: string };
      return binary.base64 || JSON.stringify(obj['$binary']);
    }

    if ('$timestamp' in obj) {
      const ts = obj['$timestamp'] as { t?: number; i?: number };
      return `Timestamp(${ts.t}, ${ts.i})`;
    }

    if ('$regex' in obj) {
      const pattern = obj['$regex'];
      const options = obj['$options'] || '';
      return `/${pattern}/${options}`;
    }

    if ('$minKey' in obj) {
      return 'MinKey';
    }
    if ('$maxKey' in obj) {
      return 'MaxKey';
    }

    if ('$code' in obj) {
      return obj['$code'];
    }

    // DBRef
    if ('$ref' in obj && '$id' in obj) {
      const id = this.deserializeForExport(obj['$id']);
      return `DBRef(${obj['$ref']}, ${id})`;
    }

    // `$symbol` (deprecated)
    if (keys.length === 1 && '$symbol' in obj) {
      return obj['$symbol'];
    }

    if (keys.length === 1 && '$undefined' in obj) {
      return undefined;
    }

    return undefined;
  }

  /**
   * Merge a nested branch's flattened keys into its parent, giving an empty branch a column:
   * otherwise `{a: {}, b: 1}` exports one column, indistinguishable from a document with no `a`. An
   * empty object or array writes `{}` or `[]`. The same guard catches a `Date` inside an array (no
   * own keys), which lands as its ISO string like a top-level `Date`.
   */
  private mergeBranch(
    flattened: Record<string, unknown>,
    key: string,
    branch: Record<string, unknown>,
    source: unknown
  ): void {
    if (Object.keys(branch).length > 0) {
      Object.assign(flattened, branch);
      return;
    }
    flattened[key] = source instanceof Date ? source.toISOString() : JSON.stringify(source);
  }

  /** Flatten nested objects for CSV/Excel export, extracting clean Extended JSON values. */
  private flattenObject(obj: unknown, prefix = '', flattenArrays = true): Record<string, unknown> {
    // No prototype, so a field named `__proto__` is a column like any other.
    const flattened: Record<string, unknown> = Object.create(null);

    if (obj === null || obj === undefined) {
      return flattened;
    }

    if (typeof obj !== 'object') {
      return { [prefix || 'value']: obj };
    }

    if (Array.isArray(obj)) {
      if (flattenArrays) {
        obj.forEach((item, index) => {
          const newKey = prefix ? `${prefix}.${index}` : `${index}`;
          if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
            const extValue = this.extractExtendedJSONValue(item as Record<string, unknown>);
            if (extValue !== undefined) {
              flattened[newKey] = extValue;
            } else {
              this.mergeBranch(
                flattened,
                newKey,
                this.flattenObject(item, newKey, flattenArrays),
                item
              );
            }
          } else if (Array.isArray(item)) {
            this.mergeBranch(
              flattened,
              newKey,
              this.flattenObject(item, newKey, flattenArrays),
              item
            );
          } else {
            flattened[newKey] = item;
          }
        });
      } else {
        flattened[prefix || 'value'] = JSON.stringify(obj);
      }
      return flattened;
    }

    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      const newKey = prefix ? `${prefix}.${key}` : key;

      if (value === null || value === undefined) {
        flattened[newKey] = value;
      } else if (value instanceof Date) {
        flattened[newKey] = value.toISOString();
      } else if (typeof value === 'object' && !Array.isArray(value)) {
        const extValue = this.extractExtendedJSONValue(value as Record<string, unknown>);
        if (extValue !== undefined) {
          flattened[newKey] = extValue;
        } else {
          this.mergeBranch(
            flattened,
            newKey,
            this.flattenObject(value, newKey, flattenArrays),
            value
          );
        }
      } else if (Array.isArray(value)) {
        if (flattenArrays) {
          // The array branch at the top of this function already does exactly this, item for
          // item, so delegate rather than keep a second copy in step.
          this.mergeBranch(
            flattened,
            newKey,
            this.flattenObject(value, newKey, flattenArrays),
            value
          );
        } else {
          flattened[newKey] = JSON.stringify(value);
        }
      } else {
        flattened[newKey] = value;
      }
    }

    return flattened;
  }

  private async writeFile(filePath: string, content: string): Promise<void> {
    const writeStream = createWriteStream(filePath);
    const closed = fileClosed(writeStream);
    writeStream.end(content);
    await closed;
  }
}

/**
 * Resolve when the file stream has closed its descriptor. Under Bun, `finish` can fire before the
 * bytes reach the disk, so a read on `finish` can get a short file. `exportWriters.ts` waits for
 * `close` for the same reason.
 */
export function fileClosed(stream: WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.once('error', reject);
    stream.once('close', () => resolve());
  });
}
