/**
 * The text Copy Value writes for a result value: its exact text, not its display text. Objects and
 * arrays copy as Extended JSON with exact-type wrappers (a whole-number Double as `$numberDouble`,
 * a Long as `$numberLong`), as Copy Document does; a Long shown as a number copies its exact
 * digits; a UUID copies its canonical text, other binary its base64, code its source; anything else
 * copies `getRawValue`'s text.
 */
import {
  exactMarkInDocument,
  exactMarksOf,
  markStillHolds,
  valueWithWrappers
} from './exactTypeIndex';
import { getRawValue, isExpandable } from './extendedJSONValues';
import { expandPathSegments } from './pathUtils';

/** The canonical 8-4-4-4-12 spelling of a base64 UUID; the base64 itself when it is not 16 bytes. */
export const uuidFromBase64 = (base64: string): string => {
  let bytes: string;
  try {
    bytes = atob(base64);
  } catch {
    return base64;
  }
  const hex = [...bytes].map((char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  if (hex.length !== 32) return base64;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/** The exact text of a scalar wrapper whose display text loses it, or `undefined`. */
function wrapperText(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const wrapper = value as Record<string, unknown>;
  const binary = wrapper['$binary'] as { base64?: unknown; subType?: unknown } | undefined;
  if (binary && typeof binary.base64 === 'string') {
    return binary.subType === '04' ? uuidFromBase64(binary.base64) : binary.base64;
  }
  if (typeof wrapper['$code'] === 'string') return wrapper['$code'];
  return undefined;
}

/**
 * The text of `value`, the field at `path` (`meta.tier`, `items.[2].sku`) of `document`, a
 * document of the result. `document` is undefined for a value outside one; its marks are then
 * unknown and the value copies as it reads.
 */
export function valueCopyText(document: unknown, path: string, value: unknown): string {
  const segments = expandPathSegments(path);
  if (isExpandable(value)) {
    const marks = exactMarksOf(document, segments);
    return JSON.stringify(valueWithWrappers(value, marks), null, 2);
  }
  const mark = exactMarkInDocument(document, segments);
  if (mark?.type === 'long' && mark.value !== undefined && markStillHolds(mark, value)) {
    return mark.value;
  }
  return wrapperText(value) ?? getRawValue(value);
}
