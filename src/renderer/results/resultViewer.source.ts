/**
 * Where a result's rows came from, and what may write to them.
 *
 * The sidecar stamps a successful run with its source (`QueryResult.source`): the profile, the
 * database of the collection it read, the operation ID, the configuration revision, and whether
 * the rows are stored documents. Every document action reads it here:
 *
 * - **The generation** is the source's operation ID. A menu, a selection and an inline editor
 *   bind to it, and a new run, a Load more or a failed run changes it. An optimistic patch keeps
 *   it, because the patch keeps the source.
 * - **The write target** is the source's profile and database, at the source's revision, not the
 *   tab's current target. The tab can change its database and keep its result, and a write then
 *   still goes to the documents the user sees.
 * - **The `_id` rule** is one for single and bulk writes: a document has an `_id` when the field
 *   is there and is not null, of any type. The filter is built from the value itself.
 */
import type { ConnectionData } from '@shared/connectionTypes';
import type { QueryResult, ResultSource } from '@shared/types';

/** A write's reason when the result has no source: a result stored by an older version. */
export const RERUN_TO_EDIT = 'Run the query again to edit';
/** A write's reason when the source profile's configuration changed since the run. */
export const CONNECTION_CHANGED = 'The connection changed. Run the query again to edit';
/** A write's reason while the profiles have not loaded: the revision cannot be checked yet. */
export const CONNECTION_LOADING = 'The connection is loading';
/** A write's reason when the source profile is gone. */
export const CONNECTION_UNAVAILABLE = 'The connection of this result is unavailable';
/** A write's reason when the result names no one collection. */
export const NO_COLLECTION = 'The result is not from one collection';
/** A write's reason when the rows are not stored documents. */
export const NOT_STORED_DOCUMENTS = 'These rows are not stored documents';
/** A single write's reason when the document has no `_id`. */
export const NO_DOCUMENT_ID = 'This document has no _id';
/** A bulk write's reason when a selected document has no `_id`. */
export const SELECTION_WITHOUT_ID = 'A selected document has no _id';
/** A dispatch's or a save's answer when the result changed since the menu or the editor opened. */
export const RESULT_CHANGED = 'The result changed. Run the query again';

/** The profile fields a write target reads. */
export type SourceProfile = Pick<
  ConnectionData,
  'id' | 'name' | 'configRevision' | 'writeProtection' | 'stageEdits'
>;

/** Where a document write goes. */
export interface WriteTarget {
  connectionId: string;
  dbName: string;
  /** The revision the result was read at; the write's confirm digest names it. */
  configRevision: number;
  collectionName: string;
  connectionName: string | undefined;
  writeProtection: ConnectionData['writeProtection'];
  /**
   * The source profile's Stage edits setting: an edit and a delete wait in a draft for Apply
   * (`resultViewer.staging.ts`). Absent is off.
   */
  stageEdits?: boolean;
}

export type WriteAuthority =
  | { readonly ok: true; readonly target: WriteTarget }
  | { readonly ok: false; readonly reason: string };

/** The result's generation: its source's operation ID, else when it ran, else none. */
export function resultGeneration(result: QueryResult | undefined): string {
  return result?.source?.operationId ?? result?.executedAt ?? '';
}

/**
 * Whether a document write may go to the result's source now. While the profiles list loads the
 * revision cannot be checked, so a write waits; the server checks it again.
 */
export function writeAuthorityOf(
  result: QueryResult | undefined,
  profiles: readonly SourceProfile[] | undefined
): WriteAuthority {
  const collectionName = result?.collectionName;
  if (!collectionName) return { ok: false, reason: NO_COLLECTION };
  const source: ResultSource | undefined = result?.source;
  if (!source) return { ok: false, reason: RERUN_TO_EDIT };
  if (!source.documents) return { ok: false, reason: NOT_STORED_DOCUMENTS };
  if (!profiles) return { ok: false, reason: CONNECTION_LOADING };
  const profile = profiles.find((candidate) => candidate.id === source.connectionId);
  if (!profile) return { ok: false, reason: CONNECTION_UNAVAILABLE };
  if ((profile.configRevision ?? 1) !== source.configRevision) {
    return { ok: false, reason: CONNECTION_CHANGED };
  }
  return {
    ok: true,
    target: {
      connectionId: source.connectionId,
      dbName: source.database,
      configRevision: source.configRevision,
      collectionName,
      connectionName: profile.name,
      writeProtection: profile.writeProtection,
      ...(profile.stageEdits === true ? { stageEdits: true } : {})
    }
  };
}

/**
 * Whether the result offers document writes at all: one collection and stored documents. A
 * result that does not hides its write items; one that does but cannot write now shows
 * them disabled with the reason.
 */
export function offersWrites(result: QueryResult | undefined): boolean {
  if (!result?.collectionName) return false;
  return result.source?.documents !== false;
}

/** Where a read the result offers goes (Filter by This Value, a reference): the source, else the tab. */
export function readTargetOf(
  result: QueryResult | undefined,
  tab: { connectionId: string; dbName: string }
): { connectionId: string; dbName: string } {
  const source = result?.source;
  return source
    ? { connectionId: source.connectionId, dbName: source.database }
    : { connectionId: tab.connectionId, dbName: tab.dbName };
}

/** A stable text key of a value, for `_id` comparison. */
export const stableIdKey = (id: unknown): string => {
  try {
    return JSON.stringify(id ?? null);
  } catch {
    return String(id);
  }
};

/** Whether a document has an `_id` a write can address: present and not null. */
export function hasDocumentId(document: unknown): boolean {
  if (!document || typeof document !== 'object') return false;
  const id = (document as Record<string, unknown>)['_id'];
  return id !== undefined && id !== null;
}

/** The `_id` key of a document, or undefined when it has none. */
export function idKeyOf(document: unknown): string | undefined {
  return hasDocumentId(document)
    ? stableIdKey((document as Record<string, unknown>)['_id'])
    : undefined;
}
