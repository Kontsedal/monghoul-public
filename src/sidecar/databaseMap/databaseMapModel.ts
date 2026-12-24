/**
 * The Database Map's one model, shared by tRPC and MCP: running scans, the map, and every write to
 * it, so an assistant's scan shows in the tab and the tab's Stop reaches it.
 */

import {
  type DatabaseMap,
  type DatabaseMapCollection,
  type DatabaseMapFinding,
  type DatabaseMapHistory,
  type DatabaseMapRelationship,
  type RelationshipEnd,
  type RelationshipEvidence,
  type RelationshipHints,
  type RelationshipVerdict,
  SCAN_LIMITS,
  type ScanOptions
} from '@shared/databaseMap/databaseMap';
import { isSoleLikely, scoreRelationship } from '@shared/databaseMap/databaseMapScoring';
import { hintSummary, lookupStage } from '@shared/databaseMap/databaseMapText';
import type { AtomicEvent } from '@shared/events';
import { nanoid } from 'nanoid';
import type { CollectionSchema, ConnectionData } from '../connections/connectionsModel';
import type { OperationLogsModel } from '../operations/operationLogsModel';
import type { OperationsModel } from '../operations/operationsModel';
import { scheduleOperationRemoval } from '../operations/withOperation';
import { broadcastEvent } from '../platform/eventBus';
import { logger } from '../platform/logger';
import type { MongoCatalogModel } from '../providers/mongodb/catalog/mongoCatalogModel';
import type { AdminClientLease } from '../providers/mongodb/client/adminClients';
import { revisionOf } from '../providers/mongodb/client/featureEntry';
import { collectValueSample } from '../providers/mongodb/schema/schemaSampling';
import type { FavoriteQueriesModel } from '../sidebar/favoriteQueriesModel';
import type { DatabaseMapFeature } from './databaseMapFeature';
import type { DatabaseMapRepository } from './databaseMapRepository';
import { buildFindings } from './findings';
import { newlySeen, readSnapshot, SNAPSHOTS_KEPT } from './history';
import { flattenSchema } from './mapFields';
import { nameCandidates } from './nameMatching';
import { dominantReferenceType } from './scan/candidates';
import { countMatched } from './scan/scanChecks';
import { type CollectionFacts, classifyError, ScanRun, type ScanSummary } from './scan/scanRunner';
import { describeCurrent, liveScan, scanFromRow } from './scan/scanState';

export type DatabaseMapModelDeps = {
  repository: DatabaseMapRepository;
  operationsModel: OperationsModel;
  catalogModel: MongoCatalogModel;
  /** A closure, since the runtime that owns the catalog service is built later. */
  refreshCollections: (connection: ConnectionData, dbName: string) => Promise<void>;
  favoriteQueriesModel: FavoriteQueriesModel;
  operationLogsModel: OperationLogsModel;
  /** Where the hidden findings of each database live. `KVRepository` in the app. */
  kv?: { get(key: string): string | null; set(key: string, value: string): void };
  broadcast?: (event: AtomicEvent) => void;
  now?: () => number;
  newId?: () => string;
};

export type MapClients = Pick<DatabaseMapFeature, 'openClient'>;

/** How many history rows the `$lookup` miner reads. The newest, of this connection. */
const HISTORY_ROWS = 500;
/** `databaseMap:updated` at most this often per database while a scan runs. */
const BROADCAST_EVERY_MS = 250;
/** Hidden findings one database keeps. The oldest go first. */
const HIDDEN_FINDINGS_MAX = 500;

const hiddenKey = (connectionId: string, dbName: string) =>
  `databaseMap.hiddenFindings:${connectionId}:${dbName}`;

/** An in-memory store, for a model built without one. */
function memoryKv(): Required<DatabaseMapModelDeps>['kv'] {
  const values = new Map<string, string>();
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => void values.set(key, value)
  };
}

const keyOf = (connectionId: string, dbName: string) => `${connectionId}\u0000${dbName}`;

type LiveRun = { run: ScanRun; operationId: string; lastBroadcast: number; savedSchema: boolean };

