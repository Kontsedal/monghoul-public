/**
 * The Database Map's hints for one result: which columns or fields hold a reference, and which
 * Likely ones a person can confirm. A SQL result's links go by column ID, and a key of several
 * columns needs all of them.
 */
import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import { databaseMapHintsQuery } from '@renderer/data/queries/databaseMap';
import {
  endColumns,
  type RelationshipEnd,
  type RelationshipHint
} from '@shared/databaseMap/databaseMap';
import type { SqlCell } from '@shared/providers/sql/sqlResult';

/** A SQL result's side of the links. */
export interface SqlReferenceSource {
  /** Column id to its map node and column; `repeated` when the relation is read more than once. */
  sources: ReadSignal<ReadonlyMap<string, { collection: string; column: string; repeated?: true }>>;
  /** A new SQL draft of `text` on the result's database, which runs nothing. */
  openDraft: (title: string, schema: string | null, text: string) => void;
  /** The engine's SQL draft for the rows holding the values, or null. */
  rowsDraft: (
    end: RelationshipEnd,
    values: readonly string[]
  ) => { title: string; schema: string | null; text: string } | null;
}

/** The result the links start from. */
export interface ReferenceSource {
  connectionId: ReadSignal<string | undefined>;
  dbName: ReadSignal<string | undefined>;
  collectionName: ReadSignal<string | undefined>;
  /** A SQL result's sources: the links then follow the PostgreSQL map's keys. */
  sql?: SqlReferenceSource;
}

/** A SQL link's key: the hint, and the result column IDs of its columns in key order. */
type SqlKey = { hint: RelationshipHint; columns: string[] };

/** A sole Likely hint: dashed, with Confirm and Not a Reference. */
export function isUnconfirmed(hint: RelationshipHint): boolean {
  return hint.shown === 'likely';
}

export function createReferenceHints(ctx: Ctx, args: ReferenceSource) {
  const { sql } = args;
  const hintsSub = createQuery(ctx, databaseMapHintsQuery, {
    key: () => [args.connectionId.value ?? '', args.dbName.value ?? ''] as [string, string],
    enabled: () =>
      !!args.connectionId.value &&
      !!args.dbName.value &&
      (sql ? sql.sources.value.size > 0 : !!args.collectionName.value)
  });

  /** Every collection's references, so a peeked document links too. */
  const referencesByCollection = computed<
    ReadonlyMap<string, ReadonlyMap<string, RelationshipHint>>
  >(() => {
    const out = new Map<string, Map<string, RelationshipHint>>();
    for (const hint of hintsSub.data.value?.relationships ?? []) {
      // A Likely hint links only when it is its field's one candidate, as an unconfirmed link.
      if (hint.shown === 'likely' && !hint.sole) continue;
      const fields = out.get(hint.source.collection) ?? new Map<string, RelationshipHint>();
      const held = fields.get(hint.source.path);
      // A Verified or Confirmed hint of the same path wins over an unconfirmed one.
      if (!held || (isUnconfirmed(held) && !isUnconfirmed(hint))) {
        fields.set(hint.source.path, hint);
      }
      out.set(hint.source.collection, fields);
    }
    return out;
  });
  const NONE: ReadonlyMap<string, RelationshipHint> = new Map();

  /** SQL keys by linking column. A multi-column key needs its table read once (no self-join). */
  const sqlKeys = computed<ReadonlyMap<string, SqlKey>>(() => {
    const out = new Map<string, SqlKey>();
    if (!sql) return out;
    const sources = sql.sources.value;
    const idsOf = new Map<string, string[]>();
    const readTwice = new Set<string>();
    for (const [id, source] of sources) {
      const at = `${source.collection}\0${source.column}`;
      const ids = [...(idsOf.get(at) ?? []), id];
      idsOf.set(at, ids);
      if (ids.length > 1 || source.repeated) readTwice.add(source.collection);
    }
    for (const [id, source] of sources) {
      const hint = referencesByCollection.value.get(source.collection)?.get(source.column);
      if (!hint) continue;
      const names = endColumns(hint.source);
      if (names.length > 1 && readTwice.has(source.collection)) continue;
      const columns = names.map((name, i) =>
        i === 0 ? [id] : (idsOf.get(`${source.collection}\0${name}`) ?? [])
      );
      if (columns.some((ids) => ids.length !== 1)) continue;
      out.set(id, { hint, columns: columns.map((ids) => ids[0] as string) });
    }
    return out;
  });

  /** Column path → the reference it holds, for the result's own collection; a SQL column ID. */
  const references = computed<ReadonlyMap<string, RelationshipHint>>(() =>
    sql
      ? new Map([...sqlKeys.value].map(([id, key]) => [id, key.hint]))
      : (referencesByCollection.value.get(args.collectionName.value ?? '') ?? NONE)
  );

  /** The row's key column texts; `undefined` when one is NULL or cut. */
  const keyValueOf = computed(() => {
    const keys = sqlKeys.value;
    return (columnId: string, cellOf: (id: string) => SqlCell | undefined) => {
      const key = keys.get(columnId);
      if (!key) return undefined;
      const texts: string[] = [];
      for (const id of key.columns) {
        const cell = cellOf(id);
        if (typeof cell !== 'string') return undefined;
        texts.push(cell);
      }
      return texts.length === 1 ? texts[0] : texts;
    };
  });

  /** Likely references a person can confirm; only a sole one links. */
  const likely = computed<ReadonlyMap<string, RelationshipHint>>(() => {
    const collection = args.collectionName.value;
    const linked = references.value;
    const confirmedAt = (key: string) => {
      const link = linked.get(key);
      return !!link && !isUnconfirmed(link);
    };
    const out = new Map<string, RelationshipHint>();
    if (sql) {
      // A SQL column by its ID: the Likely line that starts at its table and column.
      const hints = hintsSub.data.value?.relationships ?? [];
      for (const [id, source] of sql.sources.value) {
        if (confirmedAt(id)) continue;
        // The unconfirmed link itself, and not another Likely line that starts at the column.
        const link = linked.get(id);
        if (link) {
          out.set(id, link);
          continue;
        }
        const hint = hints.find(
          (h) =>
            h.shown === 'likely' &&
            h.source.collection === source.collection &&
            h.source.path === source.column
        );
        if (hint) out.set(id, hint);
      }
      return out;
    }
    for (const hint of hintsSub.data.value?.relationships ?? []) {
      if (hint.shown !== 'likely' || hint.source.collection !== collection) continue;
      if (confirmedAt(hint.source.path) || out.has(hint.source.path)) continue;
      out.set(hint.source.path, hint);
    }
    return out;
  });

  return { references, referencesByCollection, keyValueOf, likely };
}
