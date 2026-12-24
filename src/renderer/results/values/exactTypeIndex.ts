/**
 * The exact types of a result's values. Beside a result's relaxed value the sidecar stores marks of
 * what its text loses (`QueryResult.exactTypes`: a whole-number Double, -0, a Long shown as a
 * number, undefined, a one-key `$` sub-document), each at its path. The index keeps each result
 * value's marks by path and each top-level document's home (the latest result value it was indexed
 * in, and its position), so editing or copying "this field of this document" gets the mark of the
 * result it is shown in now, whatever the view order or a patch moved. A result with no marks
 * answers undefined everywhere and reads as plain text.
 */
import type { ExactTypeMark } from '@shared/types';

type Path = readonly (string | number)[];

/** A path's key: indexes and keys as strings, so `[0, 'a']` and `['0', 'a']` are the same. */
const pathKey = (path: Path): string => JSON.stringify(path.map(String));

const EMPTY: ExactTypeMark[] = [];

/** Each indexed result value's marks by path, and the marks list they came from. */
const marksByRoot = new WeakMap<
  object,
  { source: ExactTypeMark[]; byPath: Map<string, ExactTypeMark>; truncated: boolean }
>();
/** Each top-level document's latest home: the result value and its position (none: the value). */
const homeOf = new WeakMap<object, { root: object; index: number | undefined }>();

const isContainer = (value: unknown): value is Record<string | number, unknown> =>
  value !== null && typeof value === 'object';

/**
 * Index a result's marks against its value, and make it the home of its documents. Safe to call on
 * every read: the same value with the same marks is not indexed twice.
 */
export function indexExactTypes(
  value: unknown,
  marks: ExactTypeMark[] | undefined,
  truncated = false
): void {
  if (!isContainer(value)) return;
  const source = marks ?? EMPTY;
  const known = marksByRoot.get(value);
  if (known?.source === source && known.truncated === truncated) return;
  const byPath = new Map<string, ExactTypeMark>();
  for (const mark of source) byPath.set(pathKey(mark.path), mark);
  marksByRoot.set(value, { source, byPath, truncated });
  if (Array.isArray(value)) {
    value.forEach((doc, index) => {
      if (isContainer(doc)) homeOf.set(doc, { root: value, index });
    });
  } else {
    homeOf.set(value, { root: value, index: undefined });
  }
}

/** The mark at `path` from a result value's root, if that value was indexed with one. */
export function exactMarkAtPath(root: unknown, path: Path): ExactTypeMark | undefined {
  if (!isContainer(root) || path.length === 0) return undefined;
  return marksByRoot.get(root)?.byPath.get(pathKey(path));
}

/** The mark at `path` inside `doc`, a top-level document of the result it is shown in now. */
export function exactMarkInDocument(doc: unknown, path: Path): ExactTypeMark | undefined {
  if (!isContainer(doc) || path.length === 0) return undefined;
  const home = homeOf.get(doc);
  if (!home) return undefined;
  return exactMarkAtPath(home.root, home.index === undefined ? path : [home.index, ...path]);
}

/**
 * Whether the result `doc` is shown in now dropped its marks past their bound
 * (`exactTypesTruncated`), so a plain number in it may be a Long the text shows rounded.
 */
export function exactTypesTruncatedFor(doc: unknown): boolean {
  if (!isContainer(doc)) return false;
  const home = homeOf.get(doc);
  return home ? marksByRoot.get(home.root)?.truncated === true : false;
}

/** A lookup of marks by path inside one document, for the code generator and the copy. */
export type ExactMarks = (path: Path) => ExactTypeMark | undefined;

/** The marks of `doc`, or of its field at `prefix` (Edit Field). */
export function exactMarksOf(doc: unknown, prefix: Path = []): ExactMarks {
  return (path) => exactMarkInDocument(doc, [...prefix, ...path]);
}

/**
 * Whether a mark still describes `value`: the value is the one the text showed when the result
 * was read, not one an edit has changed since (each mark type).
 */
export function markStillHolds(mark: ExactTypeMark | undefined, value: unknown): boolean {
  switch (mark?.type) {
    case 'double':
      return typeof value === 'number' && Number.isInteger(value);
    case 'negZero':
      return value === 0;
    case 'long':
      return typeof value === 'number' && mark.value !== undefined && Number(mark.value) === value;
    case 'undefined':
      return value === null;
    case 'literalKey':
      return isContainer(value) && !Array.isArray(value) && Object.keys(value).length === 1;
    default:
      return false;
  }
}

/**
 * The edit type and the value an inline edit of a marked number starts from: a
 * whole-number Double edits as `double`, -0 as the double `-0`, a Long as `long` with its digits.
 */
export function exactEditType(
  mark: ExactTypeMark | undefined,
  value: unknown
): { type: 'double' | 'long'; value: string } | undefined {
  if (!mark || !markStillHolds(mark, value)) return undefined;
  switch (mark.type) {
    case 'double':
      return { type: 'double', value: String(value) };
    case 'negZero':
      return { type: 'double', value: '-0' };
    case 'long':
      return { type: 'long', value: mark.value! };
    default:
      return undefined;
  }
}

