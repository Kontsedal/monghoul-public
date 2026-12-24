/**
 * Reads and edits the four string fields of a `$lookup` body as text, leaving the rest as written:
 * writing back a fresh four-key object would delete a pipeline `$lookup`'s `let` and `pipeline` and
 * every comment. It finds top-level properties with `stageBodyScanner.ts` and replaces one value at
 * a time, evaluating nothing; a body the scanner cannot walk reads `ok: false`, and the form stays
 * off.
 */

import { quoteString, readStringLiteral, scanObject } from './stageBodyScanner';

export const LOOKUP_FORM_KEYS = ['from', 'localField', 'foreignField', 'as'] as const;
export type LookupFormKey = (typeof LOOKUP_FORM_KEYS)[number];

export interface LookupBodyReading {
  /** False when the body is not one object literal the scanner can walk. */
  ok: boolean;
  /** Each form key's value when it is a plain string literal, otherwise `''`. */
  values: Record<LookupFormKey, string>;
  /** The top-level keys the form does not show, in source order: `let`, `pipeline` and so on. */
  otherKeys: string[];
}

const EMPTY_VALUES: Record<LookupFormKey, string> = {
  from: '',
  localField: '',
  foreignField: '',
  as: ''
};

export function readLookupBody(body: string): LookupBodyReading {
  const scan = scanObject(body);
  if (!scan) return { ok: false, values: { ...EMPTY_VALUES }, otherKeys: [] };

  const values = { ...EMPTY_VALUES };
  const otherKeys: string[] = [];
  for (const prop of scan.props) {
    if ((LOOKUP_FORM_KEYS as readonly string[]).includes(prop.key)) {
      values[prop.key as LookupFormKey] =
        readStringLiteral(body.slice(prop.valueStart, prop.valueEnd)) ?? '';
    } else if (!otherKeys.includes(prop.key)) {
      otherKeys.push(prop.key);
    }
  }
  return { ok: true, values, otherKeys };
}

/**
 * `body` with one form key set to `value`, or `null` when the body cannot be walked. An existing
 * value is replaced in place, keeping its quote style. A missing key is added after the last
 * property, on its own line when the body spans lines.
 */
export function writeLookupField(body: string, key: LookupFormKey, value: string): string | null {
  const scan = scanObject(body);
  if (!scan) return null;

  const firstString = scan.props
    .map((p) => body[p.valueStart])
    .find((ch) => ch === '"' || ch === "'");
  const existing = scan.props.find((p) => p.key === key);
  if (existing) {
    const current = body[existing.valueStart];
    const quote = current === "'" || current === '"' ? current : (firstString ?? '"');
    return (
      body.slice(0, existing.valueStart) +
      quoteString(value, quote as '"' | "'") +
      body.slice(existing.valueEnd)
    );
  }

  const quote = (firstString ?? '"') as '"' | "'";
  const property = `${key}: ${quoteString(value, quote)}`;
  const multiline = body.slice(scan.open, scan.close).includes('\n');
  const last = scan.props[scan.props.length - 1];
  if (!last) {
    const inner = multiline ? `\n  ${property}\n` : ` ${property} `;
    return body.slice(0, scan.open + 1) + inner + body.slice(scan.close);
  }
  const lineStart = body.lastIndexOf('\n', last.keyStart) + 1;
  const indent = multiline ? /^[ \t]*/.exec(body.slice(lineStart))![0] : '';
  // A line comment after the last value stays on that value's line: the comma goes before the
  // comment, and the new key goes on the next line.
  const lineEnd = body.indexOf('\n', last.valueEnd);
  if (
    multiline &&
    lineEnd !== -1 &&
    lineEnd < scan.close &&
    /^[ \t]*\/\/[^\n]*$/.test(body.slice(last.valueEnd, lineEnd))
  ) {
    return (
      body.slice(0, last.valueEnd) +
      ',' +
      body.slice(last.valueEnd, lineEnd) +
      `\n${indent}${property}` +
      body.slice(lineEnd)
    );
  }
  const joint = multiline ? `,\n${indent}` : ', ';
  return body.slice(0, last.valueEnd) + joint + property + body.slice(last.valueEnd);
}
