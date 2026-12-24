/**
 * The one `EJSON.parse` an import goes through. Relaxed mode turns `{"$numberLong":
 * "9007199254740993"}` into a JS number, so the document would hold `9007199254740992`. Canonical
 * mode would turn every plain integer into an `Int32`. So the parse is canonical, then `Int32` and
 * `Double` unwrap back to JS numbers and `Long` stays; nothing else differs between the modes. A
 * small `$numberLong` lands as int64, as `mongodump` intends.
 *
 * An export and import round trip is still lossy for int64 with the default relaxed export, which
 * writes the plain number; a canonical export round-trips exactly.
 *
 * Text with no `$numberLong` takes the faster relaxed path (about 0.87s against 1.10s over 200k
 * small documents), which gives the same result. A false positive only costs the walk.
 */
import { Double, EJSON, Int32 } from '../../providers/mongodb/client/bson';

/** Cheap enough to run per document, and the only way in to the slower path. */
const LONG_MARKER = '$numberLong';

/**
 * Unwrap `Int32` and `Double` to JS numbers, in place: the tree is fresh from `EJSON.parse`.
 * Recursion stops at any object with its own prototype (every BSON instance and `Date`), which is
 * safer than `_bsontype`, a field name a document may carry. MongoDB caps nesting at 100 levels.
 */
function unwrapPlainNumbers(node: unknown): unknown {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) node[i] = unwrapPlainNumbers(node[i]);
    return node;
  }
  if (node === null || typeof node !== 'object') return node;
  if (node instanceof Int32 || node instanceof Double) return node.value;

  const proto = Object.getPrototypeOf(node);
  if (proto !== Object.prototype && proto !== null) return node;

  const record = node as Record<string, unknown>;
  for (const key of Object.keys(record)) record[key] = unwrapPlainNumbers(record[key]);
  return record;
}

/**
 * Parse one Extended JSON document (or array of them) for import, keeping a `$numberLong` at full
 * precision. Throws what `EJSON.parse` throws — every caller counts and skips a document that will
 * not parse rather than failing the file.
 */
export function parseImportedEJSON(text: string): unknown {
  if (!text.includes(LONG_MARKER)) return EJSON.parse(text);
  return unwrapPlainNumbers(EJSON.parse(text, { relaxed: false }));
}
