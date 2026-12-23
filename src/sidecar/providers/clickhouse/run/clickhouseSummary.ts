/**
 * The `X-ClickHouse-Summary` header: a JSON object whose counts are decimal
 * strings. The app keeps them as text, because a count is a UInt64.
 */

/** The counts of one answer. A count the header does not give is null. */
export interface ClickhouseSummary {
  readonly readRows: string | null;
  readonly readBytes: string | null;
  readonly writtenRows: string | null;
  readonly writtenBytes: string | null;
  readonly resultRows: string | null;
  readonly resultBytes: string | null;
  readonly elapsedNs: string | null;
}

const COUNT = /^\d{1,20}$/;

function countOf(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  const text = typeof value === 'number' ? String(value) : value;
  return typeof text === 'string' && COUNT.test(text) ? text : null;
}

/** Parses the header. A missing or bad header answers null. */
export function parseSummary(header: string | null): ClickhouseSummary | null {
  if (header === null) return null;
  let record: unknown;
  try {
    record = JSON.parse(header);
  } catch {
    return null;
  }
  if (typeof record !== 'object' || record === null || Array.isArray(record)) return null;
  const fields = record as Record<string, unknown>;
  return {
    readRows: countOf(fields, 'read_rows'),
    readBytes: countOf(fields, 'read_bytes'),
    writtenRows: countOf(fields, 'written_rows'),
    writtenBytes: countOf(fields, 'written_bytes'),
    resultRows: countOf(fields, 'result_rows'),
    resultBytes: countOf(fields, 'result_bytes'),
    elapsedNs: countOf(fields, 'elapsed_ns')
  };
}
