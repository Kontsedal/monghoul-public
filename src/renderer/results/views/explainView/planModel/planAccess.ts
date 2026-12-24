import type { PlanFinding } from '@shared/providers/plan/planFindings';
import type { PlanEngine, PlanNode } from '@shared/providers/plan/planModel';
import { countText } from './planFormat';
import { familyOf, isGroupId } from './planGroups';
import { shareOf } from './planTable';

/**
 * How the plan reads its data: one entry per read of a table, in plan order, for the access line
 * ("an index, which one, or a full scan"). A chip must never lie, so only a read operator
 * (`CLASSES`) makes one: a relation on a step alone makes none (ModifyTable reads nothing), and an
 * unclassed operator makes none rather than "Full scan". A read's index steps join it through its
 * own chain only (MongoDB's FETCH over an OR of IXSCANs, PostgreSQL's Bitmap Heap Scan over its
 * BitmapOr). Two reads of one table in two subqueries stay two; partitions of one table read one
 * way are one entry.
 */
export type AccessMethod = 'index' | 'full' | 'lookup' | 'pruned';

/**
 * An operator's part in a read: a `read` or a `lookup` reads a table, a `chain` step carries the
 * reads under it (FETCH, OR, BitmapOr), a `part` names an index of the read above it (Bitmap Index
 * Scan), `none` reads nothing, and `unknown` makes no chip.
 */
export type AccessClass = 'read' | 'lookup' | 'part' | 'chain' | 'none' | 'unknown';

export interface PlanAccess {
  /** The step a click selects: the read, or the costliest partition's read. */
  id: string;
  /** Every step of the read, for the findings that name one of them. */
  ids: string[];
  /** The engine's word: `IXSCAN`, `Bitmap Heap Scan`, `ReadFromMergeTree`. */
  word: string;
  method: AccessMethod;
  /** The plain words of the method: `Index scan`, `Full scan`, `Lookup`. */
  plain: string;
  /** The table, or the parent table of partitions. */
  relation?: string;
  /** The partitions this entry reads, when it reads more than one of one table. */
  partitions?: number;
  /**
   * The index in words: `region_1`, `a_1 or b_1`, `a_1 or 2 more`, `events_kind_idx`. A ClickHouse
   * read's indexes go to the tooltip only: the chip says its granules.
   */
  index?: string;
  /** A ClickHouse read that pruned: the granules it read, `130 of 1,952 granules`. */
  granules?: string;
  /** A warning on a step of the read, a direct index read, or a note on a full scan. */
  tone?: 'good' | 'bad' | 'note';
  /** The title of the finding that gives a bad or a note tone, for the chip's tooltip. */
  finding?: string;
  /** The good signs the chip says, as `ruleId|nodeId`: the verdict line drops them. */
  says: string[];
}

const none = (kinds: readonly string[]): Record<string, AccessClass> =>
  Object.fromEntries(kinds.map((kind) => [kind, 'none' as const]));

