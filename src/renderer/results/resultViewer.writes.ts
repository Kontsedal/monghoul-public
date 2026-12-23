/**
 * The ResultViewer's two write sinks, and the pure patch of one field in its cached result.
 *
 * - `executeGeneratedMutation` runs a generated write through `tab.executeGenerated`. The inline
 *   edit and the document actions call it. It sends the digest of a confirmed write for the
 *   revision the result was read at.
 * - `applyResultPatch(updater)` writes the tab's cached record. The inline-edit patch, the
 *   optimistic delete and the delete rollback go through it.
 * - `patchResultField` is the pure half of an inline-edit patch: it writes a value at a field of
 *   one document of the cached result. A write of changes the server applied can call it too.
 */

import { type Ctx, createMutation, type ReadSignal } from '@kontsedal/olas-core';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { renumberExactTypes } from '@renderer/results/values/exactTypeIndex';
import { expandPathSegments } from '@renderer/results/values/pathUtils';
import type { ExactTypeMark, QueryTab, SerializedMongoValue, Tab } from '@shared/types';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { idKeyOf, resultGeneration, stableIdKey } from './resultViewer.source';

/** The `tabGetQuery.write` updater the controller applies at all three patch sites. */
export type ResultTabCacheUpdater = (old: QueryTab | undefined) => QueryTab | undefined;

/** A generated write, as the controller's `tab.executeGenerated` mutation takes it. */
export interface GeneratedWrite {
  connectionId: string;
  dbName: string;
  /** The revision the write is for: the confirm digest names it. */
  configRevision: number;
  code: string;
  /** The user confirmed this write: the sidecar gets the digest of this code. */
  confirmed: boolean;
  /** The write's operation ID, so a Stop can name it; the sidecar makes one when absent. */
  operationId?: string;
}

/** What the two sinks read from the hub: the tab, for its ID. */
export interface ResultViewerWritesCollaborators {
  tab: ReadSignal<QueryTab>;
}

export function createResultViewerWrites(ctx: Ctx, collaborators: ResultViewerWritesCollaborators) {
  const { tab } = collaborators;

  const executeGeneratedMutation = createMutation(ctx, {
    id: 'tab.executeGenerated',
    mutate: (vars: GeneratedWrite, { signal: sig }) => {
      const { confirmed, configRevision, ...input } = vars;
      // The digest names the revision the result was read at: a write confirmed for
      // rows of an older configuration does not pass the sidecar's check.
      const confirmedWrite = confirmed
        ? writeConfirmationDigest({
            connectionId: input.connectionId,
            configRevision,
            database: input.dbName,
            code: input.code
          }).then((digest) => ({ digest }))
        : Promise.resolve(undefined);
      // `tabId` so closing the tab cancels a generated write still in flight.
      return confirmedWrite.then((write) =>
        ctx.deps.trpc.tab.executeGenerated.mutate(
          {
            ...input,
            // The server refuses a write for a revision the profile no longer has.
            configRevision,
            ...(write ? { confirmedWrite: write } : {}),
            tabId: tab.peek()?.id
          },
          { signal: sig }
        )
      );
    }
  });

  /**
   * The three optimistic patch sites — inline-edit, optimistic delete, delete rollback — write
   * the tab's cached record here.
   *
   * `write` rather than `setData`: all three fold state the sidecar has already settled (a
   * confirmed document edit, a page change) into the record, so none is a guess awaiting
   * confirmation and none has a snapshot to settle. A canonical patch also leaves an in-flight
   * `tab.get` alone, which is correct here — a patch has no claim on the fields it did not
   * touch.
   */
  const applyResultPatch = (updater: ResultTabCacheUpdater): void => {
    bindFor(ctx.deps.trpc, tabGetQuery).write(
      tab.peek().id,
      (old) => updater(old as QueryTab | undefined) as Tab | undefined
    );
  };

  return { executeGeneratedMutation, applyResultPatch };
}

/**
 * A document as read: a view shows a clone with the draft's values over a document the draft
 * changes, and an action that leaves the result reads the document by its `_id` key. A document
 * with no `_id`, or not in the result, is itself.
 */
export function documentAsRead<T>(value: unknown, document: T): T {
  const idKey = idKeyOf(document);
  if (idKey === undefined) return document;
  const at = positionOf(value, idKey);
  return at === null ? document : (documentAt(value, at) as T);
}

/** What `removeDocuments` took out of a cached result, for its rollback. */
export interface RemovedDocuments {
  tab: QueryTab;
  /** The result's documents before the patch. */
  original: unknown[];
  /** The result's exact types before the patch. */
  marks: ExactTypeMark[] | undefined;
  /** The old positions of the documents that stay. */
  kept: number[];
}

/**
 * `oldTab` without the documents whose `_id` key is in `deletedKeys`, or null when it holds none of
 * them. The exact types count positions in the array: each kept document's marks move with it,
 * and a deleted one's go. The delete flow and the staged apply use it.
 */
