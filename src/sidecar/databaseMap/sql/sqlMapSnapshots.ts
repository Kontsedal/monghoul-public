/**
 * The saved map of a SQL database: one catalog read kept as its map row, with the options of the
 * last full Scan and the inferred lines in the relationships table.
 */
import type { DatabaseMapRelationship, ScanOptions } from '@shared/databaseMap/databaseMap';
import { nanoid } from 'nanoid';
import { logger, serializeError } from '../../platform/logger';
import type { MapTarget } from '../mapProvider';
import type { SqlMapEngine, SqlMapProviderDeps } from './sqlMapEngine';
import { lineKey, linesOf, type Snapshot } from './sqlMapLines';

function isSnapshot(value: unknown): value is Snapshot {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as Snapshot).kind === 'catalog' &&
    Array.isArray((value as Snapshot).collections) &&
    Array.isArray((value as Snapshot).relationships) &&
    Array.isArray((value as Snapshot).findings)
  );
}

/** One database of a profile, as a key. */
export const targetKey = (target: MapTarget) => `${target.connectionId}\u0000${target.dbName}`;

export function createSqlMapSnapshots(
  engine: SqlMapEngine,
  deps: Pick<SqlMapProviderDeps, 'repository'>,
  now: () => number
) {
  /**
   * The options of each database's last full Scan, by database: from its map row, or the Scan
   * this session started. A one-line retry never sets them.
   */
  const lastOptions = new Map<string, ScanOptions>();

  async function saved(target: MapTarget): Promise<Snapshot | null> {
    const row = await deps.repository.latestScan(target.connectionId, target.dbName);
    if (row?.options && !lastOptions.has(targetKey(target))) {
      lastOptions.set(targetKey(target), row.options);
    }
    return row && isSnapshot(row.collections) ? row.collections : null;
  }

  async function save(target: MapTarget, snapshot: Snapshot): Promise<void> {
    const at = Date.parse(snapshot.readAt);
    // The new row keeps the last full Scan's options, so they hold after a restart.
    const previous = await deps.repository.latestScan(target.connectionId, target.dbName);
    const options = lastOptions.get(targetKey(target)) ?? previous?.options ?? null;
    if (options) lastOptions.set(targetKey(target), options);
    await deps.repository.deleteScans(target.connectionId, target.dbName);
    await deps.repository.insertScan(
      {
        id: nanoid(),
        connectionId: target.connectionId,
        dbName: target.dbName,
        status: 'finished',
        options,
        checkpoint: null,
        collections: snapshot,
        summary: { kind: 'catalog' },
        startedAt: at,
        finishedAt: at
      },
      at
    );
  }

  /**
   * Store the inferred lines the table does not hold, and drop a stored inferred line with no
   * verdict that the catalog no longer gives. A line the table holds keeps its Scan's evidence.
   */
  async function syncLikely(target: MapTarget, inferred: DatabaseMapRelationship[]) {
    const { connectionId, dbName } = target;
    const stored = await deps.repository.listRelationships(connectionId, dbName);
    const held = new Set(stored.map(lineKey));
    const given = new Set(inferred.map(lineKey));
    for (const line of inferred) {
      if (held.has(lineKey(line))) continue;
      await deps.repository.upsertMeasured(
        connectionId,
        dbName,
        {
          source: { collection: line.source.collection, path: line.source.path },
          target: { collection: line.target.collection, path: line.target.path },
          tier: line.tier,
          score: line.score,
          evidence: line.evidence
        },
        now(),
        nanoid
      );
    }
    for (const line of stored) {
      if (line.origin === 'scan' && line.verdict === null && !given.has(lineKey(line))) {
        await deps.repository.deleteRelationship(line.id);
      }
    }
  }

  /** A new catalog read, saved as the map row with its inferred lines; a failed save keeps it. */
  async function fresh(target: MapTarget, signal?: AbortSignal): Promise<Snapshot> {
    const readAt = new Date(now()).toISOString();
    const read = await engine.readMap(target.connectionId, target.dbName, readAt, signal);
    const snapshot: Snapshot = {
      kind: 'catalog',
      readAt,
      ...read.parts,
      primaryKeys: read.primaryKeys
    };
    await save(target, snapshot).catch((error: unknown) => {
      logger.warn({ error: serializeError(error) }, `Could not save the ${engine.displayName} map`);
    });
    await syncLikely(target, read.likely).catch((error: unknown) => {
      logger.warn({ error: serializeError(error) }, 'Could not store the likely lines');
    });
    return snapshot;
  }

  /** Keep a full Scan's options for the next map tab. */
  async function keepOptions(target: MapTarget, options: ScanOptions): Promise<void> {
    lastOptions.set(targetKey(target), options);
    const row = await deps.repository.latestScan(target.connectionId, target.dbName);
    if (row) await deps.repository.updateScan(row.id, { options }, now());
  }

  /** The saved map, or a catalog read when there is none. */
  async function current(target: MapTarget, signal?: AbortSignal): Promise<Snapshot> {
    return (await saved(target)) ?? (await fresh(target, signal));
  }

  /** The lines of the current map, the stored ones read now. */
  async function currentLines(target: MapTarget, signal?: AbortSignal) {
    const snapshot = await current(target, signal);
    const stored = await deps.repository.listRelationships(target.connectionId, target.dbName);
    return { snapshot, lines: linesOf(engine, snapshot, stored) };
  }

  return {
    saved,
    fresh,
    currentLines,
    keepOptions,
    /** The options of the database's last full Scan, when one is known. */
    optionsOf: (target: MapTarget) => lastOptions.get(targetKey(target))
  };
}