export class DatabaseMapModel {
  private readonly deps: Required<DatabaseMapModelDeps>;
  private readonly runs = new Map<string, LiveRun>();
  /** A start that has not yet registered its run. A second start waits on it. */
  private readonly starting = new Map<string, Promise<{ scanId: string }>>();

  constructor(deps: DatabaseMapModelDeps) {
    this.deps = {
      kv: memoryKv(),
      broadcast: broadcastEvent,
      now: () => Date.now(),
      newId: () => crypto.randomUUID(),
      ...deps
    };
  }

  isScanning(connectionId: string, dbName: string): boolean {
    return this.runs.has(keyOf(connectionId, dbName));
  }

  async get(connection: ConnectionData, dbName: string): Promise<DatabaseMap> {
    const connectionId = connection.id;
    const [relationships, lastScan, cached, listed] = await Promise.all([
      this.deps.repository.listRelationships(connectionId, dbName),
      this.deps.repository.latestScan(connectionId, dbName),
      this.deps.catalogModel.getDbSchemas({ connectionId, dbName }),
      this.deps.catalogModel.getCollections(connectionId, dbName)
    ]);
    const live = this.runs.get(keyOf(connectionId, dbName))?.run;
    const facts: Record<string, CollectionFacts> = live
      ? { ...live.collectionFacts }
      : ((lastScan?.collections as Record<string, CollectionFacts> | null) ?? {});
    // Cached sizes, for collections the scan has not read.
    const sizeStats = new Map(listed.map((c) => [c.name, c.sizeStats]));
    const schemas = new Map(cached.map((c) => [c.collectionName, c.schema]));
    const names = [...new Set([...Object.keys(facts), ...cached.map((c) => c.collectionName)])]
      .filter((name) => !name.startsWith('system.'))
      .sort((a, b) => a.localeCompare(b));

    const collections: DatabaseMapCollection[] = names.map((name) => {
      const fact = facts[name];
      const stats = sizeStats.get(name);
      const schema = schemas.get(name);
      const hasSchema = !!schema && schema.sampleSize > 0;
      return {
        name,
        kind: fact?.kind ?? 'collection',
        ...pick('documents', fact?.documents ?? stats?.documentCount),
        ...pick('avgSize', fact?.avgSize ?? stats?.avgDocumentSize),
        ...pick('dataSize', fact?.dataSize ?? stats?.dataSize),
        ...pick('indexCount', fact?.indexCount ?? stats?.indexCount),
        ...pick('indexSize', fact?.indexSize ?? stats?.totalIndexSize),
        ...pick('sampled', fact?.sampled),
        status: fact?.status ?? 'pending',
        ...(fact?.gap ? { gap: fact.gap } : {}),
        fields: hasSchema ? flattenSchema(schema) : [],
        ...(hasSchema
          ? { schema: { sampleSize: schema.sampleSize, analyzedAt: schema.analyzedAt } }
          : {})
      };
    });

    const known = new Set(names);
    // A relationship to a gone collection stays stored but is not drawn.
    const drawn =
      known.size === 0
        ? relationships
        : relationships.filter(
            (r) => known.has(r.source.collection) && known.has(r.target.collection)
          );
    const scan = live ? liveScan(live.toScan(), lastScan) : lastScan && scanFromRow(lastScan);
    const hidden = new Set(this.hiddenFindings(connectionId, dbName));
    const history = await this.history(connectionId, dbName, undefined, hidden);
    const scannedAt =
      lastScan &&
      (lastScan.status === 'finished' || lastScan.status === 'stopped') &&
      lastScan.finishedAt
        ? new Date(lastScan.finishedAt).toISOString()
        : undefined;
    return {
      connectionId,
      dbName,
      collections,
      relationships: drawn,
      findings: [
        ...buildFindings({ collections, facts, relationships: drawn, hidden }),
        ...history.findings
      ],
      history: history.history,
      scan,
      ...(scannedAt ? { scannedAt } : {})
    };
  }

