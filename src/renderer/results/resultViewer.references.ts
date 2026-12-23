/**
 * Following a reference out of a result by the Database Map's hints: a click peeks the document,
 * Ctrl or Cmd opens a filtered query tab, and peeks stack. A sole Likely hint links dashed, with
 * Confirm and Not a Reference. A SQL result links by declared foreign keys.
 */

import { type Ctx, computed } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import { generateFilterByValueCode } from '@renderer/results/values/documentCodegen';
import { documentCopyText } from '@renderer/results/values/exactTypeIndex';
import { modalsWhileLive } from '@renderer/workspace/modals/whileLive';
import {
  endColumns,
  type RelationshipEnd,
  type RelationshipHint
} from '@shared/databaseMap/databaseMap';
import {
  createReferenceHints,
  isUnconfirmed,
  type ReferenceSource
} from './references/referenceHints';
import { createReferencePeeks, type PeekAnchor } from './references/referencePeeks';

export { isUnconfirmed, type SqlReferenceSource } from './references/referenceHints';
export type { PeekAnchor, ReferencePeek } from './references/referencePeeks';

/** The most rows Open and Find references ask for, as the map's own queries do. */
export const OPENED_SQL_LIMIT = 100;

/** A peeked value back as the text a SQL key binds; `undefined` for one with no text. */
export function sqlKeyText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const v = value as Record<string, unknown>;
    const text = v['$numberLong'] ?? v['$numberDecimal'];
    if (typeof text === 'string') return text;
  }
  return undefined;
}

/** `customers` → `customer`, for "the referenced customer". */
export function singularOf(name: string): string {
  if (name.endsWith('ies')) return `${name.slice(0, -3)}y`;
  if (name.endsWith('ses')) return name.slice(0, -2);
  if (name.endsWith('s') && !name.endsWith('ss')) return name.slice(0, -1);
  return name;
}

/** The collection name goes in the tooltip, never on the button. */
export function findReferencesTitle(hint: RelationshipHint): string {
  return `Open the ${hint.source.collection} whose ${hint.source.path} is this value, in a new tab`;
}

/** A tree path as the map names a field; array indexes are dropped. */
export function referencePath(treePath: string): string {
  return treePath
    .replace(/^doc\[\d+\]/, '')
    .replace(/\.?\[\d+\]/g, '')
    .replace(/^\./, '');
}

/** A reference-like name, matching `nameMatching.ts`'s `ID_SUFFIXES` after a word boundary. */
const SNAKE_REFERENCE_NAME = /_(?:ids?|refs?)$/i;
const CAMEL_REFERENCE_NAME = /[a-z0-9](?:Ids?|IDs?|Refs?)$/;

/** An ObjectId, or a UUID: binary subtype 4, or the legacy subtype 3. */
function isIdValue(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (typeof v['$oid'] === 'string') return true;
  const subType = (v['$binary'] as { subType?: unknown } | undefined)?.subType;
  return subType === '04' || subType === '4' || subType === '03' || subType === '3';
}

/**
 * A value a person may turn into a reference: an ObjectId or UUID anywhere, or a string or integer
 * under a reference-like name. Never `_id`.
 */
export function mayHoldReference(path: string, value: unknown): boolean {
  const leaf = path.split('.').at(-1) ?? '';
  if (leaf === '' || leaf === '_id') return false;
  if (isIdValue(value)) return true;
  const named = SNAKE_REFERENCE_NAME.test(leaf) || CAMEL_REFERENCE_NAME.test(leaf);
  if (!named) return false;
  if (typeof value === 'string') return value.length > 0;
  if (typeof value === 'number') return Number.isInteger(value);
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as Record<string, unknown>)['$numberLong'] === 'string'
  );
}

