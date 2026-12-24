/**
 * The edit snapshots of SQL results for every engine: the session-only store of each read's capture
 * (a restart ends them all). A snapshot lives 30 minutes, with at most 20 snapshots and 32 MiB,
 * oldest first; the apply checks row versions, so the bounds are for memory, not safety. Each row
 * gets an opaque 128-bit token; the client never sees a row version. An uneditable result keeps its
 * refusal here. A committed or unknown write ends its database's snapshots, and an older revision
 * or deleted profile reads as `expired`.
 */
import { randomBytes } from 'node:crypto';
import type {
  SqlEditColumn,
  SqlInsertDescriptor,
  SqlResultEdit,
  SqlResultEditRefusal,
  SqlRowEditRefusal
} from '@shared/providers/sql/sqlEdit';

export const EDIT_SNAPSHOT_TTL_MS = 30 * 60 * 1000;
export const EDIT_SNAPSHOT_MAX = 20;
const EDIT_SNAPSHOT_MAX_BYTES = 32 * 1024 * 1024;

/** Where a snapshot came from: the read's operation and its target. */
export interface EditSnapshotScope {
  operationId: string;
  connectionId: string;
  /** The profile's configuration revision the read ran with. */
  revision: number;
  database: string;
}

/** What the store needs of an engine's capture. */
export interface SqlEditCapture {
  relation: { schema: string; name: string };
  columns: SqlEditColumn[];
  insert: SqlInsertDescriptor;
  canDelete: boolean;
  /** One entry per result row, in row order; the store reads only the count. */
  rows: readonly unknown[];
  /** A row that may not be edited, by its index, and why (ClickHouse). */
  rowRefusals?: ReadonlyMap<number, SqlRowEditRefusal>;
}

export interface EditSnapshot<C extends SqlEditCapture> extends EditSnapshotScope {
  snapshotId: string;
  createdAt: number;
  capture: C;
  /** The row tokens, in the result's row order. */
  tokens: string[];
  /** A token's row index. */
  rowOf: Map<string, number>;
  /** The store's estimate of the snapshot's memory. */
  bytes: number;
}

type Entry<C extends SqlEditCapture> =
  | { kind: 'snapshot'; snapshot: EditSnapshot<C> }
  | { kind: 'refused'; scope: EditSnapshotScope; refusal: SqlResultEditRefusal; createdAt: number };

const newToken = () => randomBytes(16).toString('base64url');

export class SqlEditSnapshots<C extends SqlEditCapture> {
  private readonly entries = new Map<string, Entry<C>>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly sizeOf: (capture: C) => number;

