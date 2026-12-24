/**
 * The rules of a MongoDB result's edit draft: inline edits and deletes waiting for an apply. Pure:
 * each intent answers a new draft or why it stages nothing. Modelled on the SQL grid's draft
 * (`providerMutationDraft.ts`).
 *
 * - A change is keyed by the document's `_id` (`stableIdKey`), so a sort or page keeps it on its
 *   document. A document with no `_id` stages nothing.
 * - A field change keeps the value as read when first staged (`before`, with its exact-type mark);
 *   the apply filters on it, so a document another client changed is not written
 *   (`stagedApplyCodegen.ts`).
 * - Setting a field again keeps its first `before`; setting it back to `before` is no change. A
 *   delete drops the document's field changes, and editing a deleted document is refused.
 * - A path that is a parent or child of a staged path is refused: one `$set` cannot hold both.
 * - The limits refuse the whole intent: 100 changes (a document counts once), 1 MiB a value, 4 MiB
 *   in all, the same numbers as `PG_MUTATION_LIMITS`, kept here as a separate constant.
 */

import type { ExactTypeMark } from '@shared/types';
import { NO_DOCUMENT_ID, SELECTION_WITHOUT_ID, stableIdKey } from '../resultViewer.source';
import { serializeTypedValue } from './documentCodegen';
import { convertToType, type EditableType, getEditType } from './documentEdit';
import { exactEditType, exactMarkAtPath } from './exactTypeIndex';
import { extractRawValue, isExtendedJSONType } from './extendedJSON';
import { expandPathSegments, extractFieldPath } from './pathUtils';

/** The limits of a MongoDB draft: the same numbers as the SQL draft's `PG_MUTATION_LIMITS`. */
export const MONGO_EDIT_LIMITS = {
  changes: 100,
  batchBytes: 4 * 1024 * 1024,
  valueBytes: 1024 * 1024
} as const;

/** A field as read: not in the document, or its value as the result holds it. */
export type ReadValue =
  { kind: 'absent' } | { kind: 'value'; value: unknown; mark?: ExactTypeMark };

/** One staged field of a document. */
export interface FieldChange {
  /** The MongoDB dot path, with each array index as a part (`items.0.sku`). */
  path: string;
  /** The field path as the editor and the views write it (`items[0].sku`). */
  editPath: string;
  /** The value when the path was first staged. */
  before: ReadValue;
  /** The value the apply writes, with the type the editor gave it. */
  after: { value: unknown; type: EditableType };
}

/** The read the draft was staged on: the apply goes to its target. */
export interface MongoDraftSource {
  generation: string;
  connectionId: string;
  dbName: string;
  collection: string;
  configRevision: number;
}

export interface MongoEditDraft {
  source: MongoDraftSource;
  /** Changed documents by `_id` key, each with its fields by path, in staged order. */
  updates: ReadonlyMap<string, { documentId: unknown; fields: ReadonlyMap<string, FieldChange> }>;
  /** Documents marked for deletion by `_id` key, in staged order, each as read. */
  deletes: ReadonlyMap<string, { documentId: unknown; document: Record<string, unknown> }>;
}

/** One change of the apply: a whole document to delete, or the fields of one document. */
export type MongoDraftChange =
  | {
      kind: 'delete';
      idKey: string;
      documentId: unknown;
      document: Record<string, unknown>;
    }
  | { kind: 'update'; idKey: string; documentId: unknown; fields: readonly FieldChange[] };

/** A staged draft, or why the intent staged nothing. */
export type MongoStaged = { ok: true; draft: MongoEditDraft } | { ok: false; reason: string };

/** An edit of a document marked for deletion. */
export const DELETED_DOCUMENT_TEXT =
  'The document is marked for deletion. Undo the deletion first.';
/** An edit of `_id`: a staged write keys the document by it. */
export const ID_CHANGE_TEXT = 'The _id of a document cannot be changed here.';
/** A value over `MONGO_EDIT_LIMITS.valueBytes`. */
export const VALUE_TOO_LARGE_TEXT = 'A value is over 1 MiB.';
/** The values over `MONGO_EDIT_LIMITS.batchBytes` together. */
export const BATCH_TOO_LARGE_TEXT =
  'The changes are over 4 MiB together. Apply or discard some first.';
/** An edit that names no field of the document. */
export const NO_FIELD_TEXT = 'The edit names no field of the document.';
/** A delete with no document. */
export const NO_DOCUMENT_SELECTED_TEXT = 'No document is selected.';

/** Why a draft over the count stages nothing. */
export const changeLimitText = (changes: number): string =>
  `A draft takes at most ${changes} changes. Apply or discard these first.`;

