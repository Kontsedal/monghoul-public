/**
 * The Scan of a PostgreSQL map's Likely lines, and the check of one line.
 *
 * A Scan runs only when the user asks. It is one operation of kind `databaseMap` with Stop, so
 * the footer's Cancel, `databaseMap.stopScan`, a profile edit and the close of its tab stop it as
 * they stop MongoDB's scan. Each line is one bounded statement (`checkLine`): at most
 * `sampleSize` distinct values from at most ten times as many rows, looked up in the target's
 * key. The check's counts become the line's evidence, and MongoDB's scoring moves the line: a
 * line the values refute stays as Possible, so the next catalog read does not bring it back as
 * Likely. A line that cannot be checked keeps its tier and says why.
 */
import type {
  DatabaseMapRelationship,
  DatabaseMapScan,
  RelationshipEvidence,
  ScanGap,
  ScanOptions
} from '@shared/databaseMap/databaseMap';
import { scoreRelationship } from '@shared/databaseMap/databaseMapScoring';
import { nanoid } from 'nanoid';
import type { OperationsModel } from '../../operations/operationsModel';
import { scheduleOperationRemoval } from '../../operations/withOperation';
import type { MeasuredRelationship } from '../databaseMapRepository';
import type { MapTarget } from '../mapProvider';
import { type LineCheck, type LineCheckCounts, RowReadDeniedError } from './postgresqlMapRow';

/** Rows read for each value a check may take, and the most rows one check reads. */
const SCAN_ROWS = { perValue: 10, max: 100_000 } as const;

/** How often a running scan pushes its progress, as MongoDB's does. */
const BROADCAST_EVERY_MS = 250;

/** PostgreSQL's `query_canceled`, which a statement time limit raises. */
const QUERY_CANCELED = '57014';

/** A line and what a check needs to know of its two ends. */
export interface ScanLine {
  line: DatabaseMapRelationship;
  check: LineCheck;
  /** The source column's declared type: the values' type. */
  sourceType: string;
  /** The target column is its relation's primary key, as `_id` is a collection's. */
  primary: boolean;
  /**
   * A line the table does not hold yet (Add Relationship): its tier and score are placeholders,
   * so a check that cannot run scores it from its name.
   */
  fresh?: boolean;
  /** The engine has no unique key, so the line is never Verified. */
  noUniqueKey?: boolean;
}

export type CheckOutcome =
  { counts: LineCheckCounts } | { unknown: NonNullable<RelationshipEvidence['valuesUnknown']> };

/**
 * The evidence, score and tier a check gives a line. A refuted line stays as Possible. A check
 * that could not run keeps a stored line's tier, score and values, and says why when it has no
 * values. A check that found no value to look up is no check: a line with values
 * keeps them with its tier and score, and a line with none keeps the rule of a line not checked,
 * so an empty column does not drop below Likely.
 */
export function measuredLine(
  item: ScanLine,
  outcome: CheckOutcome,
  checkedAt: string
): MeasuredRelationship {
  const measured = measure(item, outcome, checkedAt);
  if (!item.noUniqueKey) return measured;
  // A line of an engine with no unique key keeps the mark, also when it kept its old evidence,
  // and is Likely at most.
  return {
    ...measured,
    tier: measured.tier === 'verified' ? 'likely' : measured.tier,
    evidence: measured.evidence ? { ...measured.evidence, noUniqueKey: true } : measured.evidence
  };
}

function measure(item: ScanLine, outcome: CheckOutcome, checkedAt: string): MeasuredRelationship {
  const { line } = item;
  const ends = {
    source: { collection: line.source.collection, path: line.source.path },
    target: { collection: line.target.collection, path: line.target.path }
  };
  const kept = item.fresh ? null : line.evidence;
  if ('unknown' in outcome && kept) {
    return {
      ...ends,
      tier: line.tier,
      score: line.score,
      evidence: kept.values ? kept : { ...kept, valuesUnknown: outcome.unknown }
    };
  }
  if ('counts' in outcome && outcome.counts.tested === 0 && kept?.values) {
    return {
      ...ends,
      tier: line.tier,
      score: line.score,
      evidence: {
        ...kept,
        presence: { documents: outcome.counts.present, sampled: outcome.counts.sampled }
      }
    };
  }
  const {
    values: _values,
    valuesUnknown: _unknown,
    ...base
  } = line.evidence ?? {
    rivals: [],
    rivalsChecked: 0,
    nameMatch: 'none' as const,
    sourceTypes: { [item.sourceType]: 1 },
    queryUses: 0,
    querySources: [],
    dbRef: false,
    presence: { documents: 0, sampled: 0 }
  };
  const evidence: RelationshipEvidence =
    'counts' in outcome && outcome.counts.tested === 0
      ? {
          ...base,
          valuesUnknown: 'not-checked',
          presence: { documents: outcome.counts.present, sampled: outcome.counts.sampled }
        }
      : 'counts' in outcome
        ? {
            ...base,
            values: {
              tested: outcome.counts.tested,
              matched: outcome.counts.matched,
              valueType: item.sourceType,
              checkedAt
            },
            presence: { documents: outcome.counts.present, sampled: outcome.counts.sampled }
          }
        : { ...base, valuesUnknown: outcome.unknown };
  const { score, tier } = scoreRelationship({
    evidence: item.noUniqueKey ? { ...evidence, noUniqueKey: true } : evidence,
    // Only a primary key is the identity: a plain column named `_id` is not.
    targetPath: item.primary ? '_id' : `${line.target.collection}.${item.check.targetColumn}`,
    valueType: item.sourceType,
    declaredTypesMatch: item.check.sameFamily
  });
  return { ...ends, tier: tier ?? 'possible', score, evidence };
}

