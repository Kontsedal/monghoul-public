/**
 * The marks of a MongoDB result's staged edits on its views (`mongoEditDraft.ts` holds the
 * draft). Pure: the staging module computes one map for the result shown now, and the table, the
 * tree and the nested viewer read each document's mark by its `_id` key. The classes and the
 * titles are every engine's (`results/grid/draftMarks.ts`).
 *
 * A mark keeps its identity while its document's part of the draft does not change, so a row's
 * memo comparator can compare it by identity: a staged edit repaints only the rows it marks.
 */

import { idKeyOf } from '../resultViewer.source';
import type { MongoEditDraft } from './mongoEditDraft';
import { expandPathSegments, extractFieldPath } from './pathUtils';

/** What the draft and the last apply say about one document. */
export interface DocumentDraftMark {
  /** The document is marked for deletion. */
  deleted: boolean;
  /** The last apply did not apply its change because its filter matched nothing. */
  conflict: boolean;
  /** Each staged field's MongoDB dot path (`items.0.sku`). */
  paths: ReadonlySet<string>;
  /** The top-level fields that hold a staged path: the table's cells. */
  columns: ReadonlySet<string>;
}

/** The marks of the documents the draft touches, by `_id` key. */
export type DraftMarks = ReadonlyMap<string, DocumentDraftMark>;

/** No draft: one stable empty map, so a view does not repaint for nothing. */
export const NO_DRAFT_MARKS: DraftMarks = new Map();

const NO_PATHS: ReadonlySet<string> = new Set();

/** The last apply's changes that stay in the draft, by `_id` key: a conflict marks its document. */
export type NotAppliedChanges = ReadonlyMap<string, { reason: string; conflict: boolean }>;

/**
 * The marks of `draft` (null: the draft is not of the result shown now). `previous` is the last
 * map: a document whose mark did not change keeps the same object.
 */
export function draftMarksOf(
  draft: MongoEditDraft | null,
  notApplied: NotAppliedChanges,
  previous: DraftMarks = NO_DRAFT_MARKS
): DraftMarks {
  if (!draft || (draft.updates.size === 0 && draft.deletes.size === 0)) return NO_DRAFT_MARKS;
  const marks = new Map<string, DocumentDraftMark>();
  const conflictOf = (idKey: string) => notApplied.get(idKey)?.conflict === true;
  for (const [idKey, { fields }] of draft.updates) {
    const paths = new Set<string>();
    const columns = new Set<string>();
    for (const field of fields.values()) {
      paths.add(field.path);
      columns.add(expandPathSegments(field.editPath)[0] ?? field.path);
    }
    marks.set(
      idKey,
      keep(previous.get(idKey), { deleted: false, conflict: conflictOf(idKey), paths, columns })
    );
  }
  for (const idKey of draft.deletes.keys()) {
    marks.set(
      idKey,
      keep(previous.get(idKey), {
        deleted: true,
        conflict: conflictOf(idKey),
        paths: NO_PATHS,
        columns: NO_PATHS
      })
    );
  }
  return marks;
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && [...a].every((item) => b.has(item));

/** The previous mark when it says the same, so its identity holds. */
function keep(previous: DocumentDraftMark | undefined, next: DocumentDraftMark): DocumentDraftMark {
  if (
    previous &&
    previous.deleted === next.deleted &&
    previous.conflict === next.conflict &&
    sameSet(previous.paths, next.paths) &&
    sameSet(previous.columns, next.columns)
  ) {
    return previous;
  }
  return next;
}

/** The mark of a document a view shows (a clone with staged values keeps its `_id`). */
export function markOfDocument(
  marks: DraftMarks,
  document: unknown
): DocumentDraftMark | undefined {
  if (marks.size === 0) return undefined;
  const idKey = idKeyOf(document);
  return idKey === undefined ? undefined : marks.get(idKey);
}

/**
 * Whether a view's field holds a staged change: the field itself, or a field inside it. `viewPath`
 * is the view's own path (`doc[0].items[2].sku`, `items.[2].sku`, `.meta.tier`).
 */
export function fieldStaged(mark: DocumentDraftMark | undefined, viewPath: string): boolean {
  if (!mark || mark.paths.size === 0) return false;
  const path = extractFieldPath(viewPath).replace(/^\./, '');
  if (mark.paths.has(path)) return true;
  for (const staged of mark.paths) if (staged.startsWith(`${path}.`)) return true;
  return false;
}