/** Why a path stages nothing while a parent or a child of it is staged. */
export const pathOverlapText = (staged: string): string =>
  `A change of ${staged} is staged on this document. Revert it first.`;

/** An empty draft for a read. */
export function createMongoDraft(source: MongoDraftSource): MongoEditDraft {
  return { source, updates: new Map(), deletes: new Map() };
}

/** The draft with no change, for the same read (Discard). */
export function discardDraft(draft: MongoEditDraft): MongoEditDraft {
  return createMongoDraft(draft.source);
}

/** The number of changes: a changed document and a deleted document count one each. */
export function pendingCount(draft: MongoEditDraft): number {
  return draft.updates.size + draft.deletes.size;
}

/** The changes in apply order: the deletes, then the updates, each in staged order. */
export function orderedChanges(draft: MongoEditDraft): MongoDraftChange[] {
  return [
    ...[...draft.deletes].map(
      ([idKey, { documentId, document }]): MongoDraftChange => ({
        kind: 'delete',
        idKey,
        documentId,
        document
      })
    ),
    ...[...draft.updates].map(
      ([idKey, { documentId, fields }]): MongoDraftChange => ({
        kind: 'update',
        idKey,
        documentId,
        fields: [...fields.values()]
      })
    )
  ];
}

const hasId = (id: unknown): boolean => id !== undefined && id !== null;

const utf8 = (text: string): number => new TextEncoder().encode(text).length;

/** A value's size as the apply script carries it, near enough: its text or its JSON. */
function valueBytes(value: unknown): number {
  if (typeof value === 'string') return utf8(value);
  try {
    return utf8(JSON.stringify(value) ?? '');
  } catch {
    return 0;
  }
}

const readBytes = (read: ReadValue): number => (read.kind === 'value' ? valueBytes(read.value) : 0);

/** The checks every staged draft must pass: the count and the total size. */
function withinLimits(draft: MongoEditDraft): MongoStaged {
  if (pendingCount(draft) > MONGO_EDIT_LIMITS.changes) {
    return { ok: false, reason: changeLimitText(MONGO_EDIT_LIMITS.changes) };
  }
  let bytes = 0;
  for (const { fields } of draft.updates.values()) {
    for (const change of fields.values()) {
      bytes += readBytes(change.before) + valueBytes(change.after.value);
    }
  }
  if (bytes > MONGO_EDIT_LIMITS.batchBytes) return { ok: false, reason: BATCH_TOO_LARGE_TEXT };
  return { ok: true, draft };
}

/** The Extended JSON wrappers whose value the inline editor opens with its own type. */
const EDITABLE_WRAPPERS = new Set([
  '$oid',
  '$date',
  '$numberLong',
  '$numberDecimal',
  '$numberInt',
  '$numberDouble'
]);

/**
 * The type and the value the inline editor opens a read value with, as `startEdit` does, or
 * undefined for a value it has no type for (a binary, a regex, an object, an absent field).
 */
function readAsEdit(read: ReadValue): { type: EditableType; value: unknown } | undefined {
  if (read.kind === 'absent') return undefined;
  const { value, mark } = read;
  if (typeof value === 'number') {
    const exact = exactEditType(mark, value);
    if (exact) return exact;
  }
  if (mark?.type === 'undefined' || mark?.type === 'literalKey') return undefined;
  if (value !== null && typeof value === 'object') {
    if (!isExtendedJSONType(value)) return undefined;
    if (!EDITABLE_WRAPPERS.has(Object.keys(value)[0]!)) return undefined;
  }
  const type = getEditType(value);
  const converted = convertToType(extractRawValue(value), type);
  return converted.error ? undefined : { type, value: converted.value };
}

/**
 * Whether `after` writes the value as read, with the same type: a set back is no change. `after`
 * holds the editor's converted value (`EditInfo.newValue`), so it is compared as the write's
 * code, with no second conversion: a conversion of `-0` as text loses its sign.
 */
export function sameAsRead(read: ReadValue, after: FieldChange['after']): boolean {
  const opened = readAsEdit(read);
  if (!opened || opened.type !== after.type) return false;
  return (
    serializeTypedValue(opened.value, opened.type) === serializeTypedValue(after.value, after.type)
  );
}

/** The two paths are one path, or one is a parent of the other. */
const overlaps = (a: string, b: string): boolean =>
  a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);

/**
 * The field as read from a result value: the document at `index` (undefined for a result of one
 * document), its field at `editPath`, and the field's exact-type mark. A part that the document
 * does not hold makes the field absent.
 */
