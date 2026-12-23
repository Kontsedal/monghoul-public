import { nanoid } from 'nanoid';
import {
  InvalidOperationIdError,
  OperationExpiredError,
  ProviderBusyError,
  RequestConflictError
} from '../providerUnavailable';

/**
 * The operation identities of one runtime generation. Every run reserves its id with a digest
 * first, so a reused id finds its own run or outcome and never runs twice; another digest is
 * REQUEST_CONFLICT. Identities are capped (10,000 or 16 MiB) and never evicted: a full registry
 * rotates when idle, else refuses with PROVIDER_BUSY. Kept outcomes are capped at 5 minutes, 100
 * and 32 MiB. Server ids carry the generation, so an earlier process's id is refused.
 */

/** The part of a client's operation ID after its generation. */
const CLIENT_ID_PART = /^[A-Za-z0-9_-]{1,64}$/;
/** A generation as `nanoid(10)` makes it. */
const GENERATION = /^[A-Za-z0-9_-]{10}$/;

const IDENTITY_LIMIT = 10_000;
const IDENTITY_BYTES_LIMIT = 16 * 1024 * 1024;
const KEPT_OUTCOME_MS = 5 * 60 * 1000;
const KEPT_OUTCOME_LIMIT = 100;
const KEPT_OUTCOME_BYTES_LIMIT = 32 * 1024 * 1024;

/** A rough fixed cost of one identity beyond its strings: the map entry and its fields. */
const IDENTITY_OVERHEAD_BYTES = 96;

/**
 * `pending`: a review reserved the id and waits; both pending and active block eviction and
 * rotation.
 */
type EntryState = 'pending' | 'active' | 'settled';

interface Entry<T> {
  digest: string;
  /**
   * The fingerprint of what a client submitted for review, for a review a client named.
   * Empty for every other entry. A retry of the same submission finds its review.
   */
  submission: string;
  state: EntryState;
  /** The running work, while active. */
  running?: Promise<T>;
  /** A settled run's outcome. `evictFirst`: another place, such as the tab row, still holds it. */
  kept?: { outcome: T; bytes: number; settledAt: number; evictFirst: boolean };
  identityBytes: number;
}

export type Admission<T> =
  { kind: 'new' } | { kind: 'running'; promise: Promise<T> } | { kind: 'settled'; outcome: T };

export interface OperationRegistryOptions {
  /** The clock; tests pass their own. */
  now?: () => number;
  /** Measures a kept outcome; the default is its UTF-8 JSON length. */
  sizeOf?: (outcome: unknown) => number;
  limits?: Partial<{
    identities: number;
    identityBytes: number;
    keptMs: number;
    kept: number;
    keptBytes: number;
  }>;
}

export class OperationRegistry<T> {
  /** The current generation; the prefix of every ID it makes. A rotation replaces it. */
  generation: string;
  private readonly entries = new Map<string, Entry<T>>();
  /** Kept outcomes in the order they settled: the eviction order. */
  private readonly keptOrder: string[] = [];
  private identityBytes = 0;
  private keptBytes = 0;
  private rotations = 0;
  private readonly now: () => number;
  private readonly sizeOf: (outcome: unknown) => number;
  private readonly limits: Required<NonNullable<OperationRegistryOptions['limits']>>;

  constructor(options: OperationRegistryOptions = {}) {
    // nanoid's alphabet has no dot, so the first dot of an ID ends its generation.
    this.generation = nanoid(10);
    this.now = options.now ?? Date.now;
    this.sizeOf = options.sizeOf ?? estimateHeapBytes;
    this.limits = {
      identities: options.limits?.identities ?? IDENTITY_LIMIT,
      identityBytes: options.limits?.identityBytes ?? IDENTITY_BYTES_LIMIT,
      keptMs: options.limits?.keptMs ?? KEPT_OUTCOME_MS,
      kept: options.limits?.kept ?? KEPT_OUTCOME_LIMIT,
      keptBytes: options.limits?.keptBytes ?? KEPT_OUTCOME_BYTES_LIMIT
    };
  }

  /** A new operation ID of this generation. */
  newOperationId(): string {
    return `${this.generation}.${nanoid()}`;
  }

  /**
   * An id for a gated non-query MCP call; `~` is in no client id's form, so no client can choose
   * it.
   */
  newToolOperationId(): string {
    return `${this.generation}~${nanoid()}`;
  }

