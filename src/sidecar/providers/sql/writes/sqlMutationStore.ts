/**
 * The claim store of grid batches for every SQL engine: one preview a tab, 60 s, single use, one
 * claim a preview. The claim moves the batch out of the tab, so a second apply or window finds it
 * gone; the same operation ID answers its own run, another gets `MUTATION_CONSUMED`. A claim needs
 * the read's snapshot live, and no prepare of a snapshot is taken while its apply runs, so a second
 * preview of one read can never apply after the first committed (inserts included, which have no
 * row version).
 */
import { randomBytes } from 'node:crypto';
import type { PgMutationInput } from '@shared/providers/postgresql/postgresqlEdit';
import {
  EDIT_INPUT_INVALID,
  EDIT_SNAPSHOT_EXPIRED,
  MUTATION_CONSUMED,
  PREVIEW_EXPIRED
} from '@shared/providers/providerErrors';
import { MutationError, SNAPSHOT_EXPIRED_TEXT } from '../../providerUnavailable';

export const PREVIEW_EXPIRED_TEXT = 'The review expired. Review the changes again.';
const MUTATION_CONSUMED_TEXT =
  'These changes were already applied or are being applied. See their outcome before you edit again.';
const DIGEST_MISMATCH_TEXT = 'The changes are not the ones reviewed. Review them again.';
const APPLY_RUNNING_TEXT =
  'These changes are being applied now. See their outcome before you review again.';

/** The claims the store keeps known after their apply, to answer a retry. */
const CLAIMS_KEPT = 500;

/** A preview an apply claimed: its operation, and what a retry must name again. */
export interface MutationClaim {
  previewId: string;
  tabId: string;
  operationId: string;
  connectionId: string;
  database: string;
  digest: string;
  snapshotId: string;
  /** The profile's configuration revision of the read: the apply runs on it or not at all. */
  revision: number;
}

/** What the store needs of every engine's prepared batch. */
export interface StoredMutationBatch {
  previewId: string;
  tabId: string;
  /** The read whose result the changes edit. */
  operationId: string;
  snapshotId: string;
  connectionId: string;
  /** The profile's configuration revision of the read. */
  revision: number;
  database: string;
  digest: string;
  expiresAt: number;
}

/** What every engine's prepare takes. */
export interface SqlPrepareRequest {
  tabId: string;
  /** The read whose result the changes edit. */
  operationId: string;
  connectionId: string;
  /** The profile's configuration revision now. */
  revision: number | null;
  input: PgMutationInput;
  signal?: AbortSignal;
}

export interface SqlMutationStoreOptions {
  /** The live snapshot ID of a read, or undefined when its snapshot ended. */
  snapshotIdOf(operationId: string): string | undefined;
  now?: () => number;
}

export class SqlMutationStore<B extends StoredMutationBatch> {
  protected readonly now: () => number;
  readonly #snapshotIdOf: (operationId: string) => string | undefined;
  /** The one prepared batch of each tab. */
  readonly #prepared = new Map<string, B>();
  /** The batches an apply claimed and still runs, by preview ID. */
  readonly #claimed = new Map<string, B>();
  /** Every claim, by preview ID, the oldest first; bounded. */
  readonly #claims = new Map<string, MutationClaim>();
  /** The snapshots an apply runs on now: no prepare of them is taken. */
  readonly #applying = new Set<string>();
  /** The tabs' pending grid changes, as their windows report them (`setPending`). */
  readonly #pending = new Map<string, number>();

  constructor(options: SqlMutationStoreOptions) {
    this.#snapshotIdOf = options.snapshotIdOf;
    this.now = options.now ?? Date.now;
  }

  /**
   * The start of a prepare: a newer prepare of the tab replaces the older one, whatever this one
   * answers. A snapshot an apply runs on now takes no prepare.
   */
  protected beginPrepare(tabId: string, snapshotId?: string): void {
    this.#prepared.delete(tabId);
    if (snapshotId !== undefined && this.#applying.has(snapshotId)) {
      throw new MutationError(MUTATION_CONSUMED, APPLY_RUNNING_TEXT);
    }
  }

  /** A new preview's single-use ID: 128 random bits. */
  protected newPreviewId(): string {
    return randomBytes(16).toString('base64url');
  }