  /** Relationships for autocomplete ranking, from local storage only. */
  async getHints(connectionId: string, dbName: string): Promise<RelationshipHints> {
    const [relationships, lastScan, cached] = await Promise.all([
      this.deps.repository.listRelationships(connectionId, dbName),
      this.deps.repository.latestScan(connectionId, dbName),
      this.deps.catalogModel.getDbSchemas({ connectionId, dbName })
    ]);
    const known = new Set(cached.map((c) => c.collectionName));
    const drawn = relationships.filter(
      (r) => known.size === 0 || (known.has(r.source.collection) && known.has(r.target.collection))
    );
    const hints: RelationshipHints['relationships'] = [];
    for (const r of drawn) {
      if (r.verdict === 'dismissed') continue;
      const shown =
        r.verdict === 'confirmed'
          ? 'confirmed'
          : r.origin === 'mcp' || r.tier === 'likely'
            ? 'likely'
            : r.tier === 'verified'
              ? 'verified'
              : null;
      if (!shown) continue;
      hints.push({
        id: r.id,
        source: r.source,
        target: r.target,
        shown,
        ...(isSoleLikely(r, drawn) ? { sole: true as const } : {}),
        summary: hintSummary(r),
        many: !!r.evidence?.arrayShape,
        as: lookupStage(r).as
      });
    }
    const scannedAt =
      lastScan?.finishedAt && lastScan.status !== 'failed'
        ? new Date(lastScan.finishedAt).toISOString()
        : undefined;
    return { relationships: hints, ...(scannedAt ? { scannedAt } : {}) };
  }

  /** One scan per database: a second start answers the running scan's id. */
  async startScan(
    connection: ConnectionData,
    dbName: string,
    input: {
      options: ScanOptions;
      tabId?: string;
      resume?: boolean;
      only?: string[];
      /** The entry's `databaseMap` feature: the scan's client comes from it. */
      clients: MapClients;
    }
  ): Promise<{ scanId: string; alreadyRunning: boolean }> {
    const key = keyOf(connection.id, dbName);
    const running = this.runs.get(key);
    if (running) return { scanId: running.run.id, alreadyRunning: true };
    // The run is registered after a few awaits. Until then a second start must not begin its own.
    const pending = this.starting.get(key);
    if (pending) return { scanId: (await pending).scanId, alreadyRunning: true };

    const start = this.beginScan(key, connection, dbName, input);
    this.starting.set(key, start);
    try {
      return { scanId: (await start).scanId, alreadyRunning: false };
    } finally {
      this.starting.delete(key);
    }
  }