/** A whole-number double's canonical text, as bson writes it (`2.0`, `1e+21`). */
const doubleText = (value: number): string =>
  Number.isInteger(value) && Math.abs(value) < 1e21 ? value.toFixed(1) : String(value);

/**
 * The Extended JSON a marked value is copied as: the canonical wrapper of its exact type
 * (`EJSON.parse` reads a Double and a Long back; `{"$undefined": true}` names an undefined that
 * EJSON reads as null). A literal `$` key has no Extended JSON escape and is copied as it is.
 */
export function exactCopyValue(mark: ExactTypeMark | undefined, value: unknown): unknown {
  if (!mark || !markStillHolds(mark, value)) return value;
  switch (mark.type) {
    case 'double':
      return { $numberDouble: doubleText(value as number) };
    case 'negZero':
      return { $numberDouble: '-0.0' };
    case 'long':
      return { $numberLong: mark.value };
    case 'undefined':
      return { $undefined: true };
    default:
      return value;
  }
}

/** `value` with each marked value replaced by its copy wrapper, walking from `path`. */
const withWrappers = (value: unknown, marks: ExactMarks, path: (string | number)[]): unknown => {
  if (path.length > 0) {
    const copied = exactCopyValue(marks(path), value);
    if (copied !== value) return copied;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => withWrappers(item, marks, [...path, index]));
  }
  if (isContainer(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      // defineProperty, not assignment: a field named __proto__ stays a field.
      Object.defineProperty(out, key, {
        value: withWrappers(value[key], marks, [...path, key]),
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
    return out;
  }
  return value;
};

/**
 * A value inside a document with each marked value replaced by its copy wrapper: `marks` are the
 * value's own, rooted at the value (`exactMarksOf(document, path)`).
 */
export function valueWithWrappers(value: unknown, marks: ExactMarks): unknown {
  return withWrappers(value, marks, []);
}

/**
 * A document's copy text: `JSON.stringify(doc, null, 2)`, with each marked value as its
 * exact Extended JSON. Unmarked documents copy as plain JSON. An array (Copy
 * selection) copies each document with its own marks.
 */
export function documentCopyText(document: unknown): string {
  return JSON.stringify(exactCopyOf(document), null, 2);
}

/** A document, or an array of them, with each marked value as its exact Extended JSON wrapper. */
function exactCopyOf(document: unknown): unknown {
  return Array.isArray(document)
    ? document.map((doc) => withWrappers(doc, exactMarksOf(doc), []))
    : withWrappers(document, exactMarksOf(document), []);
}

const SAFE_LIMIT = BigInt(Number.MAX_SAFE_INTEGER);

/** A `long` mark whose digits a number cannot hold: the one mark an export needs. */
const wideLong = (mark: ExactTypeMark | undefined): ExactTypeMark | undefined => {
  if (mark?.type !== 'long' || mark.value === undefined) return undefined;
  try {
    const digits = BigInt(mark.value);
    return digits > SAFE_LIMIT || digits < -SAFE_LIMIT ? mark : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The rows an export of loaded results sends: each 64-bit integer the
 * text shows rounded goes as its `$numberLong` wrapper, so the file keeps its digits. Every other
 * value goes as the text holds it: the export writes plain values, so a small Long stays a
 * number, and an undefined field stays empty.
 */
export function exportRowsOf(document: unknown): unknown {
  const wrap = (doc: unknown) => {
    const marks = exactMarksOf(doc);
    return withWrappers(doc, (path) => wideLong(marks(path)), []);
  };
  return Array.isArray(document) ? document.map(wrap) : wrap(document);
}

/**
 * Whether an export of `document` could write a rounded Long: its result dropped its marks past
 * their bound, and a value is an integer a number cannot hold exactly.
 */
export function exportMayRound(document: unknown): boolean {
  const docs = Array.isArray(document) ? document : [document];
  if (!docs.some((doc) => exactTypesTruncatedFor(doc))) return false;
  const unsafe = (value: unknown): boolean =>
    typeof value === 'number'
      ? Number.isInteger(value) && !Number.isSafeInteger(value)
      : Array.isArray(value)
        ? value.some(unsafe)
        : isContainer(value)
          ? Object.values(value).some(unsafe)
          : false;
  return docs.some(unsafe);
}

/**
 * The marks of a result after an optimistic delete (`remaining` are the positions of the original
 * array that stay, in order): each mark of a kept document moves to its new position, and a
 * deleted document's marks go.
 */
export function renumberExactTypes(
  marks: ExactTypeMark[] | undefined,
  remaining: number[]
): ExactTypeMark[] | undefined {
  if (!marks) return undefined;
  const newIndex = new Map(remaining.map((oldIndex, position) => [oldIndex, position]));
  const moved: ExactTypeMark[] = [];
  for (const mark of marks) {
    const position = newIndex.get(Number(mark.path[0]));
    if (position !== undefined) moved.push({ ...mark, path: [position, ...mark.path.slice(1)] });
  }
  return moved.length > 0 ? moved : undefined;
}
