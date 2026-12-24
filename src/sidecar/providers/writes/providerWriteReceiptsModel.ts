/**
 * The one writer of write receipts. Each transition is compare-and-set and written before the
 * remote action it allows:
 *
 *   registered -> executing -> commit-pending -> committed | rolled-back | unknown
 *   registered -> not-dispatched
 *   executing -> rolled-back | unknown
 *   executing -> committed, for an engine with no COMMIT
 *
 * Only `commit-pending` leads to COMMIT. A failed transition answers `false` and the caller stops.
 * A terminal phase is never replaced.
 */
import type {
  WriteOutcomePhase,
  WriteReceipt,
  WriteReceiptPhase
} from '@shared/providers/writeReceipts';
import type { DrizzleDB } from '../../platform/storage/database';
import { ClickhouseCatalogCache } from '../clickhouse/catalog/clickhouseCatalogCache';
import { PostgresqlCatalogCache } from '../postgresql/contract/postgresqlCatalogCache';
import { RedisCatalogCache } from '../redis/catalog/redisCatalogCache';
import { SqlDescriptionStore } from '../sql/catalog/sqlDescriptionStore';
import { SqliteCatalogCache } from '../sqlite/catalog/sqliteCatalogCache';
import {
  ProviderWriteReceiptsRepository,
  type TransitionColumns
} from './providerWriteReceiptsRepository';

/** The receipt writes a test can fail on purpose, each before its row is written. */
export type ReceiptStep = 'register' | 'executing' | 'commit-pending' | 'settle';

/** Only `settle` writes the command and count. */
export type ReceiptRegistration = Omit<
  WriteReceipt,
  'phase' | 'createdAt' | 'updatedAt' | 'command' | 'affectedRows'
>;

/** The requesters a receipt may name. */
const REQUESTERS: readonly string[] = ['user', 'mcp'];

/** The phases each phase may move to. */
const NEXT: Record<WriteReceiptPhase, readonly WriteReceiptPhase[]> = {
  registered: ['executing', 'not-dispatched'],
  executing: ['commit-pending', 'rolled-back', 'unknown'],
  'commit-pending': ['committed', 'rolled-back', 'unknown'],
  'not-dispatched': [],
  committed: [],
  'rolled-back': [],
  unknown: []
};

/** The phases that may move to `to`. */
const fromPhases = (to: WriteReceiptPhase): WriteReceiptPhase[] =>
  (Object.keys(NEXT) as WriteReceiptPhase[]).filter((phase) => NEXT[phase].includes(to));

/** The engines whose write commits when the server runs it, with no COMMIT. */
const NO_COMMIT_STEP: ReadonlySet<string> = new Set(['redis']);

/** A count the receipt may keep: decimal digits only, as a command tag reports it. */
const COUNT = /^\d{1,30}$/;
/** Upper-case words or a Redis command name; never statement text. */
const COMMAND = /^[A-Z][A-Z0-9 .]{0,31}$/;

export class ProviderWriteReceiptsModel {
  private repository: ProviderWriteReceiptsRepository;
  private now: () => number;
  private fault: ((step: ReceiptStep, operationId: string) => void) | undefined;
  private onUnknown: ((receipt: WriteReceipt) => void) | undefined;

  constructor(
    repository: ProviderWriteReceiptsRepository,
    options: {
      now?: () => number;
      /** Called before each receipt write; a test throws here to fail that write. */
      fault?: (step: ReceiptStep, operationId: string) => void;
      /** Each receipt the restart settles unknown; it may have been committed DDL. */
      onUnknown?: (receipt: WriteReceipt) => void;
    } = {}
  ) {
    this.repository = repository;
    this.now = options.now ?? Date.now;
    this.fault = options.fault;
    this.onUnknown = options.onUnknown;
  }

  /**
   * An existing receipt comes back unchanged, for the caller's conflict check; a storage failure
   * throws.
   */
  register(
    input: ReceiptRegistration
  ): { registered: true; receipt: WriteReceipt } | { registered: false; receipt: WriteReceipt } {
    if (!REQUESTERS.includes(input.requesterId)) {
      throw new Error(`A write receipt names an unknown requester: ${String(input.requesterId)}`);
    }
    this.fault?.('register', input.operationId);
    const at = this.now();
    const receipt: WriteReceipt = {
      ...input,
      phase: 'registered',
      command: null,
      affectedRows: null,
      createdAt: at,
      updatedAt: at
    };
    const result = this.repository.insert(receipt);
    return result.inserted
      ? { registered: true, receipt }
      : { registered: false, receipt: result.stored };
  }