/** The read operators, the steps of their chains and the operators that read no table. */
const CLASSES: Record<PlanEngine, Record<string, AccessClass>> = {
  postgresql: {
    'Seq Scan': 'read',
    'Index Scan': 'read',
    'Index Only Scan': 'read',
    'Bitmap Heap Scan': 'read',
    'Bitmap Index Scan': 'part',
    BitmapAnd: 'chain',
    BitmapOr: 'chain',
    ...none([
      'Aggregate',
      'Append',
      'CTE Scan',
      'Function Scan',
      'Gather',
      'Gather Merge',
      'Group',
      'Hash',
      'Hash Join',
      'Incremental Sort',
      'Limit',
      'LockRows',
      'Materialize',
      'Memoize',
      'Merge Append',
      'Merge Join',
      'ModifyTable',
      'Nested Loop',
      'ProjectSet',
      'Recursive Union',
      'Result',
      'SetOp',
      'Sort',
      'Subquery Scan',
      'Unique',
      'Values Scan',
      'WindowAgg',
      'WorkTable Scan'
    ])
  },
  mongodb: {
    COLLSCAN: 'read',
    IXSCAN: 'read',
    IDHACK: 'read',
    EXPRESS_IXSCAN: 'read',
    EXPRESS_CLUSTERED_IXSCAN: 'read',
    CLUSTERED_IXSCAN: 'read',
    COUNT_SCAN: 'read',
    DISTINCT_SCAN: 'read',
    GEO_NEAR_2D: 'read',
    GEO_NEAR_2DSPHERE: 'read',
    TEXT_MATCH: 'read',
    EQ_LOOKUP: 'lookup',
    EQ_LOOKUP_UNWIND: 'lookup',
    $lookup: 'lookup',
    FETCH: 'chain',
    OR: 'chain',
    SORT_MERGE: 'chain',
    AND_HASH: 'chain',
    AND_SORTED: 'chain',
    ...none([
      'BATCHED_DELETE',
      'COUNT',
      'DELETE',
      'GROUP',
      'LIMIT',
      'Pipeline',
      'PROJECTION_COVERED',
      'PROJECTION_DEFAULT',
      'PROJECTION_SIMPLE',
      'SHARD_MERGE',
      'SHARDING_FILTER',
      'SINGLE_SHARD',
      'SKIP',
      'SORT',
      'SORT_KEY_GENERATOR',
      'SUBPLAN',
      'UPDATE'
    ])
  },
  sqlite: { SCAN: 'read', SEARCH: 'read' },
  clickhouse: {
    ReadFromMergeTree: 'read',
    LazilyReadFromMergeTree: 'read',
    ...none([
      'Aggregating',
      'CreatingSets',
      'Distinct',
      'Expression',
      'Filter',
      'Join',
      'JoinLazyColumnsStep',
      'Limit',
      'MergingAggregated',
      'MergingSorted',
      'Offset',
      'ReadFromSystemNumbers',
      'ReadFromSystemOne',
      'Sorting',
      'Union'
    ])
  }
};

/**
 * An operator's class for the access line. MongoDB's aggregate stages other than `$lookup`, a
 * shard's row and a `$facet` branch's name read no table; SQLite's other lines (USE TEMP B-TREE,
 * CO-ROUTINE, a subquery) read no table.
 */
export function accessClassOf(engine: PlanEngine, kind: string): AccessClass {
  const known = CLASSES[engine][kind];
  if (known) return known;
  if (
    engine === 'mongodb' &&
    (kind.startsWith('$') || kind.startsWith('Shard ') || /^[a-z]/.test(kind))
  ) {
    return 'none';
  }
  if (engine === 'sqlite') return 'none';
  return 'unknown';
}

/** The tables whose reads the access line shows before "+N more". */
export const ACCESS_TABLES = 3;

/** The reads of the first `ACCESS_TABLES` tables: a self-join's two reads count one table. */
export function accessShown(access: readonly PlanAccess[]): PlanAccess[] {
  const tables = new Set<string>();
  return access.filter((a) => {
    const table = a.relation ?? a.id;
    if (!tables.has(table) && tables.size >= ACCESS_TABLES) return false;
    tables.add(table);
    return true;
  });
}

const PLAIN: Record<AccessMethod, string> = {
  index: 'Index scan',
  full: 'Full scan',
  lookup: 'Lookup',
  pruned: 'Pruned read'
};

/** MongoDB's reads by `_id` that name no index: the `_id_` index serves them. */
const ID_READS = new Set(['IDHACK', 'EXPRESS_IXSCAN', 'EXPRESS_CLUSTERED_IXSCAN']);

/** The good signs that say "the plan reads through this index": the chip says them. */
const SAID_BY_CHIP = new Set(['pg.uses-index', 'mg.index-used']);

/** The index a step reads through, in the engine's words, or undefined. */
function indexOf(node: PlanNode): string | undefined {
  // SQLite's SCAN reads the whole table or the whole index: a full scan, never a seek.
  if (node.kind === 'SCAN') return undefined;
  if (node.index) return node.index;
  if (ID_READS.has(node.kind)) return '_id_';
  // SQLite: `USING INTEGER PRIMARY KEY (rowid=?)`, `automatic covering index (region=?)`.
  const access = node.access?.replace(/\s*\(.*\)\s*$/, '').replace(/^USING\s+/i, '');
  if (node.kind === 'SEARCH' && access && /index|key/i.test(access)) {
    return access;
  }
  // ClickHouse: the indexes that left granules out, by the read's own evidence.
  const pruned = (node.pruning ?? []).filter((p) => p.to < p.from).map((p) => p.index);
  if (pruned.length > 0) return pruned.join(', ');
  // A $lookup names the indexes it used.
  const used = node.extras.find((e) => e.label === 'indexesUsed')?.value;
  if (typeof used === 'string' && used !== '' && used !== 'none') return used;
  return undefined;
}