  /**
   * Admit an id before anything runs; throws for a conflict, stale generation, expiry or full
   * registry.
   */
  admit(operationId: string, digest: string, options: { claim?: boolean } = {}): Admission<T> {
    this.refuseOtherGeneration(operationId);
    this.evictExpired();
    const known = this.entries.get(operationId);
    if (known?.state === 'pending') {
      // Only the claim of its review takes a reserved ID: any other run
      // under a waiting review's ID would run beside it, and the claim would then fail.
      if (!options.claim) throw new RequestConflictError(operationId);
      // The claim of a query review: the ID was reserved when the review was requested, and the
      // run takes it now, with the digest of what it runs.
      known.state = 'active';
      known.digest = digest;
      return { kind: 'new' };
    }
    if (known) {
      // A review that was refused never ran: its ID is spent, whatever the digest.
      if (known.state === 'settled' && known.digest === '') {
        throw new OperationExpiredError(operationId);
      }
      if (known.digest !== digest) throw new RequestConflictError(operationId);
      if (known.state === 'active' && known.running) {
        return { kind: 'running', promise: known.running };
      }
      if (known.kept) return { kind: 'settled', outcome: known.kept.outcome };
      throw new OperationExpiredError(operationId);
    }
    this.reserve(operationId, digest, 'active');
    return { kind: 'new' };
  }

  /**
   * Reserve an id for a review waiting for the user. `admit` takes it at the claim, `release` gives
   * it up. Another submission is REQUEST_CONFLICT; the same one of a refused review is expired.
   */
  reserveReview(operationId: string, submission = ''): 'reserved' | 'existing' {
    this.refuseOtherGeneration(operationId);
    const known = this.entries.get(operationId);
    if (known) {
      if (submission === '' || known.submission !== submission) {
        throw new RequestConflictError(operationId);
      }
      if (known.state === 'settled' && known.digest === '') {
        throw new OperationExpiredError(operationId);
      }
      return 'existing';
    }
    this.reserve(operationId, '', 'pending', submission);
    return 'reserved';
  }

  /** A client id is this generation, a dot, and 1-64 of `[A-Za-z0-9_-]`. */
  checkClientId(operationId: string): void {
    const dot = operationId.indexOf('.');
    // The generation is nanoid's 10 characters: any other prefix is not an ID, and
    // an expired error would repeat it whole.
    if (
      dot <= 0 ||
      !GENERATION.test(operationId.slice(0, dot)) ||
      !CLIENT_ID_PART.test(operationId.slice(dot + 1))
    ) {
      throw new InvalidOperationIdError();
    }
    this.refuseOtherGeneration(operationId);
  }

  /** A refused or expired review: its ID stays a tombstone and can never run. */
  release(operationId: string): void {
    const entry = this.entries.get(operationId);
    if (entry?.state === 'pending') entry.state = 'settled';
  }

  private refuseOtherGeneration(operationId: string): void {
    const dot = operationId.indexOf('.');
    if (dot > 0 && operationId.slice(0, dot) !== this.generation) {
      throw new OperationExpiredError(operationId);
    }
  }

  private reserve(operationId: string, digest: string, state: EntryState, submission = ''): void {
    const identityBytes =
      IDENTITY_OVERHEAD_BYTES + 2 * (operationId.length + 64 + submission.length);
    if (this.isFull(identityBytes)) {
      // A full registry with no work starts a new generation, so a long session keeps running
      // past 10,000 runs.
      if (!this.rotate()) throw new ProviderBusyError();
    }
    this.entries.set(operationId, { digest, state, identityBytes, submission });
    this.identityBytes += identityBytes;
  }

  /** Drop a settled id with no outcome, such as an import batch; its receipt answers a repeat. */
  forget(operationId: string): void {
    const entry = this.entries.get(operationId);
    if (entry?.state !== 'settled' || entry.kept) return;
    this.entries.delete(operationId);
    this.identityBytes -= entry.identityBytes;
  }

  /** Attach the running work of an admitted ID, so a duplicate can await it. */
  attach(operationId: string, running: Promise<T>): void {
    const entry = this.entries.get(operationId);
    if (entry && entry.state === 'active') entry.running = running;
  }

  /**
   * Settle an admitted ID. `keep` keeps the outcome for a later lookup (every completed run); the
   * identity stays either way, as a tombstone.
   */
  settle(operationId: string, outcome: T, keep: boolean, evictFirst = false): void {
    const entry = this.entries.get(operationId);
    if (!entry || entry.state === 'settled') return;
    entry.state = 'settled';
    delete entry.running;
    if (!keep) return;
    const bytes = this.sizeOf(outcome);
    // An outcome over the whole budget is never kept; its lookup answers OPERATION_EXPIRED.
    if (bytes > this.limits.keptBytes) return;
    entry.kept = { outcome, bytes, settledAt: this.now(), evictFirst };
    this.keptOrder.push(operationId);
    this.keptBytes += bytes;
    this.evictOverBudget();
  }

