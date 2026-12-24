import {
  type DatabaseMapRelationship,
  DEFAULT_SCAN_OPTIONS,
  endColumns
} from '@shared/databaseMap/databaseMap';
import { nanoid } from 'nanoid';
import type { MapProvider } from '../mapProvider';
import { nameCandidates } from '../nameMatching';
import { type CheckOutcome, checkLimits, measuredLine } from './postgresqlScan';
import type { SqlMapEngine, SqlMapProviderDeps } from './sqlMapEngine';
import { lineKey, refused, scanLineOf } from './sqlMapLines';
import type { createSqlMapSnapshots } from './sqlMapSnapshots';

/** Add Relationship: check the line and store it, confirmed for a person. */
export function createAddLine(
  engine: SqlMapEngine,
  deps: Pick<SqlMapProviderDeps, 'repository' | 'checkLine' | 'broadcast'>,
  currentLines: ReturnType<typeof createSqlMapSnapshots>['currentLines'],
  now: () => number
) {
  return async function addLine({
    target,
    source,
    end,
    origin,
    note,
    mcpClient,
    signal
  }: Parameters<MapProvider['addLine']>[0]): Promise<DatabaseMapRelationship | null> {
    const { snapshot, lines } = await currentLines(target, signal);
    // A declared line is the catalog's: there is nothing to store.
    const declared = lines.find(
      (line) => line.origin === 'catalog' && lineKey(line) === lineKey({ source, target: end })
    );
    if (declared) return declared;
    const held = lines.find(
      (line) =>
        line.origin === 'catalog' &&
        line.source.collection === source.collection &&
        endColumns(line.source).includes(source.path)
    );
    if (held) {
      throw refused(
        `A foreign key holds ${source.collection}.${source.path} already: it ends at ${held.target.collection}.`
      );
    }
    const stored = lines.find(
      (line) => line.origin !== 'catalog' && lineKey(line) === lineKey({ source, target: end })
    );
    const sourceNode = snapshot.collections.find((node) => node.name === source.collection);
    const targetNode = snapshot.collections.find((node) => node.name === end.collection);
    const match =
      sourceNode?.relation && targetNode?.relation
        ? (nameCandidates(sourceNode.relation.name, source.path, [targetNode.relation.name]).find(
            (candidate) => candidate.collection === targetNode.relation?.name
          )?.match ?? 'none')
        : 'none';
    const line: DatabaseMapRelationship = stored ?? {
      id: '',
      source: { collection: source.collection, path: source.path },
      target: { collection: end.collection, path: end.path },
      tier: 'possible',
      score: 0,
      evidence: null,
      verdict: null,
      origin,
      updatedAt: new Date(now()).toISOString()
    };
    const item = scanLineOf(engine, snapshot, line);
    if (!item) {
      throw refused(
        `${source.collection}.${source.path} or ${end.collection}.${end.path} is not a column of this map.`
      );
    }
    if (!stored) {
      item.fresh = true;
      item.line = {
        ...line,
        evidence: {
          rivals: [],
          rivalsChecked: 0,
          nameMatch: match,
          sourceTypes: { [item.sourceType]: 1 },
          queryUses: 0,
          querySources: [],
          dbRef: false,
          presence: { documents: 0, sampled: 0 }
        }
      };
    }
    let outcome: CheckOutcome;
    try {
      outcome = {
        counts: await deps.checkLine(
          target.connectionId,
          target.dbName,
          item.check,
          checkLimits(DEFAULT_SCAN_OPTIONS.sampleSize),
          signal
        )
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      outcome = { unknown: engine.unknownOf(error) };
    }
    const measured = measuredLine(item, outcome, new Date(now()).toISOString());
    const verdict = origin === 'user' ? ('confirmed' as const) : null;
    if (stored) {
      await deps.repository.upsertMeasured(
        target.connectionId,
        target.dbName,
        measured,
        now(),
        nanoid
      );
    }
    const id = await deps.repository.addRelationship({
      id: nanoid(),
      connectionId: target.connectionId,
      dbName: target.dbName,
      source: measured.source,
      target: measured.target,
      origin: origin === 'mcp' ? 'mcp' : 'user',
      measured: { tier: measured.tier, score: measured.score, evidence: measured.evidence },
      verdict,
      ...(note ? { note } : {}),
      ...(mcpClient ? { mcpClient } : {}),
      now: now()
    });
    deps.broadcast(target.connectionId, target.dbName);
    const added = await deps.repository.getRelationship(id);
    if (!added) return null;
    const { connectionId: _c, dbName: _d, ...relationship } = added;
    return {
      ...relationship,
      source: { ...relationship.source, columns: [relationship.source.path] },
      target: { ...relationship.target, columns: [relationship.target.path] }
    };
  };
}