/** Index names in words: one, `a_1 or b_1`, or `a_1 or 2 more`. */
function indexWords(indexes: readonly string[]): string | undefined {
  if (indexes.length === 0) return undefined;
  if (indexes.length <= 2) return indexes.join(' or ');
  return `${indexes[0]} or ${indexes.length - 1} more`;
}

/** The family of an index of a partition: `events_p01_kind_idx` to `events_kind_idx`. */
const indexFamilyOf = (index: string) => index.replace(/_p?\d+(?=_|$)/gi, '');

interface Read {
  head: string;
  ids: string[];
  /** The reads in the chain, in plan order. */
  reads: PlanNode[];
  indexes: string[];
}

/** The reads of the plan's trees, by the head of each chain, in plan order. */
function readsOf(roots: readonly PlanNode[], engine: PlanEngine): Read[] {
  const byHead = new Map<string, Read>();
  const order: Read[] = [];
  const classOf = (node: PlanNode): AccessClass =>
    isGroupId(node.id) ? 'none' : accessClassOf(engine, node.kind);
  const entry = (head: PlanNode): Read => {
    let read = byHead.get(head.id);
    if (!read) {
      read = { head: head.id, ids: [], reads: [], indexes: [] };
      byHead.set(head.id, read);
      order.push(read);
    }
    return read;
  };
  const walk = (node: PlanNode, path: readonly PlanNode[]) => {
    const cls = classOf(node);
    if (cls === 'read' || cls === 'lookup' || cls === 'part') {
      // The chain above: the steps of class chain (and part, for a bitmap) up to the first other.
      const chain: PlanNode[] = [];
      for (let k = path.length - 1; k >= 0; k--) {
        const up = path[k] as PlanNode;
        const upClass = classOf(up);
        if (upClass === 'chain' || (cls === 'part' && upClass === 'part')) chain.push(up);
        else {
          if (cls === 'part' && upClass === 'read') chain.push(up);
          break;
        }
      }
      const top = cls === 'part' ? chain[chain.length - 1] : (chain[chain.length - 1] ?? node);
      // An index part with no read above it names no table.
      if (top && (cls !== 'part' || classOf(top) === 'read')) {
        const read = entry(top);
        for (const id of [...chain.map((n) => n.id), node.id]) {
          if (!read.ids.includes(id)) read.ids.push(id);
        }
        if (cls !== 'part') read.reads.push(node);
        if (cls === 'part' && !read.reads.includes(top)) read.reads.unshift(top);
        const index = indexOf(node);
        if (index && !read.indexes.includes(index)) read.indexes.push(index);
      }
    }
    for (const child of node.children) walk(child, [...path, node]);
  };
  for (const root of roots) walk(root, []);
  return order.filter((read) => read.reads.length > 0);
}

/** A read as an entry, before the partitions of a table join. */
function accessOfRead(read: Read): Omit<PlanAccess, 'tone' | 'finding' | 'says' | 'plain'> {
  const lookup = read.reads.find(
    (n) => n.kind === 'EQ_LOOKUP' || n.kind === 'EQ_LOOKUP_UNWIND' || n.kind === '$lookup'
  );
  const indexed = read.reads.find((n) => indexOf(n) !== undefined);
  const shown = lookup ?? indexed ?? (read.reads[0] as PlanNode);
  // ClickHouse's granule pruning is no index scan: a read that left granules
  // out is a pruned read with the granules it read; one that left none out is a full scan.
  const granules = shown.pruning?.length ? shown.metrics.granules : undefined;
  const pruned = granules !== undefined && read.indexes.length > 0;
  const method: AccessMethod = lookup
    ? 'lookup'
    : pruned
      ? 'pruned'
      : read.indexes.length > 0
        ? 'index'
        : 'full';
  // A SQLite SCAN through an index reads that index whole: the chip names it in the index's place,
  // with no green, because nothing was sought. `sq.full-scan` skips this step too.
  const scanned =
    shown.kind === 'SCAN' && shown.index
      ? `${/covering/i.test(shown.access ?? '') ? 'covering index' : 'index'} ${shown.index}`
      : undefined;
  const index = scanned ?? indexWords(read.indexes);
  return {
    id: shown.id,
    ids: read.ids,
    word: shown.kind,
    method,
    ...(shown.relation !== undefined ? { relation: shown.relation } : {}),
    ...(index ? { index } : {}),
    ...(pruned && granules
      ? { granules: `${countText(granules.selected)} of ${countText(granules.total)} granules` }
      : {})
  };
}