  /** `registered -> executing`, written before the user's statement goes to the server. */
  markExecuting(operationId: string): boolean {
    this.fault?.('executing', operationId);
    return this.move(operationId, 'executing', {});
  }

  /** `executing -> commit-pending`, written before the one COMMIT. */
  markCommitPending(operationId: string): boolean {
    this.fault?.('commit-pending', operationId);
    return this.move(operationId, 'commit-pending', {});
  }

  /** Idempotent: the same outcome answers `true`, another `false`. */
  settle(
    operationId: string,
    outcome: WriteOutcomePhase,
    facts: { command?: string | null; affectedRows?: string | null } = {}
  ): boolean {
    this.fault?.('settle', operationId);
    const columns: TransitionColumns = {};
    if (facts.command !== undefined) {
      columns.command =
        facts.command !== null && COMMAND.test(facts.command) ? facts.command : null;
    }
    if (facts.affectedRows !== undefined) {
      columns.affectedRows =
        facts.affectedRows !== null && COUNT.test(facts.affectedRows) ? facts.affectedRows : null;
    }
    const from = fromPhases(outcome);
    if (outcome === 'committed') {
      // The engine never changes, so one read decides the path before the compare-and-set.
      const providerId = this.repository.get(operationId)?.providerId;
      if (providerId !== undefined && NO_COMMIT_STEP.has(providerId)) from.push('executing');
    }
    if (this.repository.transition(operationId, from, outcome, columns, this.now())) return true;
    return this.repository.get(operationId)?.phase === outcome;
  }

  get(operationId: string): WriteReceipt | null {
    return this.repository.get(operationId);
  }

  /** The receipts a write never finished, oldest first: a restart settles them. */
  unfinished(): WriteReceipt[] {
    return this.repository.unfinished();
  }

  /**
   * Settle what a stopped sidecar left: `registered` as not sent, `executing` and `commit-pending`
   * as unknown, a transaction's `executing` as rolled back. Nothing runs again.
   */
  recoverAfterRestart(): WriteReceipt[] {
    const settled: WriteReceipt[] = [];
    for (const receipt of this.repository.unfinished()) {
      const outcome =
        receipt.phase === 'registered'
          ? 'not-dispatched'
          : receipt.phase === 'executing' && receipt.transaction
            ? 'rolled-back'
            : 'unknown';
      try {
        if (this.settle(receipt.operationId, outcome)) {
          settled.push({ ...receipt, phase: outcome });
        }
      } catch {
        // The store failed: the receipt stays unfinished and reads as unknown.
      }
    }
    for (const receipt of settled) {
      if (receipt.phase !== 'unknown' || receipt.connectionId === null) continue;
      try {
        this.onUnknown?.(receipt);
      } catch {
        // A failed mark changes no outcome: the next complete listing reads the server.
      }
    }
    return settled;
  }

  /** The receipts of a target, newest first. */
  forTarget(targetConnectionId: string, targetDatabase: string, limit = 50): WriteReceipt[] {
    return this.repository.forTarget(targetConnectionId, targetDatabase, limit);
  }

  private move(operationId: string, to: WriteReceiptPhase, columns: TransitionColumns): boolean {
    return this.repository.transition(operationId, fromPhases(to), to, columns, this.now());
  }
}

/** An unknown write marks its profile's catalog stale, since it may have been DDL. */
export function createWriteReceipts(db: DrizzleDB): ProviderWriteReceiptsModel {
  const caches: Record<string, { markProfileStale(connectionId: string): void }> = {
    postgresql: new PostgresqlCatalogCache(db),
    clickhouse: new ClickhouseCatalogCache(db),
    sqlite: new SqliteCatalogCache(db),
    redis: new RedisCatalogCache(db)
  };
  return new ProviderWriteReceiptsModel(new ProviderWriteReceiptsRepository(db), {
    onUnknown: (receipt) => {
      const connectionId = receipt.connectionId as string;
      (caches[receipt.providerId] ?? caches['postgresql'])?.markProfileStale(connectionId);
      new SqlDescriptionStore(db).forgetProfile(connectionId);
    }
  });
}