  private async beginScan(
    key: string,
    connection: ConnectionData,
    dbName: string,
    input: {
      options: ScanOptions;
      tabId?: string;
      resume?: boolean;
      only?: string[];
      clients: MapClients;
    }
  ): Promise<{ scanId: string }> {
    const last = await this.deps.repository.latestScan(connection.id, dbName);
    const continuing =
      (input.resume || input.only) && last && last.status !== 'failed' ? last : null;
    const run = new ScanRun({
      connection,
      dbName,
      options: input.options,
      deps: {
        repository: this.deps.repository,
        openClient: (opened, signal) => input.clients.openClient(opened, signal),
        storedSchemas: () => this.storedSchemas(connection.id, dbName),
        saveSchema: async (collectionName, commit) => {
          const result = await this.deps.catalogModel.schemaStore.commitAnalysis(
            { connectionId: connection.id, dbName, collectionName },
            commit
          );
          const live = this.runs.get(key);
          if (live && result.written) live.savedSchema = true;
          return result.schema;
        },
        syncTree: async () => {
          // The tree's own refresh lists it if missing; the scan never waits for it.
          const listed = this.deps.catalogModel.getListing(connection.id, 'collections', dbName);
          if (listed.state === 'complete' || listed.state === 'stale') return;
          void this.deps.refreshCollections(connection, dbName).catch((error) => {
            logger.info({ error }, 'Database Map: the tree could not list this database');
          });
        },
        queryCode: () => this.queryCode(connection.id, dbName),
        onChange: () => this.onRunChange(key),
        now: this.deps.now,
        newId: this.deps.newId
      },
      ...(continuing
        ? {
            resumeFrom: {
              id: continuing.id,
              startedAt: continuing.startedAt,
              done: continuing.checkpoint?.done ?? [],
              facts: (continuing.collections as Record<string, CollectionFacts> | null) ?? {},
              summary: continuing.summary as ScanSummary | null
            }
          }
        : {}),
      ...(input.only ? { only: input.only } : {})
    });

    const now = this.deps.now();
    if (continuing) {
      // A Resume stores its options for the next map tab. A one-collection retry does not.
      const kept = input.resume && !input.only ? { options: input.options } : {};
      const patch = { status: 'running' as const, finishedAt: null, ...kept };
      await this.deps.repository.updateScan(run.id, patch, now);
    } else {
      await this.deps.repository.insertScan(
        {
          id: run.id,
          connectionId: connection.id,
          dbName,
          status: 'running',
          // A fresh one-collection row keeps the last scan's options.
          options: input.only ? (last?.options ?? null) : input.options,
          checkpoint: { done: [] },
          collections: {},
          summary: null,
          startedAt: run.startedAt,
          finishedAt: null
        },
        now
      );
    }

    const operationId = `databaseMap:${nanoid()}`;
    this.deps.operationsModel.register(operationId, () => run.stop('user'), {
      kind: 'databaseMap',
      title: `Database Map: ${dbName}`,
      connectionId: connection.id,
      // An edit of the client stops the scan (`stopProfileWork`); its client is of this revision.
      ...revisionOf(connection),
      determinate: true,
      quiet: true,
      progressDescription: 'Starting the scan…',
      ...(input.tabId ? { tabId: input.tabId } : {})
    });
    const live: LiveRun = { run, operationId, lastBroadcast: 0, savedSchema: false };
    this.runs.set(key, live);
    this.broadcast(connection.id, dbName);

    void run.run().finally(() => this.onRunEnd(key, live));
    return { scanId: run.id };
  }

  /** Stop the running scan of a database. Settles its footer row the way the footer's Cancel does. */
  stopScan(connectionId: string, dbName: string): boolean {
    const live = this.runs.get(keyOf(connectionId, dbName));
    if (!live) return false;
    if (!this.deps.operationsModel.stop(live.operationId)) live.run.stop('user');
    return true;
  }

  /**
   * Delete a database's scans and found relationships; `keepDecisions` keeps verdicts and hidden
   * findings. `null` while a scan runs, since it writes back.
   */
  async deleteMap(params: {
    connectionId: string;
    dbName: string;
    keepDecisions: boolean;
  }): Promise<{ scans: number; relationships: number } | null> {
    const { connectionId, dbName, keepDecisions } = params;
    const key = keyOf(connectionId, dbName);
    if (this.runs.has(key) || this.starting.has(key)) return null;
    const scans = await this.deps.repository.deleteScans(connectionId, dbName);
    const relationships = await this.deps.repository.deleteRelationships(
      connectionId,
      dbName,
      keepDecisions
    );
    if (!keepDecisions) this.deps.kv.set(hiddenKey(connectionId, dbName), '[]');
    this.broadcast(connectionId, dbName);
    return { scans, relationships };
  }

  private onRunChange(key: string): void {
    const live = this.runs.get(key);
    if (!live) return;
    const scan = live.run.toScan();
    const { collectionsDone, collectionsTotal, current } = scan.progress;
    const percent =
      collectionsTotal > 0
        ? Math.min(99, Math.round((collectionsDone / collectionsTotal) * 100))
        : 0;
    this.deps.operationsModel.updateProgress(
      live.operationId,
      percent,
      describeCurrent(current, scan)
    );
    const now = this.deps.now();
    if (now - live.lastBroadcast >= BROADCAST_EVERY_MS) {
      live.lastBroadcast = now;
      this.broadcast(live.run.connectionId, live.run.dbName);
    }
  }