type Draft = Omit<PlanAccess, 'tone' | 'finding' | 'says' | 'plain'> & { indexes: string[] };

/**
 * The partitions of one table that one method reads join into one entry: its
 * parent table, how many partitions, the index family when the indexes differ by the partition
 * only, else "N indexes", and the costliest partition to select. Two reads of one table that is
 * no partition, such as a self-join's, stay two.
 */
function joinPartitions(drafts: readonly Draft[], shares: ReadonlyMap<string, number>): Draft[] {
  const out: Draft[] = [];
  const joined = new Map<string, { draft: Draft; relations: Set<string>; best: number }>();
  for (const draft of drafts) {
    const relation = draft.relation;
    const family = relation === undefined ? undefined : familyOf(relation);
    if (relation === undefined || family === undefined || family === relation) {
      out.push(draft);
      continue;
    }
    const key = `${draft.method}|${family}`;
    const share = shares.get(draft.id) ?? 0;
    const at = joined.get(key);
    if (!at) {
      const copy: Draft = { ...draft, ids: [...draft.ids], indexes: [...draft.indexes] };
      joined.set(key, { draft: copy, relations: new Set([relation]), best: share });
      out.push(copy);
      continue;
    }
    at.relations.add(relation);
    for (const id of draft.ids) at.draft.ids.push(id);
    for (const index of draft.indexes)
      if (!at.draft.indexes.includes(index)) at.draft.indexes.push(index);
    if (share > at.best) {
      at.best = share;
      at.draft.id = draft.id;
    }
  }
  for (const { draft, relations } of joined.values()) {
    if (relations.size < 2) continue;
    draft.relation = familyOf(draft.relation as string);
    draft.partitions = relations.size;
    const families = new Set(draft.indexes.map(indexFamilyOf));
    const family = [...families][0];
    if (families.size === 1 && family !== undefined) draft.index = family;
    else if (draft.indexes.length > 1) draft.index = `${draft.indexes.length} indexes`;
  }
  return out;
}

/**
 * The reads of a plan, in plan order. `roots` are the plan's roots as
 * the view shows them; a group row stands for its members.
 */
export function accessOf(
  roots: PlanNode | readonly PlanNode[],
  findings: readonly PlanFinding[],
  engine: PlanEngine
): PlanAccess[] {
  const trees = Array.isArray(roots) ? (roots as readonly PlanNode[]) : [roots as PlanNode];
  const reads = readsOf(trees, engine);
  const shares = new Map(
    reads.flatMap((read) => read.reads.map((n) => [n.id, shareOf(n) ?? 0] as const))
  );
  const drafts: Draft[] = reads.map((read) => ({ ...accessOfRead(read), indexes: read.indexes }));
  return joinPartitions(drafts, shares).map(({ indexes: _indexes, ...access }) => {
    const named = findings.filter((f) => f.nodeId !== undefined && access.ids.includes(f.nodeId));
    const warning = named.find((f) => f.type === 'warning');
    const note = named.find((f) => f.type === 'info');
    // The same kind of read has the same tone: every direct index read no warning names is green,
    // and a good sign is not needed for it. A lookup through an index says the
    // index but is never green.
    const indexed = access.method === 'index' || (access.method === 'lookup' && access.index);
    const green = access.method === 'index';
    const tone = warning ? 'bad' : green ? 'good' : note ? 'note' : undefined;
    const lead = warning ?? (green ? undefined : note);
    const says = indexed
      ? named
          .filter((f) => f.type === 'success' && SAID_BY_CHIP.has(f.ruleId))
          .map((f) => `${f.ruleId}|${f.nodeId}`)
      : [];
    return {
      ...access,
      plain: PLAIN[access.method],
      ...(tone ? { tone } : {}),
      ...(lead ? { finding: lead.title } : {}),
      says
    };
  });
}

/** The good signs the access line says, as `ruleId|nodeId`: the verdict line drops them. */
export function accessCovered(access: readonly PlanAccess[]): Set<string> {
  return new Set(access.flatMap((a) => a.says));
}
