/**
 * The map provider of a SQL engine, one for PostgreSQL and ClickHouse, each giving its catalog
 * read, type rule and check failure reason (`SqlMapEngine`). Each open reads the catalog and saves
 * the map as the database's one map row, so a map opens from it when the server does not answer.
 *
 * Likely lines come from the column names on each read and live in the relationships table like a
 * MongoDB scan's: a read inserts an inferred line it does not hold, never changes one it holds, and
 * drops an inferred line with no verdict that the catalog no longer gives. The map is the declared
 * lines (PostgreSQL's foreign keys; ClickHouse has none) plus stored lines whose column no declared
 * line holds. A Scan (`postgresqlScan.ts`) checks the Likely and Possible lines; while it runs, the
 * map comes from the saved row.
 *
 * Delete Map waits for running writes (`isScanning`, `isAdding`), so nothing writes a row after the
 * delete. A result's links come from the same lines (`hints`), and `follow` reads one row by a key
 * a shown line ends at, with the values bound as parameters.
 */
import {
  type DatabaseMap,
  type DatabaseMapFinding,
  type DatabaseMapRelationship,
  DEFAULT_SCAN_OPTIONS,
  endColumns,
  type RelationshipHint,
  type RelationshipHints,
  type ScanGap
} from '@shared/databaseMap/databaseMap';
import { isSoleLikely } from '@shared/databaseMap/databaseMapScoring';
import { hintSummary } from '@shared/databaseMap/databaseMapText';
import { TRPCError } from '@trpc/server';
import { nanoid } from 'nanoid';
import { logger, serializeError } from '../../platform/logger';
import type { MapProvider, MapTarget } from '../mapProvider';
import { cutColumns, jsonColumns, peekDocument, RowReadDeniedError } from './postgresqlMapRow';
import { createPostgresqlScans, type ScanLine } from './postgresqlScan';
import { createAddLine } from './sqlMapAddLine';
import type { SqlMapEngine, SqlMapProviderDeps } from './sqlMapEngine';
import { linesOf, refused, type Snapshot, scanLineOf } from './sqlMapLines';
import { createSqlMapSnapshots, targetKey } from './sqlMapSnapshots';

export type { SqlMapEngine, SqlMapParts, SqlMapProviderDeps } from './sqlMapEngine';

/** How a line shows in a result's links, or `null` when it does not link. */
function shownOf(line: DatabaseMapRelationship): RelationshipHint['shown'] | null {
  if (line.verdict === 'dismissed') return null;
  if (line.verdict === 'confirmed') return 'confirmed';
  if (line.tier === 'verified') return 'verified';
  return line.tier === 'likely' ? 'likely' : null;
}

