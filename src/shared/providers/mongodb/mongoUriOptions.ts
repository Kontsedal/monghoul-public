/**
 * Reading a MongoDB URI's option section and record options, shared so the sidecar and the renderer
 * split identically. Hand-rolled, since `new URL()` cannot read seed lists.
 */

/** The first `?` to the next `#`. Call only after the userinfo password is out. */
export function optionSection(uri: string): { start: number; end: number } | null {
  const start = uri.indexOf('?');
  if (start === -1) return null;
  const hash = uri.indexOf('#', start);
  return { start, end: hash === -1 ? uri.length : hash };
}

/** One `name=value` option, with the name and the value kept exactly as they were typed. */
export interface RawOption {
  name: string;
  value: string;
  text: string;
}

/** Read the `name=value` options out of a query section, without the leading `?`. */
export function splitOptions(query: string): RawOption[] {
  return query
    .split('&')
    .filter((text) => text !== '')
    .map((text) => {
      const equals = text.indexOf('=');
      if (equals === -1) return { name: text, value: '', text };
      return { name: text.slice(0, equals), value: text.slice(equals + 1), text };
    });
}

/** Option names are case-insensitive to the driver, which reads them through a case-folding map. */
export function isOption(option: RawOption, name: string): boolean {
  return option.name.toLowerCase() === name.toLowerCase();
}

/** Rebuild a URI with a new option list, and drop the `?` when nothing is left. */
export function withOptions(
  uri: string,
  section: { start: number; end: number },
  kept: string[]
): string {
  const head = uri.slice(0, section.start);
  const tail = uri.slice(section.end);
  if (kept.length === 0) return `${head}${tail}`;
  return `${head}?${kept.join('&')}${tail}`;
}

/** As the driver: `+` becomes a space, then percent-decoding. */
export function decodeOptionValue(raw: string): string {
  const spaced = raw.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(spaced);
  } catch {
    // A malformed escape keeps the raw text; it is re-encoded on write, which the driver parses.
    return spaced;
  }
}

/** One entry of a record option, with the key and the value decoded. */
export interface RecordEntry {
  key: string;
  value: string;
}

/** Only an entry's first colon splits key and value; empty entries drop. */
export function splitRecord(decoded: string): RecordEntry[] {
  return decoded
    .split(',')
    .filter((entry) => entry !== '')
    .map((entry) => {
      const colon = entry.indexOf(':');
      if (colon === -1) return { key: entry, value: '' };
      return { key: entry.slice(0, colon), value: entry.slice(colon + 1) };
    });
}

/** As the driver (`mongodb@7.6.0`): decode the whole value, then split on the first colon. */
export function readRecord(raw: string): RecordEntry[] {
  return splitRecord(decodeOptionValue(raw));
}

/** Re-encoded so the driver's decode-then-split returns these entries; `:` and `,` stay raw. */
export function writeRecord(entries: RecordEntry[]): string {
  return entries
    .map((entry) => `${encodeURIComponent(entry.key)}:${encodeURIComponent(entry.value)}`)
    .join(',');
}

/** True when this record entry is the secret `key` names. The record folds a key's case. */
export function isEntry(entry: RecordEntry, key: string): boolean {
  return entry.key.toLowerCase() === key.toLowerCase();
}

/** The record entry both sides treat as a secret; `isEntry` folds its case. */
export const AWS_SESSION_TOKEN_KEY = 'AWS_SESSION_TOKEN';