export function readValueAt(
  resultValue: unknown,
  index: number | undefined,
  editPath: string
): ReadValue {
  const segments = expandPathSegments(editPath);
  const markPath = index === undefined ? segments : [String(index), ...segments];
  const mark = exactMarkAtPath(resultValue, markPath);
  // The result's text leaves out a field that holds BSON undefined; its mark names it.
  const absent: ReadValue =
    mark?.type === 'undefined' ? { kind: 'value', value: null, mark } : { kind: 'absent' };
  let current: unknown = Array.isArray(resultValue)
    ? index === undefined
      ? undefined
      : resultValue[index]
    : resultValue;
  for (const segment of segments) {
    if (Array.isArray(current)) {
      const at = Number.parseInt(segment, 10);
      if (Number.isNaN(at) || at < 0 || at >= current.length) return absent;
      current = current[at];
    } else if (current !== null && typeof current === 'object' && Object.hasOwn(current, segment)) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return absent;
    }
  }
  return mark ? { kind: 'value', value: current, mark } : { kind: 'value', value: current };
}

/**
 * Stages the new value of one field. `before` is the field as read now; a path staged already
 * keeps its first `before`. A value set back to `before` removes the change.
 */
export function stageFieldEdit(
  draft: MongoEditDraft,
  edit: {
    documentId: unknown;
    editPath: string;
    before: ReadValue;
    after: FieldChange['after'];
  }
): MongoStaged {
  if (!hasId(edit.documentId)) return { ok: false, reason: NO_DOCUMENT_ID };
  const path = extractFieldPath(edit.editPath);
  if (path === '') return { ok: false, reason: NO_FIELD_TEXT };
  if (path === '_id' || path.startsWith('_id.')) return { ok: false, reason: ID_CHANGE_TEXT };
  const idKey = stableIdKey(edit.documentId);
  if (draft.deletes.has(idKey)) return { ok: false, reason: DELETED_DOCUMENT_TEXT };
  const document = draft.updates.get(idKey);
  const staged = document?.fields.get(path);
  if (!staged) {
    for (const other of document?.fields.keys() ?? []) {
      if (overlaps(other, path)) return { ok: false, reason: pathOverlapText(other) };
    }
  }
  const before = staged?.before ?? edit.before;
  if (
    valueBytes(edit.after.value) > MONGO_EDIT_LIMITS.valueBytes ||
    readBytes(before) > MONGO_EDIT_LIMITS.valueBytes
  ) {
    return { ok: false, reason: VALUE_TOO_LARGE_TEXT };
  }
  const fields = new Map(document?.fields);
  if (sameAsRead(before, edit.after)) fields.delete(path);
  else fields.set(path, { path, editPath: edit.editPath, before, after: edit.after });
  const updates = new Map(draft.updates);
  if (fields.size === 0) updates.delete(idKey);
  else updates.set(idKey, { documentId: document?.documentId ?? edit.documentId, fields });
  return withinLimits({ ...draft, updates });
}

/** Removes one staged field change; a document with no change left leaves the draft. */
export function revertFieldChange(
  draft: MongoEditDraft,
  idKey: string,
  path: string
): MongoEditDraft {
  const document = draft.updates.get(idKey);
  if (!document?.fields.has(path)) return draft;
  const fields = new Map(document.fields);
  fields.delete(path);
  const updates = new Map(draft.updates);
  if (fields.size === 0) updates.delete(idKey);
  else updates.set(idKey, { ...document, fields });
  return { ...draft, updates };
}

/**
 * Marks documents for deletion; the whole intent is refused when one document has no `_id` or the
 * draft would pass a limit. A deleted document loses its field changes, and a document marked
 * already keeps its place.
 */
export function stageDeletes(
  draft: MongoEditDraft,
  documents: readonly Record<string, unknown>[]
): MongoStaged {
  if (documents.length === 0) return { ok: false, reason: NO_DOCUMENT_SELECTED_TEXT };
  if (!documents.every((document) => hasId(document['_id']))) {
    return { ok: false, reason: documents.length > 1 ? SELECTION_WITHOUT_ID : NO_DOCUMENT_ID };
  }
  const deletes = new Map(draft.deletes);
  const updates = new Map(draft.updates);
  for (const document of documents) {
    const idKey = stableIdKey(document['_id']);
    if (!deletes.has(idKey)) deletes.set(idKey, { documentId: document['_id'], document });
    updates.delete(idKey);
  }
  return withinLimits({ ...draft, updates, deletes });
}

/** Takes back the deletion of a document. */
export function undoDeletion(draft: MongoEditDraft, idKey: string): MongoEditDraft {
  if (!draft.deletes.has(idKey)) return draft;
  const deletes = new Map(draft.deletes);
  deletes.delete(idKey);
  return { ...draft, deletes };
}
