/**
 * Extract the MongoDB field path from a full tree path like "doc[0].address.city".
 * Returns "address.city" with bracket notation converted to dot notation:
 * "doc[0].prop1.prop2[0].prop3" → "prop1.prop2.0.prop3"
 */
export function extractFieldPath(path: string): string {
  const match = path.match(/^doc\[\d+\]\.(.+)$/);
  const fieldPath = match ? match[1]! : path;
  // Convert bracket notation to dot notation for MongoDB:
  // "a[0].b" → "a.0.b"  and  "a.[0].b" → "a.0.b" (TableView uses ".[idx]")
  return fieldPath.replace(/\.?\[(\d+)\]/g, '.$1');
}

/**
 * Extract the document ID (_id) from a path like "doc[0].fieldName"
 * by looking up the document at that index in the data array.
 * Returns the raw _id value (string for ObjectId hex, otherwise original type).
 */
export function extractDocumentId(
  path: string,
  data: unknown,
  isExtendedJSONType: (v: unknown) => boolean,
  extractExtendedJSONValue: (v: Record<string, unknown>) => unknown
): string | null {
  const match = path.match(/^doc\[(\d+)\]/);
  if (!match || !Array.isArray(data)) return null;

  const docIndex = Number.parseInt(match[1]!, 10);
  const doc = data[docIndex] as Record<string, unknown> | undefined;

  if (!doc || !('_id' in doc)) return null;

  const id = doc['_id'];
  if (id == null) return null;

  // Extended JSON ObjectId: { $oid: "hex" }
  if (typeof id === 'object') {
    if (!Array.isArray(id) && isExtendedJSONType(id) && '$oid' in id) {
      return String(extractExtendedJSONValue(id as Record<string, unknown>));
    }
    // Any OTHER object `_id` — a Decimal128, a UUID, a compound sub-document, an array — has no
    // string form a filter can be built from: `String(id)` is `"[object Object]"`, which becomes
    // `{ _id: "[object Object]" }`, matches nothing, and reports "Saved". Answering `null` makes
    // the caller refuse the edit instead of pretending it landed.
    return null;
  }

  return String(id);
}

/**
 * Expand a field path into segments, splitting bracket indices: "prop1.prop2[0].prop3" → ["prop1",
 * "prop2", "0", "prop3"]. With `handleDocPrefix`, a leading "doc[N]" also goes: "doc[0].prop1" →
 * ["0", "prop1"]. One part can carry several indices (`matrix[0][1]`, the TreeView's path into
 * nested arrays); matching only the last would leave `matrix[0]` as a key, and
 * `resultViewer.inlineEdit` would save to MongoDB while the table kept the old value.
 */
export function expandPathSegments(path: string, handleDocPrefix = false): string[] {
  const segments: string[] = [];
  for (const part of path.split('.')) {
    if (!part) continue; // skip empty segments from ".[0]" patterns
    const bracketMatch = part.match(/^(.*?)((?:\[\d+\])+)$/);
    if (bracketMatch) {
      const base = bracketMatch[1]!;
      // An empty base is TableView-style ".[0]", which splits into an empty prefix + "[0]".
      if (base !== '' && !(handleDocPrefix && base === 'doc')) segments.push(base);
      for (const index of bracketMatch[2]!.match(/\d+/g)!) segments.push(index);
    } else {
      segments.push(part);
    }
  }
  return segments;
}