export function createReferenceLinks(
  ctx: Ctx,
  args: ReferenceSource & {
    tabId: () => string;
    addQueryTab?: (input: {
      connectionId: string;
      dbName: string;
      code: string;
      title: string;
      insertAfterTabId: string;
    }) => void;
  }
) {
  // Add Relationship opens after a read of the map; a tab closed meanwhile opens nothing.
  const modals = modalsWhileLive(ctx);
  const { sql } = args;
  const { references, referencesByCollection, keyValueOf, likely } = createReferenceHints(
    ctx,
    args
  );

  /** A table column whose name and value read as a reference. */
  const mayAddSql = (id: string, value: unknown): boolean => {
    const source = sql?.sources.peek().get(id);
    return !!source && typeof value === 'string' && mayHoldReference(source.column, value);
  };

  /** The result names its collection, so one of its fields can become a relationship. */
  const canAddRelationship = computed(
    () =>
      !!args.connectionId.value &&
      !!args.dbName.value &&
      (sql ? sql.sources.value.size > 0 : !!args.collectionName.value)
  );

  const { peeks, peek, top, at, closeFrom, show } = createReferencePeeks(ctx, args);

  /** A tab on the rows of `end` that hold the value: MongoDB's filter, or a SQL draft. */
  function openQuery(end: RelationshipEnd, value: unknown) {
    const connectionId = args.connectionId.peek();
    const dbName = args.dbName.peek();
    if (!connectionId || !dbName) return;
    if (sql) {
      const values = Array.isArray(value) ? value : [value];
      const draft = values.every((v): v is string => typeof v === 'string')
        ? sql.rowsDraft(end, values)
        : null;
      if (draft) sql.openDraft(draft.title, draft.schema, draft.text);
      return;
    }
    args.addQueryTab?.({
      connectionId,
      dbName,
      title: end.collection,
      code: generateFilterByValueCode(end.collection, end.path, value),
      insertAfterTabId: args.tabId()
    });
  }

  /** The hint Confirm and Not a Reference act on. */
  function unconfirmedAt(path: string): RelationshipHint | undefined {
    const link = references.peek().get(path);
    return link && isUnconfirmed(link) ? link : undefined;
  }

  /** Set a relationship's verdict, as the map's inspector does; `null` clears it. */
  function setVerdict(hint: RelationshipHint, verdict: 'confirmed' | 'dismissed' | null) {
    const connectionId = args.connectionId.peek();
    const dbName = args.dbName.peek();
    if (!connectionId || !dbName) return null;
    return ctx.deps.trpc.databaseMap.setVerdict.mutate({
      connectionId,
      dbName,
      relationshipId: hint.id,
      verdict
    });
  }

  async function confirmHint(hint: RelationshipHint) {
    try {
      const saved = setVerdict(hint, 'confirmed');
      if (!saved) return;
      await saved;
      // An open peek of it is a confirmed one now, before the map's push lands.
      const { sole: _sole, ...rest } = hint;
      const confirmed: RelationshipHint = { ...rest, shown: 'confirmed' };
      peeks.set(peeks.peek().map((p) => (p.hint.id === hint.id ? { ...p, hint: confirmed } : p)));
      ctx.deps.toast.success(`${hint.source.path} now links to ${hint.target.collection}`);
    } catch (error) {
      ctx.deps.toast.error('The reference was not confirmed', {
        detail: errorMessage(error, 'Unknown error')
      });
    }
  }

  async function dismissHint(hint: RelationshipHint) {
    try {
      const saved = setVerdict(hint, 'dismissed');
      if (!saved) return;
      await saved;
      const level = peeks.peek().findIndex((p) => p.hint.id === hint.id);
      if (level >= 0) closeFrom(level);
      ctx.deps.toast.success(
        `${hint.source.path} no longer links to ${hint.target.collection}. The Database Map lists it under Dismissed.`,
        {
          action: {
            label: 'Undo',
            onClick: async () => {
              try {
                await setVerdict(hint, null);
              } catch (error) {
                ctx.deps.toast.error('The reference was not restored', {
                  detail: errorMessage(error, 'Unknown error')
                });
              }
            }
          }
        }
      );
    } catch (error) {
      ctx.deps.toast.error('The reference was not dismissed', {
        detail: errorMessage(error, 'Unknown error')
      });
    }
  }

  return {
    references,
    referencesByCollection,
    /** What a peek names the thing it shows. */
    noun: sql ? ('row' as const) : ('document' as const),
    /** A SQL cell's Add Relationship rule; MongoDB's menu uses `mayHoldReference`. */
    mayAddSql,
    keyValueOf,
    likely,
    canAddRelationship,
    peeks,
    peek,
    /** Confirm the Likely reference at `path`: the verdict the map's inspector sets. */
    async confirmReference(path: string): Promise<void> {
      const hint = unconfirmedAt(path) ?? likely.peek().get(path);
      if (hint) await confirmHint(hint);
    },
    /** The link goes when the map's push lands; its peek closes at once. */
    async dismissReference(path: string): Promise<void> {
      const hint = unconfirmedAt(path);
      if (hint) await dismissHint(hint);
    },
    /** The peek's Confirm: its line goes away, and the peek stays open. */
    async confirmPeeked(level = top()): Promise<void> {
      const current = at(level);
      if (current) await confirmHint(current.hint);
    },
    /** The peek's Not a reference: the peek and every peek above it close. */
    async dismissPeeked(level = top()): Promise<void> {
      const current = at(level);
      if (current) await dismissHint(current.hint);
    },
    /** Add Relationship prefilled; the dialog also lists unscanned tree collections. */
    async addRelationship(path: string): Promise<void> {
      const connectionId = args.connectionId.peek();
      const dbName = args.dbName.peek();
      // A SQL column names its table and column by its ID.
      const sqlSource = sql?.sources.peek().get(path);
      const collection = sql ? sqlSource?.collection : args.collectionName.peek();
      const sourcePath = sqlSource?.column ?? path;
      if (!connectionId || !dbName || !collection) return;
      let collections: { name: string; fields: string[] }[] = [];
      try {
        const map = await ctx.deps.trpc.databaseMap.get.query({ connectionId, dbName });
        collections = map.collections.map((c) => ({
          name: c.name,
          fields: c.fields.map((f) => f.path)
        }));
      } catch {
        // The dialog still lists the connection tree's collections.
      }
      modals.openRegistry('add-relationship', {
        connectionId,
        dbName,
        collections,
        source: { collection, path: sourcePath },
        ...(sql ? { catalog: true } : {})
      });
    },
    /** A result's link: open a tab with Ctrl or Cmd held, else the first peek. */
    followReference(column: string, value: unknown, anchor: PeekAnchor, open: boolean) {
      const hint = references.peek().get(column);
      if (!hint) return;
      if (open) openQuery(hint.target, value);
      else void show(0, hint, value, anchor);
    },
    /** A link inside the peek at `level`: the next peek opens above it, or a tab with Ctrl or Cmd. */
    followInPeek(level: number, path: string, value: unknown, anchor: PeekAnchor, open: boolean) {
      const from = at(level);
      if (!from) return;
      const hint = referencesByCollection.peek().get(from.hint.target.collection)?.get(path);
      if (!hint) return;
      // A SQL key's value is every key column of the peeked row, as text.
      let next = value;
      if (sql) {
        if (from.status !== 'found') return;
        const columns = endColumns(hint.source);
        if (columns.some((column) => from.cut?.includes(column))) return;
        const texts = columns.map((column) => sqlKeyText(from.document[column]));
        if (texts.some((text) => text === undefined)) return;
        next = texts.length === 1 ? texts[0] : texts;
      }
      if (open) openQuery(hint.target, next);
      else void show(level + 1, hint, next, anchor);
    },
    /** Close the peek at `level` and the ones above it; with no level, every peek. */
    closePeek(level = 0) {
      closeFrom(level);
    },
    /** Escape: the top peek only. */
    closeTopPeek() {
      closeFrom(top());
    },
    // Each of these closes every peek, so an answer still in flight finds no peek to land in.
    openPeeked(level = top()) {
      const current = at(level);
      if (!current) return;
      closeFrom(0);
      openQuery(current.hint.target, current.value);
    },
    filterPeekedSource(level = top()) {
      const current = at(level);
      if (!current) return;
      closeFrom(0);
      openQuery(current.hint.source, current.value);
    },
    /** Read the document again, after an error. */
    retryPeek(level = top()) {
      const current = at(level);
      if (current) void show(level, current.hint, current.value, current.anchor);
    },
    /** The found document on the clipboard, as the result views copy a document. */
    copyPeeked(level = top()) {
      const current = at(level);
      if (current?.status !== 'found') return;
      void ctx.deps.clipboard
        .writeText(documentCopyText(current.document))
        .then(() => ctx.deps.toast.success('Document copied'))
        .catch(() => ctx.deps.toast.error('Could not copy to the clipboard'));
    }
  };
}

export type ReferenceLinksApi = ReturnType<typeof createReferenceLinks>;