/**
 * Why a check gave no counts, as the evidence names it. `not-checked` is a check the engine does
 * not run at all, such as one it cannot bound.
 */
export type CheckUnknown = 'timeout' | 'unauthorized' | 'error' | 'not-checked';

/** Why a PostgreSQL check gave no counts. */
export function unknownOf(error: unknown): CheckUnknown {
  if (error instanceof RowReadDeniedError) return 'unauthorized';
  return (error as { code?: unknown } | null)?.code === QUERY_CANCELED ? 'timeout' : 'error';
}

export const checkLimits = (sampleSize: number) => ({
  values: sampleSize,
  rows: Math.min(SCAN_ROWS.max, sampleSize * SCAN_ROWS.perValue)
});

export interface PostgresqlScansDeps {
  /** Why a check gave no counts, by the engine's error; PostgreSQL's when absent. */
  unknownOf?: (error: unknown) => CheckUnknown;
  /** One line's check on a metadata client of the database. */
  checkLine(
    connectionId: string,
    database: string,
    check: LineCheck,
    limits: { rows: number; values: number },
    signal: AbortSignal
  ): Promise<LineCheckCounts>;
  /** Store what a check measured; an existing line keeps its id, origin and verdict. */
  store(target: MapTarget, measured: MeasuredRelationship): Promise<void>;
  operations: Pick<
    OperationsModel,
    'register' | 'stop' | 'updateProgress' | 'complete' | 'markAsFailed' | 'remove' | 'operations'
  >;
  /** Tell the windows that the map changed (`databaseMap:updated`). */
  broadcast(target: MapTarget): void;
  now(): number;
}

interface Live {
  scan: DatabaseMapScan;
  operationId: string;
  abort: AbortController;
  lastBroadcast: number;
}

const keyOf = (target: MapTarget) => `${target.connectionId}\u0000${target.dbName}`;