export function createSqlMapProvider(engine: SqlMapEngine, deps: SqlMapProviderDeps): MapProvider {
  const now = deps.now ?? Date.now;
  /** The Scans between their line read and their start, by database. */
  const starting = new Map<string, number>();
  /** The Add Relationship calls in flight, by database. */
  const adding = new Map<string, number>();
  /** Run `work` counted in `counts` for the database, until it settles. */
  async function counted<T>(
    counts: Map<string, number>,
    target: MapTarget,
    work: () => Promise<T>
  ): Promise<T> {
    const key = targetKey(target);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    try {
      return await work();
    } finally {
      const left = (counts.get(key) ?? 1) - 1;
      if (left > 0) counts.set(key, left);
      else counts.delete(key);
    }
  }
  const scans = createPostgresqlScans({
    unknownOf: (error) => engine.unknownOf(error),
    checkLine: (connectionId, database, check, limits, signal) =>
      deps.checkLine(connectionId, database, check, limits, signal),
    store: (target, measured) =>
      deps.repository.upsertMeasured(target.connectionId, target.dbName, measured, now(), nanoid),
    operations: deps.operations,
    broadcast: (target) => deps.broadcast(target.connectionId, target.dbName),
    now
  });
  const { saved, fresh, currentLines, keepOptions, optionsOf } = createSqlMapSnapshots(
    engine,
    deps,
    now
  );
  const addLine = createAddLine(engine, deps, currentLines, now);

  /** The map of a snapshot, with the stored lines, the hidden findings and its scan. */
  function mapOf(
    target: MapTarget,
    snapshot: Snapshot,
    stored: readonly DatabaseMapRelationship[],
    extraGaps: ScanGap[] = []
  ): DatabaseMap {
    const hidden = deps.hiddenFindingIds(target.connectionId, target.dbName);
    const relationships = linesOf(engine, snapshot, stored);
    const shown = relationships.filter((line) => line.verdict !== 'dismissed');
    // A stopped or failed last Scan shows so, with no Resume: nothing is left.
    const last = scans.last(target);
    const ended = last?.status === 'stopped' || last?.status === 'failed' ? last : null;
    return {
      connectionId: target.connectionId,
      dbName: target.dbName,
      providerId: engine.providerId,
      collections: snapshot.collections,
      relationships,
      findings: snapshot.findings.map(
        (finding) => ({ ...finding, hidden: hidden.has(finding.id) }) as DatabaseMapFinding
      ),
      scan: liveScan(target) ?? {
        id: `catalog:${snapshot.readAt}`,
        status: ended?.status ?? 'finished',
        ...(ended?.error ? { error: ended.error } : {}),
        // The last full Scan's options, so a map tab opens with them.
        options: optionsOf(target) ?? DEFAULT_SCAN_OPTIONS,
        startedAt: snapshot.readAt,
        finishedAt: snapshot.readAt,
        elapsedMs: 0,
        progress: {
          collectionsDone: snapshot.collections.length,
          collectionsTotal: snapshot.collections.length
        },
        budget: { valuesChecked: 0, valuesBudget: 0, commands: 3 },
        found: {
          verified: shown.filter((line) => line.tier === 'verified').length,
          likely: shown.filter((line) => line.tier === 'likely').length
        },
        gaps: [...snapshot.gaps, ...extraGaps, ...(scans.last(target)?.gaps ?? [])],
        remaining: 0
      },
      scannedAt: snapshot.readAt
    };
  }

  /** The running Scan, with the last full Scan's options: a one-line retry is not the seed. */
  function liveScan(target: MapTarget) {
    const live = scans.live(target);
    return live ? { ...live, options: optionsOf(target) ?? live.options } : null;
  }

  return {
    providerId: engine.providerId,
    async check() {
      // The router has read the profile's provider; a catalog read checks the rest.
    },
    async map(target) {
      const stored = () => deps.repository.listRelationships(target.connectionId, target.dbName);
      // A running Scan pushes its progress; each answer is the saved row, not a catalog read.
      if (scans.isScanning(target)) {
        const last = await saved(target);
        if (last) return mapOf(target, last, await stored());
      }
      let snapshot: Snapshot;
      try {
        snapshot = await fresh(target);
      } catch (error) {
        const last = await saved(target);
        if (!last) throw error;
        logger.warn(
          { error: serializeError(error) },
          `The ${engine.displayName} map read failed; it shows the saved map`
        );
        return mapOf(target, last, await stored(), [
          {
            kind: 'error',
            message: `The server did not answer, so this is the map read at ${last.readAt}: ${
              error instanceof Error ? error.message : String(error)
            }`
          }
        ]);
      }
      return mapOf(target, snapshot, await stored());
    },
    async hints(target, options) {
      let snapshot: Snapshot;
      let lines: ReturnType<typeof linesOf>;
      if (options?.savedOnly) {
        // The editor's completion: a saved map, or no lines; never a catalog read.
        const kept = await saved(target);
        if (!kept) return { relationships: [] };
        snapshot = kept;
        lines = linesOf(
          engine,
          kept,
          await deps.repository.listRelationships(target.connectionId, target.dbName)
        );
      } else {
        ({ snapshot, lines } = await currentLines(target));
      }
      const relationships: RelationshipHints['relationships'] = [];
      for (const line of lines) {
        const shown = shownOf(line);
        if (!shown) continue;
        // A sole Likely line links at once, but not on an engine with no unique key: there only a
        // person's Confirm makes a link.
        const sole = engine.uniqueKeys && isSoleLikely(line, lines);
        relationships.push({
          id: line.id,
          source: line.source,
          target: line.target,
          shown,
          ...(sole ? { sole: true as const } : {}),
          summary:
            line.origin === 'catalog'
              ? `Declared foreign key ${line.id.slice(`catalog:${line.source.collection}:`.length)}.`
              : hintSummary(line),
          many: false,
          as:
            snapshot.collections.find((node) => node.name === line.target.collection)?.relation
              ?.name ?? line.target.collection
        });
      }
      return { relationships, scannedAt: snapshot.readAt };
    },
    async follow(target, signal) {
      const columns = target.columns ?? [target.path];
      const values = Array.isArray(target.value) ? target.value : [target.value];
      if (
        columns[0] !== target.path ||
        values.length !== columns.length ||
        !values.every((value): value is string => typeof value === 'string')
      ) {
        throw refused('A reference names one text value for each column of its key.');
      }
      const { snapshot, lines } = await currentLines(target, signal);
      const sameColumns = (other: string[]) =>
        other.length === columns.length && other.every((column, i) => column === columns[i]);
      const known = lines.some(
        (line) =>
          shownOf(line) !== null &&
          line.target.collection === target.collection &&
          sameColumns(endColumns(line.target))
      );
      const relation =
        snapshot.collections.find((node) => node.name === target.collection)?.relation ??
        engine.relationOfKey?.(target.collection) ??
        null;
      if (!known || !relation) {
        throw refused(`The map has no line to ${columns.join(', ')} of ${target.collection}.`);
      }
      const started = now();
      let read: Awaited<ReturnType<SqlMapProviderDeps['readRow']>>;
      try {
        read = await deps.readRow(
          target.connectionId,
          target.dbName,
          { relation, columns, values },
          signal
        );
      } catch (error) {
        if (error instanceof RowReadDeniedError) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: error.reason ?? `This login cannot read ${target.collection}.`,
            cause: error
          });
        }
        throw error;
      }
      const cut = read.row ? cutColumns(read.columns, read.row) : [];
      const json = read.row ? jsonColumns(read.columns, read.row) : [];
      return {
        document: read.row ? peekDocument(read.columns, read.row) : null,
        ms: Math.max(0, now() - started),
        ...(cut.length > 0 ? { cut } : {}),
        ...(json.length > 0 ? { json } : {})
      };
    },
    async startScan(target, input) {
      if (scans.isScanning(target)) return scans.start(target, [], input);
      // The Scan counts as running from its line read on, so a Delete Map in between waits.
      return counted(starting, target, async () => {
        const { snapshot, lines } = await currentLines(target);
        const items: ScanLine[] = [];
        for (const line of lines) {
          if (line.origin !== 'scan' || line.verdict === 'dismissed') continue;
          if (line.tier !== 'likely' && line.tier !== 'possible') continue;
          if (input.only && !input.only.includes(line.source.collection)) continue;
          const item = scanLineOf(engine, snapshot, line);
          if (item) items.push(item);
        }
        const started = scans.start(target, items, {
          options: input.options,
          ...(input.tabId ? { tabId: input.tabId } : {})
        });
        // A full Scan's options are the database's, in this session and on the map row, so a
        // map tab opens with them after a restart too. A one-line retry's are not.
        if (!started.alreadyRunning && !input.only) await keepOptions(target, input.options);
        return started;
      });
    },
    stopScan(target) {
      return scans.stop(target);
    },
    isScanning(target) {
      return scans.isScanning(target) || starting.has(targetKey(target));
    },
    isAdding(target) {
      return adding.has(targetKey(target));
    },
    addLine(input) {
      return counted(adding, input.target, () => addLine(input));
    }
  };
}