  constructor(options: { sizeOf: (capture: C) => number; ttlMs?: number; now?: () => number }) {
    this.sizeOf = options.sizeOf;
    this.ttlMs = options.ttlMs ?? EDIT_SNAPSHOT_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  /** Keeps a capture as the snapshot of its read; the oldest snapshots go past the limits. */
  put(scope: EditSnapshotScope, capture: C): EditSnapshot<C> {
    const tokens = capture.rows.map(() => newToken());
    const snapshot: EditSnapshot<C> = {
      ...scope,
      snapshotId: newToken(),
      createdAt: this.now(),
      capture,
      tokens,
      rowOf: new Map(tokens.map((token, i) => [token, i])),
      bytes: this.sizeOf(capture)
    };
    this.entries.delete(scope.operationId);
    this.entries.set(scope.operationId, { kind: 'snapshot', snapshot });
    this.prune();
    return snapshot;
  }

  /** Keeps why a read's result cannot be edited. */
  refuse(scope: EditSnapshotScope, refusal: SqlResultEditRefusal): void {
    this.entries.delete(scope.operationId);
    this.entries.set(scope.operationId, { kind: 'refused', scope, refusal, createdAt: this.now() });
    this.prune();
  }

  /** The live snapshot of a read, or undefined. */
  snapshot(operationId: string): EditSnapshot<C> | undefined {
    const entry = this.live(operationId);
    return entry?.kind === 'snapshot' ? entry.snapshot : undefined;
  }

  /**
   * What the client gets for a read's result: the tokens and the column facts, or the refusal.
   * A read with no entry, or one past its time or its profile revision, is `expired`.
   */
  view(operationId: string, currentRevision: number | undefined): SqlResultEdit {
    const entry = this.live(operationId);
    if (!entry) return { editable: false, refusal: 'expired' };
    const scope = entry.kind === 'snapshot' ? entry.snapshot : entry.scope;
    if (currentRevision !== scope.revision) return { editable: false, refusal: 'expired' };
    if (entry.kind === 'refused') return { editable: false, refusal: entry.refusal };
    const { snapshot } = entry;
    const { capture } = snapshot;
    const rowRefusals: Record<string, SqlRowEditRefusal> = {};
    for (const [index, reason] of capture.rowRefusals ?? []) {
      const token = snapshot.tokens[index];
      if (token !== undefined) rowRefusals[token] = reason;
    }
    return {
      editable: true,
      snapshotId: snapshot.snapshotId,
      relation: { schema: capture.relation.schema, name: capture.relation.name },
      columns: capture.columns,
      rowTokens: snapshot.tokens,
      ...(Object.keys(rowRefusals).length > 0 ? { rowRefusals } : {}),
      insert: capture.insert,
      canDelete: capture.canDelete
    };
  }

  /** Ends the snapshots of a database after a committed or unknown write to it. */
  endDatabase(connectionId: string, database: string): void {
    for (const [operationId, entry] of this.entries) {
      const scope = entry.kind === 'snapshot' ? entry.snapshot : entry.scope;
      if (scope.connectionId === connectionId && scope.database === database) {
        this.entries.delete(operationId);
      }
    }
  }

  /**
   * Ends every snapshot of a connection after a committed or unknown write: a ClickHouse statement
   * can name any database, not only the run's.
   */
  endConnection(connectionId: string): void {
    for (const [operationId, entry] of this.entries) {
      const scope = entry.kind === 'snapshot' ? entry.snapshot : entry.scope;
      if (scope.connectionId === connectionId) this.entries.delete(operationId);
    }
  }

  /** Ends one read's snapshot: its tokens were used, or the read was replaced. */
  end(operationId: string): void {
    this.entries.delete(operationId);
  }

  private live(operationId: string): Entry<C> | undefined {
    const entry = this.entries.get(operationId);
    if (!entry) return undefined;
    const createdAt = entry.kind === 'snapshot' ? entry.snapshot.createdAt : entry.createdAt;
    if (this.now() - createdAt > this.ttlMs) {
      this.entries.delete(operationId);
      return undefined;
    }
    return entry;
  }

  /** Drops expired entries, then the oldest snapshots past the count or the memory bound. */
  private prune(): void {
    const now = this.now();
    let count = 0;
    let bytes = 0;
    for (const [operationId, entry] of this.entries) {
      const createdAt = entry.kind === 'snapshot' ? entry.snapshot.createdAt : entry.createdAt;
      if (now - createdAt > this.ttlMs) {
        this.entries.delete(operationId);
        continue;
      }
      if (entry.kind === 'snapshot') {
        count += 1;
        bytes += entry.snapshot.bytes;
      }
    }
    for (const [operationId, entry] of this.entries) {
      if (count <= EDIT_SNAPSHOT_MAX && bytes <= EDIT_SNAPSHOT_MAX_BYTES) break;
      if (entry.kind !== 'snapshot') continue;
      this.entries.delete(operationId);
      count -= 1;
      bytes -= entry.snapshot.bytes;
    }
    // The refusals are small, but they are bounded too.
    let refusals = [...this.entries.values()].filter((entry) => entry.kind === 'refused').length;
    for (const [operationId, entry] of this.entries) {
      if (refusals <= EDIT_SNAPSHOT_MAX * 10) break;
      if (entry.kind !== 'refused') continue;
      this.entries.delete(operationId);
      refusals -= 1;
    }
  }
}