  private onRunEnd(key: string, live: LiveRun): void {
    this.runs.delete(key);
    const { run, operationId } = live;
    const operations = this.deps.operationsModel;
    const scan = run.toScan();
    if (run.status === 'failed') {
      operations.markAsFailed(operationId, scan.error?.message ?? 'The scan failed');
      scheduleOperationRemoval(operations, operationId);
    } else {
      const found = scan.found.verified + scan.found.likely;
      operations.updateProgress(
        operationId,
        99,
        run.status === 'finished'
          ? `${found} ${found === 1 ? 'reference' : 'references'} in ${scan.progress.collectionsTotal} collections`
          : `Stopped after ${scan.progress.collectionsDone} of ${scan.progress.collectionsTotal} collections`
      );
      operations.complete(operationId);
    }
    if (live.savedSchema) this.deps.broadcast({ type: 'connectionTree:invalidate' });
    void this.pruneScans(run.connectionId, run.dbName)
      .catch((error) => logger.warn({ error }, 'Database Map: pruning old scans failed'))
      .finally(() => this.broadcast(run.connectionId, run.dbName));
  }

  private broadcast(connectionId: string, dbName: string): void {
    this.deps.broadcast({ type: 'databaseMap:updated', payload: { connectionId, dbName } });
  }

  private async storedSchemas(
    connectionId: string,
    dbName: string
  ): Promise<Map<string, CollectionSchema>> {
    const cached = await this.deps.catalogModel.getDbSchemas({ connectionId, dbName });
    return new Map(
      cached.filter((c) => c.schema.sampleSize > 0).map((c) => [c.collectionName, c.schema])
    );
  }

  /** The saved queries and the history of this database, for the `$lookup` miner. */
  private async queryCode(
    connectionId: string,
    dbName: string
  ): Promise<{ code: string; where: string }[]> {
    const out: { code: string; where: string }[] = [];
    try {
      for (const favorite of await this.deps.favoriteQueriesModel.getAll()) {
        if (
          favorite.type !== 'query' ||
          favorite.connectionId !== connectionId ||
          favorite.dbName !== dbName
        )
          continue;
        out.push({ code: favorite.code, where: favorite.name });
      }
      // Every stored query of this database: the miner reads them, nothing shows them.
      const history = this.deps.operationLogsModel.queryRequests({
        connectionId,
        database: dbName,
        limit: HISTORY_ROWS,
        window: undefined
      });
      for (const code of history) {
        if (code.includes('$lookup')) out.push({ code, where: 'history' });
      }
    } catch (error) {
      logger.warn({ error }, 'Database Map: reading saved queries and history failed');
    }
    return out;
  }

  /** Snapshots newest first, and what is new since `baselineId` or the one before. */
  async history(
    connectionId: string,
    dbName: string,
    baselineId: string | undefined,
    hidden: ReadonlySet<string> = new Set(this.hiddenFindings(connectionId, dbName))
  ): Promise<{ history: DatabaseMapHistory; findings: DatabaseMapFinding[] }> {
    const rows = (await this.deps.repository.listScans(connectionId, dbName, SNAPSHOTS_KEPT))
      .map((row) => ({ row, snapshot: readSnapshot(row.snapshot) }))
      .filter((entry) => entry.snapshot && entry.row.finishedAt);
    const snapshots = rows.map(({ row }) => ({
      scanId: row.id,
      takenAt: new Date(row.finishedAt ?? row.startedAt).toISOString()
    }));
    const [current] = rows;
    const baseline = baselineId
      ? rows.find((entry) => entry.row.id === baselineId && entry !== current)
      : rows[1];
    if (!current?.snapshot || !baseline?.snapshot) {
      return { history: { snapshots }, findings: [] };
    }
    const baselineAt = new Date(baseline.row.finishedAt ?? baseline.row.startedAt).toISOString();
    return {
      history: { snapshots, baseline: { scanId: baseline.row.id, takenAt: baselineAt } },
      findings: newlySeen(current.snapshot, baseline.snapshot, baselineAt).map(
        (finding) => ({ ...finding, hidden: hidden.has(finding.id) }) as DatabaseMapFinding
      )
    };
  }