export function removeDocuments(
  oldTab: QueryTab | undefined,
  deletedKeys: ReadonlySet<string>
): RemovedDocuments | null {
  if (oldTab?.type !== 'query' || !Array.isArray(oldTab.result?.value)) return null;
  const original = oldTab.result.value as unknown[];
  const remaining: number[] = [];
  original.forEach((doc, index) => {
    if (!doc || typeof doc !== 'object') {
      remaining.push(index);
      return;
    }
    const id = (doc as Record<string, unknown>)['_id'];
    if (!deletedKeys.has(stableIdKey(id))) remaining.push(index);
  });
  if (remaining.length === original.length) return null;
  const remainingDocs = remaining.map((index) => original[index]);
  const exactTypes = renumberExactTypes(oldTab.result.exactTypes, remaining);
  const { exactTypes: _dropped, ...rest } = oldTab.result;
  return {
    tab: {
      ...oldTab,
      result: {
        ...rest,
        value: remainingDocs as SerializedMongoValue[],
        ...(exactTypes ? { exactTypes } : {})
      }
    },
    original,
    marks: oldTab.result.exactTypes,
    kept: remaining
  };
}

/** The document a cell path names in a result value: a list's element, or the one document. */
export function documentAt(value: unknown, index: number | undefined): unknown {
  if (Array.isArray(value)) return index === undefined ? undefined : value[index];
  return index === undefined || index === 0 ? value : undefined;
}

/** The position of the document whose `_id` key is `idKey` (undefined: the single document). */
export function positionOf(value: unknown, idKey: string): number | undefined | null {
  if (!Array.isArray(value)) return idKeyOf(value) === idKey ? undefined : null;
  const at = value.findIndex((doc) => idKeyOf(doc) === idKey);
  return at === -1 ? null : at;
}

/** The value at `fieldPath` of `document`, for the rollback. */
export function valueAtPath(document: unknown, fieldPath: string): unknown {
  let current: unknown = document;
  for (const seg of expandPathSegments(fieldPath)) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const idx = Number.parseInt(seg, 10);
      current = Number.isNaN(idx) ? undefined : current[idx];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return current;
}

/**
 * A clone of `document` with `value` at `fieldPath` (`meta.tier`, `items[0].sku`), or null when a
 * part before the last is not in the document. The document itself is not changed. The staged
 * edits' shown value writes each new value with it too.
 */
export function withFieldValue(
  document: Record<string, unknown>,
  fieldPath: string,
  value: unknown
): Record<string, unknown> | null {
  const segments = expandPathSegments(fieldPath);
  const doc = structuredClone(document);
  let current: unknown = doc;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    if (Array.isArray(current)) {
      const idx = Number.parseInt(seg, 10);
      if (Number.isNaN(idx)) return null;
      current = current[idx];
    } else if (current && typeof current === 'object') {
      current = (current as Record<string, unknown>)[seg];
    } else {
      return null;
    }
  }
  const lastSeg = segments[segments.length - 1]!;
  if (Array.isArray(current)) {
    const idx = Number.parseInt(lastSeg, 10);
    if (!Number.isNaN(idx)) current[idx] = value;
  } else if (current && typeof current === 'object') {
    (current as Record<string, unknown>)[lastSeg] = value;
  }
  return doc;
}

/** Where `patchResultField` writes: the document by its `_id` key, in the result of `generation`. */
export interface ResultFieldAt {
  generation: string;
  idKey: string;
  /** The field's path inside the document (`meta.tier`, `items[0].sku`). */
  fieldPath: string;
}

/**
 * `oldTab` with `value` written at the field `at` names, or null when it names nothing there: a
 * tab of another kind, another result, or a document or a path the result does not hold. The
 * document is cloned, so the old record is not changed. `idKey` is the key the document has after
 * the write, which an edit of `_id` itself changes.
 */
export function patchResultField(
  oldTab: QueryTab | undefined,
  at: ResultFieldAt,
  value: unknown
): { tab: QueryTab; idKey: string } | null {
  const { fieldPath, idKey } = at;
  if (oldTab?.type !== 'query' || !oldTab.result?.value) return null;
  if (resultGeneration(oldTab.result) !== at.generation) return null;
  const original = oldTab.result.value as unknown;
  const index = positionOf(original, idKey);
  if (index === null) return null;
  const isList = Array.isArray(original);
  if (isList === (index === undefined)) return null;
  const target = documentAt(original, index);
  if (!target || typeof target !== 'object') return null;
  const doc = withFieldValue(target as Record<string, unknown>, fieldPath, value);
  if (!doc) return null;
  let next: unknown = doc;
  if (isList) {
    const list = [...(original as unknown[])];
    list[index!] = doc;
    next = list;
  }
  return {
    tab: {
      ...oldTab,
      result: { ...oldTab.result, value: next as SerializedMongoValue }
    } as QueryTab,
    idKey: idKeyOf(doc) ?? idKey
  };
}