  /** Settle an admitted ID whose run threw: no outcome, and the identity stays as a tombstone. */
  settleWithoutOutcome(operationId: string): void {
    const entry = this.entries.get(operationId);
    if (!entry || entry.state === 'settled') return;
    entry.state = 'settled';
    delete entry.running;
  }

  /** The kept outcome of a settled ID, or why there is none. Never throws. */
  lookup(
    operationId: string
  ): { kind: 'settled'; outcome: T } | { kind: 'pending' | 'active' | 'expired' | 'unknown' } {
    this.evictExpired();
    const entry = this.entries.get(operationId);
    if (!entry) return { kind: 'unknown' };
    // A reserved review waits for the user; nothing runs under it yet.
    if (entry.state === 'pending') return { kind: 'pending' };
    if (entry.state !== 'settled') return { kind: 'active' };
    return entry.kept ? { kind: 'settled', outcome: entry.kept.outcome } : { kind: 'expired' };
  }

  /**
   * A new generation when nothing is active: settled ids and outcomes go, and old server ids are
   * refused. A renderer UUID carries no generation, but the renderer never resends one.
   */
  private rotate(): boolean {
    for (const entry of this.entries.values()) if (entry.state !== 'settled') return false;
    this.entries.clear();
    this.keptOrder.length = 0;
    this.identityBytes = 0;
    this.keptBytes = 0;
    this.generation = nanoid(10);
    this.rotations += 1;
    return true;
  }

  private isFull(adding: number): boolean {
    return (
      this.entries.size >= this.limits.identities ||
      this.identityBytes + adding > this.limits.identityBytes
    );
  }

  /** Counts for diagnostics and the tests. */
  stats(): {
    identities: number;
    identityBytes: number;
    kept: number;
    keptBytes: number;
    rotations: number;
  } {
    return {
      rotations: this.rotations,
      identities: this.entries.size,
      identityBytes: this.identityBytes,
      kept: this.keptOrder.length,
      keptBytes: this.keptBytes
    };
  }

  private evictExpired(): void {
    const cutoff = this.now() - this.limits.keptMs;
    while (this.keptOrder.length > 0) {
      const oldest = this.entries.get(this.keptOrder[0]!);
      if (oldest?.kept && oldest.kept.settledAt > cutoff) break;
      this.dropOldestKept();
    }
  }

  private evictOverBudget(): void {
    while (
      this.keptOrder.length > this.limits.kept ||
      (this.keptBytes > this.limits.keptBytes && this.keptOrder.length > 0)
    ) {
      // The oldest outcome another place still holds goes first.
      const first = this.keptOrder.findIndex((id) => this.entries.get(id)?.kept?.evictFirst);
      if (first === -1) this.dropOldestKept();
      else this.dropKeptAt(first);
    }
  }

  /**
   * Drop every kept outcome `match` names, and keep their identities: a closed tab or a deleted
   * profile takes its kept results with it. Answers how many.
   */
  dropKept(match: (outcome: T) => boolean): number {
    let dropped = 0;
    for (let i = this.keptOrder.length - 1; i >= 0; i -= 1) {
      const entry = this.entries.get(this.keptOrder[i] as string);
      if (entry?.kept && match(entry.kept.outcome)) {
        this.dropKeptAt(i);
        dropped += 1;
      }
    }
    return dropped;
  }

  private dropKeptAt(index: number): void {
    const [id] = this.keptOrder.splice(index, 1);
    const entry = id === undefined ? undefined : this.entries.get(id);
    if (!entry?.kept) return;
    this.keptBytes -= entry.kept.bytes;
    delete entry.kept;
  }

  /** Drop the oldest kept outcome. Its identity stays: the ID can never run again. */
  private dropOldestKept(): void {
    const id = this.keptOrder.shift();
    if (id === undefined) return;
    const entry = this.entries.get(id);
    if (!entry?.kept) return;
    this.keptBytes -= entry.kept.bytes;
    delete entry.kept;
  }
}

/** Heap estimate of a kept outcome: UTF-8 JSON length times 2.5 (measured ratio 2.3). */
export function estimateHeapBytes(outcome: unknown): number {
  return Math.ceil(Buffer.byteLength(JSON.stringify(outcome) ?? '', 'utf8') * 2.5);
}