  /** Keeps a prepared batch as its tab's one preview. */
  protected keep(batch: B): void {
    this.#prepared.set(batch.tabId, batch);
  }

  /** The tab's live prepared batch of `previewId`, or undefined (expired, replaced, discarded). */
  prepared(tabId: string, previewId: string): B | undefined {
    const prepared = this.#prepared.get(tabId);
    if (!prepared || prepared.previewId !== previewId) return undefined;
    if (this.now() > prepared.expiresAt) {
      this.#prepared.delete(tabId);
      return undefined;
    }
    return prepared;
  }

  /**
   * Forgets the tab's prepared batch: Discard, a closed tab, or an apply that claimed it. With a
   * `previewId`, only that preview: a late discard of an older review never ends a newer one.
   */
  discard(tabId: string, previewId?: string): void {
    if (previewId !== undefined && this.#prepared.get(tabId)?.previewId !== previewId) return;
    this.#prepared.delete(tabId);
  }

  /**
   * The tab's grid draft as its window reports it: how many changes are pending.
   * An assistant's tool that would close or move the tab refuses while it is above
   * 0, because the window drops the draft with the tab. In memory: a restart ends every draft.
   */
  setPending(tabId: string, count: number): void {
    if (count > 0) this.#pending.set(tabId, count);
    else this.#pending.delete(tabId);
  }

  pendingCount(tabId: string): number {
    return this.#pending.get(tabId) ?? 0;
  }

  /**
   * Claims the tab's preview for an apply under `operationId`, once. `retry`: the same
   * operation claimed it before, so the caller answers that run. A preview another operation
   * claimed is `MUTATION_CONSUMED`; one past its time, replaced or discarded is
   * `PREVIEW_EXPIRED`; another digest than the preview's is `EDIT_INPUT_INVALID`.
   */
  claim(
    tabId: string,
    previewId: string,
    operationId: string,
    digest: string
  ): { kind: 'claimed'; batch: B } | { kind: 'retry'; claim: MutationClaim } {
    const known = this.#claims.get(previewId);
    if (known) {
      if (known.tabId === tabId && known.operationId === operationId && known.digest === digest) {
        return { kind: 'retry', claim: known };
      }
      throw new MutationError(MUTATION_CONSUMED, MUTATION_CONSUMED_TEXT);
    }
    const batch = this.prepared(tabId, previewId);
    if (!batch) throw new MutationError(PREVIEW_EXPIRED, PREVIEW_EXPIRED_TEXT);
    if (batch.digest !== digest) throw new MutationError(EDIT_INPUT_INVALID, DIGEST_MISMATCH_TEXT);
    // The read's tokens must still be live: a commit, a write in the database or a rerun ended
    // them, and an insert would run again with nothing to stop it.
    if (this.#snapshotIdOf(batch.operationId) !== batch.snapshotId) {
      this.#prepared.delete(tabId);
      throw new MutationError(EDIT_SNAPSHOT_EXPIRED, SNAPSHOT_EXPIRED_TEXT);
    }
    if (this.#applying.has(batch.snapshotId)) {
      throw new MutationError(MUTATION_CONSUMED, APPLY_RUNNING_TEXT);
    }
    this.#prepared.delete(tabId);
    this.#claimed.set(previewId, batch);
    this.#applying.add(batch.snapshotId);
    this.#claims.set(previewId, {
      previewId,
      tabId,
      operationId,
      connectionId: batch.connectionId,
      database: batch.database,
      digest,
      snapshotId: batch.snapshotId,
      revision: batch.revision
    });
    for (const old of this.#claims.keys()) {
      if (this.#claims.size <= CLAIMS_KEPT) break;
      this.#claims.delete(old);
    }
    return { kind: 'claimed', batch };
  }

  /** The batch an apply claimed and runs now, or undefined. */
  claimed(previewId: string): B | undefined {
    return this.#claimed.get(previewId);
  }

  /**
   * The apply of a claimed batch ended: its statements go. Its claim stays known, unless nothing
   * ran (`ran` false: the run was refused before it registered), so a new review can follow.
   */
  release(previewId: string, ran = true): void {
    const batch = this.#claimed.get(previewId);
    if (batch) this.#applying.delete(batch.snapshotId);
    this.#claimed.delete(previewId);
    if (!ran) this.#claims.delete(previewId);
  }
}