  /** Keep the newest `SNAPSHOTS_KEPT` scans of a database; the older rows go. */
  private async pruneScans(connectionId: string, dbName: string): Promise<void> {
    const rows = await this.deps.repository.listScans(connectionId, dbName, SNAPSHOTS_KEPT + 50);
    for (const row of rows.slice(SNAPSHOTS_KEPT)) await this.deps.repository.deleteScan(row.id);
  }

  /** The findings hidden in a database, for a map provider that builds its own. */
  hiddenFindingIds(connectionId: string, dbName: string): ReadonlySet<string> {
    return new Set(this.hiddenFindings(connectionId, dbName));
  }

  /** For a provider that saves its map as one row. */
  get mapRows(): Pick<
    DatabaseMapRepository,
    | 'latestScan'
    | 'insertScan'
    | 'updateScan'
    | 'deleteScans'
    | 'listRelationships'
    | 'getRelationship'
    | 'upsertMeasured'
    | 'addRelationship'
    | 'deleteRelationship'
  > {
    return this.deps.repository;
  }

  /** Tell the windows that a database's map changed, for a provider's own writes. */
  mapChanged(connectionId: string, dbName: string): void {
    this.broadcast(connectionId, dbName);
  }

  private hiddenFindings(connectionId: string, dbName: string): string[] {
    try {
      const raw = this.deps.kv.get(hiddenKey(connectionId, dbName));
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }

  /** Hide a finding, or show it again. A hidden finding stays hidden across scans. */
  setFindingHidden(params: {
    connectionId: string;
    dbName: string;
    findingId: string;
    hidden: boolean;
  }): void {
    const ids = this.hiddenFindings(params.connectionId, params.dbName).filter(
      (id) => id !== params.findingId
    );
    if (params.hidden) ids.push(params.findingId);
    this.deps.kv.set(
      hiddenKey(params.connectionId, params.dbName),
      JSON.stringify(ids.slice(-HIDDEN_FINDINGS_MAX))
    );
    this.broadcast(params.connectionId, params.dbName);
  }

  async setVerdict(params: {
    connectionId: string;
    dbName: string;
    relationshipId: string;
    verdict: RelationshipVerdict | null;
    origin: 'user' | 'mcp';
    /** The assistant, for an MCP write. */
    mcpClient?: string;
  }): Promise<DatabaseMapRelationship | null> {
    const relationship = await this.deps.repository.getRelationship(params.relationshipId);
    if (
      !relationship ||
      relationship.connectionId !== params.connectionId ||
      relationship.dbName !== params.dbName
    ) {
      return null;
    }
    await this.deps.repository.setVerdict(
      params.relationshipId,
      params.verdict,
      params.origin,
      this.deps.now(),
      params.mcpClient
    );
    this.broadcast(params.connectionId, params.dbName);
    const updated = await this.deps.repository.getRelationship(params.relationshipId);
    return updated;
  }

  /**
   * A person's is confirmed; an assistant's is Likely until confirmed. Its values are checked once.
   */
  async addRelationship(params: {
    connection: ConnectionData;
    dbName: string;
    source: RelationshipEnd;
    target: RelationshipEnd;
    origin: 'user' | 'mcp';
    note?: string;
    mcpClient?: string;
    /** The entry's `databaseMap` feature: the check's client comes from it. */
    clients: MapClients;
    /** The request's signal: it stops the check. */
    signal?: AbortSignal;
  }): Promise<DatabaseMapRelationship | null> {
    const { connection, dbName, source, target } = params;
    const evidence = await this.checkOnce(connection, dbName, source, target, {
      clients: params.clients,
      signal: params.signal ?? new AbortController().signal
    });
    const scored = evidence
      ? scoreRelationship({
          evidence,
          targetPath: target.path,
          valueType: evidence.values?.valueType ?? 'ObjectId'
        })
      : { score: 0, tier: null };
    const id = await this.deps.repository.addRelationship({
      id: this.deps.newId(),
      connectionId: connection.id,
      dbName,
      source,
      target,
      origin: params.origin,
      measured: { tier: scored.tier ?? 'likely', score: scored.score, evidence },
      verdict: params.origin === 'user' ? 'confirmed' : null,
      ...(params.note ? { note: params.note } : {}),
      ...(params.mcpClient ? { mcpClient: params.mcpClient } : {}),
      now: this.deps.now()
    });
    this.broadcast(connection.id, dbName);
    return this.deps.repository.getRelationship(id);
  }

  /** A scan-found relationship is dismissed instead, so it does not return. */
  async removeRelationship(params: {
    connectionId: string;
    dbName: string;
    relationshipId: string;
    origin: 'user' | 'mcp';
    mcpClient?: string;
  }): Promise<boolean> {
    const relationship = await this.deps.repository.getRelationship(params.relationshipId);
    if (
      !relationship ||
      relationship.connectionId !== params.connectionId ||
      relationship.dbName !== params.dbName
    ) {
      return false;
    }
    if (relationship.origin === 'scan') {
      await this.deps.repository.setVerdict(
        params.relationshipId,
        'dismissed',
        params.origin,
        this.deps.now(),
        params.mcpClient
      );
    } else {
      await this.deps.repository.deleteRelationship(params.relationshipId);
    }
    this.broadcast(params.connectionId, params.dbName);
    return true;
  }

  /** Sample the field and look the values up; an ended configuration or stop records nothing. */
  private async checkOnce(
    connection: ConnectionData,
    dbName: string,
    source: RelationshipEnd,
    target: RelationshipEnd,
    run: { clients: MapClients; signal: AbortSignal }
  ): Promise<RelationshipEvidence | null> {
    let lease: AdminClientLease | null = null;
    try {
      lease = await run.clients.openClient(connection, run.signal);
      const db = lease.client.db(dbName);
      const documents = await db
        .collection(source.collection)
        .find(
          { [source.path]: { $exists: true } },
          { projection: { [source.path]: 1 }, maxTimeMS: SCAN_LIMITS.commandMs }
        )
        .limit(SCAN_LIMITS.valuesPerCandidate * 2)
        .toArray();
      const sample = collectValueSample(documents, { maxPaths: 8 }).find(
        (p) => p.path === source.path
      );
      const valueType = sample ? dominantReferenceType(sample) : null;
      const values =
        sample && valueType ? sample.values.slice(0, SCAN_LIMITS.valuesPerCandidate) : [];
      const found = values.length
        ? await db
            .collection(target.collection)
            .distinct(
              target.path,
              { [target.path]: { $in: values } },
              { maxTimeMS: SCAN_LIMITS.commandMs }
            )
        : [];
      // A stop that lands with a command's answer: the client is closed, but the answer came.
      run.signal.throwIfAborted();
      const name =
        nameCandidates(source.collection, source.path, [target.collection])[0]?.match ?? 'none';
      return {
        ...(values.length
          ? {
              values: {
                tested: values.length,
                matched: countMatched(values, found),
                valueType: valueType ?? 'ObjectId',
                checkedAt: new Date(this.deps.now()).toISOString()
              }
            }
          : { valuesUnknown: 'not-checked' as const }),
        rivals: [],
        rivalsChecked: 0,
        nameMatch: name,
        sourceTypes: { ...(sample?.types ?? {}) },
        queryUses: 0,
        querySources: [],
        dbRef: false,
        presence: { documents: sample?.documents ?? 0, sampled: documents.length }
      };
    } catch (error) {
      logger.info(
        { error: classifyError(error) },
        'Database Map: checking an added relationship failed'
      );
      return null;
    } finally {
      if (lease) await lease.release().catch(() => {});
    }
  }
}

function pick<K extends string>(key: K, value: number | undefined): Partial<Record<K, number>> {
  return value === undefined || Number.isNaN(value) ? {} : ({ [key]: value } as Record<K, number>);
}
