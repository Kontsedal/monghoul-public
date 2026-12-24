import { uuidFromBase64 } from './copyText';

/**
 * Render one `_id` for the delete confirm's preview list and the staged edits' review. Defined in
 * logic because logic may not import a view; `components/deleteConfirmDetails.tsx` re-exports it
 * for its own consumers. It is kept out of `resultViewer.documentActions.ts` so the review can use
 * it with no type cycle through the controller.
 */
export const formatIdForDisplay = (id: unknown): string => {
  if (id === null || id === undefined) return '(missing _id)';
  if (typeof id === 'string') return `"${id}"`;
  if (typeof id === 'number' || typeof id === 'boolean') return String(id);
  if (typeof id === 'object' && !Array.isArray(id)) {
    const obj = id as Record<string, unknown>;
    if ('$oid' in obj) return `ObjectId("${String(obj['$oid'])}")`;
    if ('$numberLong' in obj) return `Long("${String(obj['$numberLong'])}")`;
    if ('$numberDecimal' in obj) return `Decimal128("${String(obj['$numberDecimal'])}")`;
    if ('$uuid' in obj) return `UUID("${String(obj['$uuid'])}")`;
    // A UUID `_id` comes back as binary subtype 04 in BOTH Extended JSON modes — bson only
    // writes `$uuid` for its own UUID class, and the driver hands back a plain Binary. Without
    // this the delete confirmation shows the raw base64 blob and asks the user to approve it.
    const binary = obj['$binary'] as { base64?: string; subType?: string } | undefined;
    if (binary?.base64 && binary.subType === '04') {
      return `UUID("${uuidFromBase64(binary.base64)}")`;
    }
  }
  try {
    return JSON.stringify(id);
  } catch {
    return String(id);
  }
};