export function createPostgresqlScans(deps: PostgresqlScansDeps) {
  const runs = new Map<string, Live>();
  /** The last run of each database that ended: its gaps and a stop stay on the map. */
  const ended = new Map<string, DatabaseMapScan>();

  function changed(target: MapTarget, live: Live, force = false): void {
    const { collectionsDone, collectionsTotal, current } = live.scan.progress;
    deps.operations.updateProgress(
      live.operationId,
      collectionsTotal > 0
        ? Math.min(99, Math.round((collectionsDone / collectionsTotal) * 100))
        : 0,
      current
        ? `Checking ${current.collection}.${current.path ?? ''} → ${current.target ?? ''}`
        : 'Starting the scan…'
    );
    const now = deps.now();
    if (force || now - live.lastBroadcast >= BROADCAST_EVERY_MS) {
      live.lastBroadcast = now;
      deps.broadcast(target);
    }
  }

  async function run(target: MapTarget, live: Live, lines: readonly ScanLine[]): Promise<void> {
    const { scan, abort } = live;
    const limits = checkLimits(scan.options.sampleSize);
    const started = deps.now();
    const deadline =
      scan.options.deadlineSeconds > 0
        ? started + scan.options.deadlineSeconds * 1000
        : Number.POSITIVE_INFINITY;
    for (const item of lines) {
      if (abort.signal.aborted) break;
      if (deps.now() >= deadline) {
        scan.gaps.push({ kind: 'deadline', message: 'The time limit ended the scan.' });
        break;
      }
      const { line } = item;
      scan.progress.current = {
        collection: line.source.collection,
        step: 'checking',
        path: line.source.path,
        target: line.target.collection
      };
      changed(target, live);
      let outcome: CheckOutcome;
      const at = deps.now();
      try {
        const counts = await deps.checkLine(
          target.connectionId,
          target.dbName,
          item.check,
          limits,
          abort.signal
        );
        scan.budget.valuesChecked += counts.tested;
        outcome = { counts };
      } catch (error) {
        if (abort.signal.aborted) break;
        const unknown = (deps.unknownOf ?? unknownOf)(error);
        outcome = { unknown };
        const text = error instanceof Error ? error.message : String(error);
        if (unknown === 'not-checked') {
          // A check the engine does not run is one gap for the whole Scan, not one a line.
          if (!scan.gaps.some((gap) => gap.message === text)) {
            scan.gaps.push({ kind: 'fields', message: text });
          }
        } else {
          scan.gaps.push({
            collection: line.source.collection,
            kind: unknown,
            message: `${line.source.collection}.${line.source.path} → ${line.target.collection}: ${text}`
          } satisfies ScanGap);
        }
      }
      scan.budget.commands += 1;
      const ms = deps.now() - at;
      if (!scan.budget.slowest || ms > scan.budget.slowest.ms) {
        scan.budget.slowest = { ms, collection: line.source.collection };
      }
      const measured = measuredLine(item, outcome, new Date(deps.now()).toISOString());
      await deps.store(target, measured);
      if (measured.tier === 'verified') scan.found.verified += 1;
      else if (measured.tier === 'likely') scan.found.likely += 1;
      scan.progress.collectionsDone += 1;
      scan.remaining = scan.progress.collectionsTotal - scan.progress.collectionsDone;
    }
    delete scan.progress.current;
    scan.status = abort.signal.aborted ? 'stopped' : 'finished';
  }

  return {
    /** The running scan of a database, as the map shows it; `null` for none. */
    live(target: MapTarget): DatabaseMapScan | null {
      const live = runs.get(keyOf(target));
      if (!live) return null;
      return { ...live.scan, elapsedMs: deps.now() - Date.parse(live.scan.startedAt) };
    },
    isScanning(target: MapTarget): boolean {
      return runs.has(keyOf(target));
    },
    /** The last run that ended in this session, for its gaps and its stop. */
    last(target: MapTarget): DatabaseMapScan | null {
      return ended.get(keyOf(target)) ?? null;
    },
    /** Start a scan of these lines, or answer the one running. */
    start(
      target: MapTarget,
      lines: readonly ScanLine[],
      input: { options: ScanOptions; tabId?: string }
    ): { scanId: string; alreadyRunning: boolean } {
      const key = keyOf(target);
      const running = runs.get(key);
      if (running) return { scanId: running.scan.id, alreadyRunning: true };
      const startedAt = new Date(deps.now()).toISOString();
      const limits = checkLimits(input.options.sampleSize);
      const live: Live = {
        scan: {
          id: nanoid(),
          status: 'running',
          options: input.options,
          startedAt,
          elapsedMs: 0,
          progress: { collectionsDone: 0, collectionsTotal: lines.length },
          budget: { valuesChecked: 0, valuesBudget: lines.length * limits.values, commands: 0 },
          found: { verified: 0, likely: 0 },
          gaps: [],
          remaining: lines.length
        },
        operationId: `databaseMap:${nanoid()}`,
        abort: new AbortController(),
        lastBroadcast: 0
      };
      deps.operations.register(live.operationId, () => live.abort.abort(), {
        kind: 'databaseMap',
        title: `Database Map: ${target.dbName}`,
        connectionId: target.connectionId,
        determinate: true,
        quiet: true,
        progressDescription: 'Starting the scan…',
        ...(input.tabId ? { tabId: input.tabId } : {})
      });
      runs.set(key, live);
      changed(target, live, true);
      void run(target, live, lines)
        .then(() => {
          const found = live.scan.found.verified + live.scan.found.likely;
          deps.operations.updateProgress(
            live.operationId,
            99,
            live.scan.status === 'finished'
              ? `${found} ${found === 1 ? 'reference' : 'references'} in ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}`
              : `Stopped after ${live.scan.progress.collectionsDone} of ${lines.length} lines`
          );
          deps.operations.complete(live.operationId);
        })
        .catch((error: unknown) => {
          live.scan.status = 'failed';
          live.scan.error = { message: error instanceof Error ? error.message : String(error) };
          deps.operations.markAsFailed(live.operationId, live.scan.error.message);
          scheduleOperationRemoval(deps.operations as OperationsModel, live.operationId);
        })
        .finally(() => {
          live.scan.finishedAt = new Date(deps.now()).toISOString();
          ended.set(key, live.scan);
          runs.delete(key);
          deps.broadcast(target);
        });
      return { scanId: live.scan.id, alreadyRunning: false };
    },
    /** Stop the running scan of a database, as the footer's Cancel does. */
    stop(target: MapTarget): boolean {
      const live = runs.get(keyOf(target));
      if (!live) return false;
      if (!deps.operations.stop(live.operationId)) live.abort.abort();
      return true;
    }
  };
}
