/**
 * One Database Map scan of one database.
 *
 * The rules it keeps:
 *
 * - **One client for the whole run, and one command at a time.** Every command carries
 *   `maxTimeMS` (`SCAN_LIMITS.commandMs`), and the whole scan has a deadline
 *   (`ScanOptions.deadlineSeconds`). A stop, from the footer, from closing the tab or from the
 *   deadline, closes the client, so the command in flight ends too.
 * - **A collection is one unit of work.** Sample it, generate its candidates, check them, store
 *   its relationships, add it to the checkpoint, then forget its documents and values. So nothing
 *   sampled is ever stored, and Resume starts again at the first unfinished collection.
 * - **A collection that does not answer is `unknown`, never "no references".** Its stored
 *   relationships are left as they were. A check that does not answer keeps the evidence an
 *   earlier scan found.
 * - **Views are read from their definitions and never sampled**, and GridFS chunks are not
 *   sampled either: the `files_id` reference is a convention.
 * - The scan writes `collections.schema` when it sampled more documents than the stored schema
 *   was built from.
 */

import type {
  CollectionScanStatus,
  DatabaseMapScan,
  ScanGap,
  ScanOptions,
  ScanStatus
} from '@shared/databaseMap/databaseMap';
import { NO_DEADLINE, SCAN_LIMITS } from '@shared/databaseMap/databaseMap';
import type { MongoClient } from 'mongodb';
import type { CollectionSchema, ConnectionData } from '../../connections/connectionsModel';
import { logger } from '../../platform/logger';
import type { AdminClientLease } from '../../providers/mongodb/client/adminClients';
import {
  analyzeDocumentsWithLimit,
  collectValueSample,
  promoteDocument,
  sampleCollection
} from '../../providers/mongodb/schema/schemaSampling';
import type { SchemaCommit } from '../../providers/mongodb/schema/schemaStore';
import type { DatabaseMapRepository, MeasuredRelationship } from '../databaseMapRepository';
import { buildSnapshot, type FieldCounts, type ScanSnapshot } from '../history';
import { fieldTypes } from '../mapFields';
import {
  buildCandidates,
  type Candidate,
  type CollectionInfo,
  fieldsGap,
  groupByPath,
  limitPaths
} from './candidates';
import { indexLookups, type LookupUse, lookupsInCode, lookupsInPipeline } from './lookupUsage';
import { type CollectionObservations, observeDocuments } from './observations';
import { type ReadFacts, readCollection } from './readCollection';
import {
  buildEvidence,
  type CheckOutcome,
  type CommandResult,
  checkCandidate,
  probeRivals,
  type RunDistinct,
  rivalsOf,
  scoreCandidate
} from './scanChecks';

/** Per-collection facts a scan keeps in its row, so the tab can show them without a server. */
export type CollectionFacts = ReadFacts & {
  kind: CollectionInfo['kind'];
  sampled?: number;
  status: CollectionScanStatus;
  gap?: string;
  /** What the sample showed, for the Findings view. Counts only. */
  observations?: CollectionObservations;
  /** Per field, the documents that held it and each type: what a snapshot keeps. */
  fieldStats?: Record<string, FieldCounts>;
};

export type ScanSummary = Pick<
  DatabaseMapScan,
  'progress' | 'budget' | 'found' | 'gaps' | 'error'
> & {
  /** The run time of the runs so far. A row from 1.14.0 has none. */
  elapsedMs?: number;
};

export type ScanRunDeps = {
  repository: DatabaseMapRepository;
  /**
   * A connected client for this scan alone (the admin role). An abort of `signal`
   * closes it, so a stop ends a pending command; the run releases it on every exit.
   */
  openClient: (connection: ConnectionData, signal: AbortSignal) => Promise<AdminClientLease>;
  /** The stored schemas of the database, as the connection tree caches them. */
  storedSchemas: () => Promise<Map<string, CollectionSchema>>;
  /** Commits through the schema store, which keeps the user's curation. Returns what it stored. */
  saveSchema: (collectionName: string, commit: SchemaCommit) => Promise<CollectionSchema>;
  /** Refresh the connection tree's collection list from the scan's own `listCollections`. */
  syncTree: (listed: readonly { name: string }[]) => Promise<void>;
  /** Saved queries and history of this database, as code, with where each came from. */
  queryCode: () => Promise<{ code: string; where: string }[]>;
  /** Called after each collection and at the end. The model throttles the broadcast. */
  onChange: () => void;
  now: () => number;
  newId: () => string;
};

/** An error the driver or the server raised, sorted into what the tab says about it. */
export function classifyError(error: unknown): 'timeout' | 'unauthorized' | 'error' {
  const e = error as { code?: unknown; codeName?: unknown; message?: unknown } | undefined;
  const codeName = typeof e?.codeName === 'string' ? e.codeName : '';
  const message = typeof e?.message === 'string' ? e.message : '';
  if (e?.code === 50 || codeName === 'MaxTimeMSExpired' || /exceeded time limit/i.test(message)) {
    return 'timeout';
  }
  if (e?.code === 13 || codeName === 'Unauthorized' || /not authorized/i.test(message)) {
    return 'unauthorized';
  }
  return 'error';
}

export class ScanRun {
  readonly id: string;
  readonly connectionId: string;
  readonly dbName: string;
  readonly options: ScanOptions;
  readonly startedAt: number;
  status: ScanStatus = 'running';

  private readonly connection: ConnectionData;
  private readonly deps: ScanRunDeps;
  private readonly deadlineAt: number;
  /** When this run started. `startedAt` stays the first run's start. */
  private readonly runStartedAt: number;
  /** The run time of the earlier runs of a resumed scan. */
  private readonly elapsedBefore: number;
  private lease: AdminClientLease | null = null;
  /** A stop aborts it: the open stops, and the lease closes the client. */
  private readonly abort = new AbortController();
  private stopRequested: 'user' | 'deadline' | null = null;
  private stopCursor: (() => void) | null = null;

  private readonly done: Set<string>;
  private readonly only: Set<string> | null;
  private readonly facts: Record<string, CollectionFacts>;
  private summary: ScanSummary;
  private finishedAt: number | null = null;
  private snapshot: ScanSnapshot | null = null;

  constructor(params: {
    connection: ConnectionData;
    dbName: string;
    options: ScanOptions;
    deps: ScanRunDeps;
    /** A stopped scan to continue: its checkpoint, facts and budget carry over. */
    resumeFrom?: {
      id: string;
      startedAt: number;
      done: string[];
      facts: Record<string, CollectionFacts>;
      summary: ScanSummary | null;
    };
    /**
     * Scan only these collections, into the scan it resumes: "Scan this collection" and "Retry"
     * on a gap. Every other collection keeps what the last scan found.
     */
    only?: string[];
  }) {
    this.connection = params.connection;
    this.connectionId = params.connection.id;
    this.dbName = params.dbName;
    this.options = params.options;
    this.deps = params.deps;
    const resume = params.resumeFrom;
    const now = params.deps.now();
    this.id = resume?.id ?? params.deps.newId();
    this.startedAt = resume?.startedAt ?? now;
    this.runStartedAt = now;
    this.deadlineAt =
      params.options.deadlineSeconds === NO_DEADLINE
        ? Number.POSITIVE_INFINITY
        : now + params.options.deadlineSeconds * 1000;
    this.only = params.only ? new Set(params.only) : null;
    this.done = new Set((resume?.done ?? []).filter((name) => !this.only?.has(name)));
    this.facts = resume?.facts ?? {};
    const carried = resume?.summary;
    this.elapsedBefore = carried?.elapsedMs ?? 0;
    this.summary = {
      progress: { collectionsDone: this.done.size, collectionsTotal: 0 },
      budget: {
        valuesChecked: carried?.budget.valuesChecked ?? 0,
        valuesBudget: SCAN_LIMITS.valuesPerScan,
        commands: carried?.budget.commands ?? 0,
        ...(carried?.budget.slowest ? { slowest: carried.budget.slowest } : {})
      },
      found: { verified: 0, likely: 0 },
      // A resumed scan keeps the gaps of the collections it finished, and drops the rest: the
      // collections still to do are about to be tried again, and a deadline gap is now old. A
      // gap from pass 1 stays while its read does, because pass 1 does not read it again.
      gaps: (carried?.gaps ?? []).filter(
        (gap) =>
          gap.kind !== 'deadline' &&
          (!gap.collection ||
            this.done.has(gap.collection) ||
            (gap.command === 'listIndexes' && this.keepsRead(gap.collection)))
      )
    };
    if (this.only) {
      for (const name of this.only) {
        const facts = this.facts[name];
        if (facts) this.facts[name] = { ...facts, status: 'pending', gap: undefined };
      }
    }
  }

  /** The live state, in the shape `databaseMap.get` answers. */
  toScan(): DatabaseMapScan {
    const remaining = Object.entries(this.facts).filter(
      ([name, facts]) => facts.kind !== 'view' && !this.done.has(name) && facts.status !== 'skipped'
    ).length;
    return {
      id: this.id,
      status: this.status,
      options: this.options,
      startedAt: new Date(this.startedAt).toISOString(),
      ...(this.finishedAt ? { finishedAt: new Date(this.finishedAt).toISOString() } : {}),
      elapsedMs: this.elapsed(),
      progress: this.summary.progress,
      budget: this.summary.budget,
      found: this.summary.found,
      gaps: this.summary.gaps,
      ...(this.summary.error ? { error: this.summary.error } : {}),
      remaining
    };
  }

  get collectionFacts(): Readonly<Record<string, CollectionFacts>> {
    return this.facts;
  }

  /** The run time of the earlier runs, and of this run up to now or to its end. */
  private elapsed(): number {
    return this.elapsedBefore + ((this.finishedAt ?? this.deps.now()) - this.runStartedAt);
  }

  /** Pass 1 read the collection in an earlier run, and this run does not read it again. */
  private keepsRead(name: string): boolean {
    return this.facts[name]?.read === true && !this.only?.has(name);
  }

  /** Stop the scan. What is done is kept, and the checkpoint lets Resume carry on. */
  stop(reason: 'user' | 'deadline' = 'user'): void {
    if (this.status !== 'running' || this.stopRequested) return;
    this.stopRequested = reason;
    this.stopCursor?.();
    this.abort.abort();
  }

  private get stopped(): boolean {
    if (!this.stopRequested && this.deps.now() >= this.deadlineAt) this.stop('deadline');
    return this.stopRequested !== null;
  }

  /** Run one command: counted, timed, and sorted into ok, timeout, unauthorized or error. */
  private async command<T>(
    collection: string | undefined,
    run: () => Promise<T>
  ): Promise<CommandResult<T>> {
    if (this.stopped) return { ok: false, kind: 'stopped', message: 'Stopped' };
    const startedAt = this.deps.now();
    this.summary.budget.commands += 1;
    try {
      const value = await run();
      this.noteDuration(collection, startedAt);
      return { ok: true, value };
    } catch (error) {
      this.noteDuration(collection, startedAt);
      if (this.stopRequested) return { ok: false, kind: 'stopped', message: 'Stopped' };
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, kind: classifyError(error), message };
    }
  }

  private noteDuration(collection: string | undefined, startedAt: number): void {
    const ms = this.deps.now() - startedAt;
    const slowest = this.summary.budget.slowest;
    if (collection && (!slowest || ms > slowest.ms)) {
      this.summary.budget.slowest = { ms, collection };
    }
  }

  private gap(gap: ScanGap): void {
    this.summary.gaps.push(gap);
  }

  private setCurrent(current: NonNullable<ScanSummary['progress']['current']> | undefined): void {
    this.summary.progress = { ...this.summary.progress, current };
    this.deps.onChange();
  }

  async run(): Promise<void> {
    try {
      await this.runInner();
    } catch (error) {
      logger.error({ error, dbName: this.dbName }, 'Database Map scan failed');
      if (this.status === 'running') {
        this.status = this.stopRequested ? 'stopped' : 'failed';
        if (this.status === 'failed') {
          this.summary.error = { message: error instanceof Error ? error.message : String(error) };
        }
      }
    } finally {
      if (this.lease) await this.lease.release().catch(() => {});
      this.lease = null;
      this.finishedAt = this.deps.now();
      this.summary.progress = { ...this.summary.progress, current: undefined };
      if (this.status === 'finished') {
        this.snapshot = buildSnapshot(this.facts);
      }
      await this.refreshFound().catch(() => {});
      await this.persist().catch((error) =>
        logger.warn({ error }, 'Database Map: saving the scan failed')
      );
      this.deps.onChange();
    }
  }

  private async runInner(): Promise<void> {
    const opened = await this.command(undefined, () =>
      this.deps.openClient(this.connection, this.abort.signal)
    );
    if (!opened.ok) {
      if (opened.kind === 'stopped') return this.end();
      this.status = 'failed';
      this.summary.error = { message: opened.message, command: 'connect' };
      return;
    }
    this.lease = opened.value;
    const db = opened.value.client.db(this.dbName);

    const listed = await this.command(undefined, () =>
      db
        .listCollections(
          {},
          { nameOnly: false, authorizedCollections: true, maxTimeMS: SCAN_LIMITS.commandMs }
        )
        .toArray()
    );
    if (!listed.ok) {
      if (listed.kind === 'stopped') return this.end();
      this.status = 'failed';
      this.summary.error = { message: listed.message, command: 'listCollections' };
      return;
    }

    type Listed = {
      name: string;
      type?: string;
      options?: { viewOn?: string; pipeline?: unknown };
    };
    await this.deps.syncTree(listed.value as Listed[]);
    const entries = (listed.value as Listed[])
      .filter((entry) => !entry.name.startsWith('system.'))
      .sort((a, b) => a.name.localeCompare(b.name));
    const kindOf = (entry: Listed): CollectionInfo['kind'] =>
      entry.type === 'view' ? 'view' : entry.type === 'timeseries' ? 'timeseries' : 'collection';

    const lookups: LookupUse[] = [];
    for (const entry of entries) {
      if (entry.type === 'view' && entry.options?.viewOn) {
        lookups.push(
          ...lookupsInPipeline(entry.options.viewOn, entry.options.pipeline, `view ${entry.name}`)
        );
      }
    }
    for (const { code, where } of await this.deps.queryCode())
      lookups.push(...lookupsInCode(code, where));
    const lookupIndex = indexLookups(lookups);

    const schemas = await this.deps.storedSchemas();
    const infos = new Map<string, CollectionInfo>();
    for (const entry of entries) {
      const previous = this.facts[entry.name];
      this.facts[entry.name] = {
        ...previous,
        kind: kindOf(entry),
        status: this.done.has(entry.name)
          ? (previous?.status ?? 'done')
          : entry.type === 'view'
            ? 'skipped'
            : 'pending'
      };
      infos.set(entry.name, {
        name: entry.name,
        kind: kindOf(entry),
        fieldTypes: fieldTypes(schemas.get(entry.name))
      });
    }
    for (const name of Object.keys(this.facts)) {
      if (!infos.has(name)) delete this.facts[name];
    }
    const sampled = entries.filter((entry) => kindOf(entry) !== 'view');
    // A collection dropped since the checkpoint is not done any more; it is not there at all.
    for (const name of [...this.done]) if (!infos.has(name)) this.done.delete(name);
    this.summary.progress = {
      collectionsDone: this.only ? 0 : this.done.size,
      collectionsTotal: this.only
        ? sampled.filter((e) => this.only?.has(e.name)).length
        : sampled.length
    };
    this.deps.onChange();

    // Pass 1: size and indexes of every collection, which every candidate's target reads. A
    // resume uses what an earlier run read. On a slow link pass 1 alone can use the whole time
    // limit, and a Resume that read every collection again then never got to pass 2.
    for (const entry of sampled) {
      if (this.keepsRead(entry.name)) {
        const info = infos.get(entry.name);
        const indexes = this.facts[entry.name]?.indexes;
        if (info && indexes) info.indexes = indexes;
        continue;
      }
      const facts = this.facts[entry.name];
      if (!facts) continue;
      if (this.stopped) return this.end();
      this.setCurrent({ collection: entry.name, step: 'reading' });
      await readCollection(db.collection(entry.name), facts, infos.get(entry.name), {
        command: (run) => this.command(entry.name, run),
        gap: (gap) => this.gap(gap),
        now: this.deps.now
      });
    }

    // Pass 2: one collection at a time, as one unit of work.
    const context = { collections: [...infos.values()], lookups: lookupIndex };
    const existing = new Map(
      (await this.deps.repository.listRelationships(this.connectionId, this.dbName)).map((r) => [
        `${r.source.collection}\u0000${r.source.path}\u0000${r.target.collection}\u0000${r.target.path}`,
        r
      ])
    );
    for (const entry of sampled) {
      if (this.done.has(entry.name)) continue;
      if (this.only && !this.only.has(entry.name)) continue;
      if (this.stopped) return this.end();
      await this.scanCollection(db, entry.name, infos, context, schemas, existing);
      // Still pending means a stop cut it short: it is not done, and Resume starts there.
      if (this.facts[entry.name]?.status === 'pending') return this.end();
      this.done.add(entry.name);
      this.summary.progress = {
        ...this.summary.progress,
        collectionsDone: this.summary.progress.collectionsDone + 1
      };
      await this.refreshFound();
      await this.persist();
      this.deps.onChange();
    }
    this.end();
  }

  /** Settle the status after the loop: stopped when a stop cut it short, finished otherwise. */
  private end(): void {
    if (this.status !== 'running') return;
    if (this.stopRequested === 'deadline') {
      this.gap({
        kind: 'deadline',
        message: `The scan reached its ${Math.round(this.options.deadlineSeconds / 60)}-minute limit. Resume carries on from here.`
      });
    }
    this.status = this.stopRequested ? 'stopped' : 'finished';
  }

  private async scanCollection(
    db: ReturnType<MongoClient['db']>,
    name: string,
    infos: Map<string, CollectionInfo>,
    context: { collections: CollectionInfo[]; lookups: ReturnType<typeof indexLookups> },
    schemas: Map<string, CollectionSchema>,
    existing: Map<string, import('@shared/databaseMap/databaseMap').DatabaseMapRelationship>
  ): Promise<void> {
    const facts = this.facts[name];
    if (!facts) return;
    const gridFsChunks = name.endsWith('.chunks');
    let samples: ReturnType<typeof collectValueSample> = [];
    let sampledCount = 0;
    let pathLimitReached = false;

    if (!gridFsChunks && (facts.documents ?? 1) > 0) {
      const byBytes =
        facts.avgSize && facts.avgSize > 0
          ? Math.max(1, Math.floor(SCAN_LIMITS.bytesPerCollection / facts.avgSize))
          : this.options.sampleSize;
      const size = Math.min(this.options.sampleSize, byBytes);
      this.setCurrent({ collection: name, step: 'sampling', done: 0, total: size });
      let lastReport = 0;
      const sampledAt = new Date(this.deps.now()).toISOString();
      const sampled = await this.command(name, () =>
        sampleCollection(db.collection(name), size, {
          // Raw, so the schema it saves carries real type names; the checks below read a
          // promoted copy, which is what they were written against.
          promoteValues: false,
          maxBytes: SCAN_LIMITS.bytesPerCollection,
          maxTimeMS: SCAN_LIMITS.commandMs,
          batchSize: 25,
          setStop: (stop) => {
            this.stopCursor = stop;
          },
          onDocument: (count) => {
            if (count - lastReport >= 10 || count === size) {
              lastReport = count;
              this.setCurrent({ collection: name, step: 'sampling', done: count, total: size });
            }
          }
        })
      );
      this.stopCursor = null;
      if (!sampled.ok) {
        if (sampled.kind === 'stopped') return;
        facts.status = 'unknown';
        facts.gap =
          sampled.kind === 'timeout'
            ? `It did not answer within ${SCAN_LIMITS.commandMs / 1000} seconds.`
            : sampled.kind === 'unauthorized'
              ? 'This login may not read it.'
              : sampled.message;
        this.gap({
          collection: name,
          kind: sampled.kind,
          command: 'aggregate',
          message: facts.gap
        });
        return;
      }
      if (sampled.value.cancelled) return;
      const raw = sampled.value.documents;
      const documents = raw.map(promoteDocument);
      sampledCount = documents.length;
      facts.sampled = sampledCount;

      const stored = schemas.get(name);
      if (raw.length > 0 && raw.length > (stored?.sampleSize ?? 0)) {
        const analysis = analyzeDocumentsWithLimit(raw);
        const commit: SchemaCommit = {
          fields: analysis.fields,
          sampleSize: raw.length,
          sampledAt,
          origin: 'databaseMap',
          onlyIfLarger: true,
          ...(facts.documents !== undefined ? { documentCount: facts.documents } : {}),
          ...(analysis.pathLimit !== undefined ? { pathLimit: analysis.pathLimit } : {})
        };
        const schema = await this.deps.saveSchema(name, commit).catch((error) => {
          logger.warn({ error, name }, 'Database Map: saving the sampled schema failed');
          return { fields: analysis.fields, sampleSize: raw.length, analyzedAt: sampledAt };
        });
        schemas.set(name, schema);
        const info = infos.get(name);
        if (info) info.fieldTypes = fieldTypes(schema);
      }
      samples = collectValueSample(documents, {
        onPathLimit: () => {
          pathLimitReached = true;
        }
      });
      const { fields, ...observations } = observeDocuments(documents);
      facts.observations = Object.keys(observations).length ? observations : undefined;
      facts.fieldStats = fields;
    }

    // The likeliest references first, `SCAN_LIMITS.fieldsPerCollection` of them, and a gap for the rest.
    const selection = limitPaths(buildCandidates(name, samples, context));
    const candidates = selection.candidates;
    const skipped = fieldsGap(name, selection, pathLimitReached);
    if (skipped) this.gap(skipped);
    const runDistinct: RunDistinct = (target, path, values) =>
      this.command(target, () =>
        db
          .collection(target)
          .distinct(
            path,
            { [path]: { $in: values as unknown[] } },
            { maxTimeMS: SCAN_LIMITS.commandMs }
          )
      );
    const checked: { candidate: Candidate; outcome: CheckOutcome }[] = [];
    for (const candidate of candidates) {
      if (this.stopped) return;
      this.setCurrent({
        collection: name,
        step: 'checking',
        path: candidate.sourcePath,
        target: candidate.target,
        done: 0,
        total: candidate.values.length
      });
      const outcome = candidate.gridFs
        ? ({ kind: 'unknown', reason: 'not-checked' } as const)
        : await checkCandidate(candidate, infos.get(candidate.target), {
            verify: this.options.verify,
            runDistinct,
            budget: this.budget(),
            now: this.deps.now
          });
      if (outcome.kind !== 'dropped') checked.push({ candidate, outcome });
    }
    if (this.stopped) return;

    const kept: MeasuredRelationship[] = [];
    for (const group of groupByPath(checked.map((c) => c.candidate)).values()) {
      const entries = checked.filter((c) => group.includes(c.candidate));
      for (const { candidate, outcome } of entries) {
        const key = `${name}\u0000${candidate.sourcePath}\u0000${candidate.target}\u0000${candidate.targetPath}`;
        const before = existing.get(key);
        // A check that did not answer, or that the budget left undone, keeps what an earlier check
        // found. Before the score, because a values-only candidate with no values scores nothing,
        // and a reference the scan keeps no row for is deleted below.
        if (
          outcome.kind === 'unknown' &&
          (outcome.reason !== 'not-checked' || outcome.outOfBudget) &&
          before?.evidence?.values
        ) {
          kept.push({
            source: before.source,
            target: before.target,
            tier: before.tier,
            score: before.score,
            evidence: before.evidence
          });
          continue;
        }
        const rivals = rivalsOf(candidate, entries);
        const probed = await probeRivals(candidate, outcome, context.collections, rivals, {
          runDistinct,
          budget: this.budget(),
          stopped: () => this.stopped
        });
        const evidence = buildEvidence({
          candidate,
          outcome,
          source: infos.get(name),
          target: infos.get(candidate.target),
          sampled: sampledCount,
          rivals,
          rivalsChecked: entries.length - 1 + probed,
          ...(this.facts[candidate.target]?.documents !== undefined
            ? { targetDocuments: this.facts[candidate.target]?.documents }
            : {})
        });
        const scored = scoreCandidate(candidate, evidence);
        if (!scored) continue;
        kept.push({
          source: { collection: name, path: candidate.sourcePath },
          target: { collection: candidate.target, path: candidate.targetPath },
          tier: scored.tier,
          score: scored.score,
          evidence
        });
      }
    }

    const now = this.deps.now();
    for (const measured of kept) {
      await this.deps.repository.upsertMeasured(
        this.connectionId,
        this.dbName,
        measured,
        now,
        this.deps.newId
      );
    }
    // A relationship an earlier scan found from this collection, and this one did not, goes,
    // unless a person decided about it or added it.
    const keptKeys = new Set(
      kept.map((m) => `${m.source.path}\u0000${m.target.collection}\u0000${m.target.path}`)
    );
    for (const relationship of existing.values()) {
      if (relationship.source.collection !== name) continue;
      if (relationship.origin !== 'scan' || relationship.verdict) continue;
      const key = `${relationship.source.path}\u0000${relationship.target.collection}\u0000${relationship.target.path}`;
      if (!keptKeys.has(key)) await this.deps.repository.deleteRelationship(relationship.id);
    }
    facts.status = gridFsChunks ? 'skipped' : 'done';
  }

  private budget() {
    const budget = this.summary.budget;
    return {
      remaining: () => budget.valuesBudget - budget.valuesChecked,
      spend: (values: number) => {
        budget.valuesChecked += values;
      }
    };
  }

  private async refreshFound(): Promise<void> {
    const relationships = await this.deps.repository.listRelationships(
      this.connectionId,
      this.dbName
    );
    let verified = 0;
    let likely = 0;
    for (const r of relationships) {
      if (r.verdict === 'dismissed') continue;
      if (r.tier === 'verified' || r.verdict === 'confirmed') verified++;
      else if (r.tier === 'likely') likely++;
    }
    this.summary.found = { verified, likely };
  }

  /** Write the scan row: status, checkpoint, facts and summary. */
  async persist(): Promise<void> {
    await this.deps.repository.updateScan(
      this.id,
      {
        status: this.status,
        checkpoint: { done: [...this.done] },
        collections: this.facts,
        summary: { ...this.summary, elapsedMs: this.elapsed() },
        finishedAt: this.finishedAt,
        ...(this.snapshot ? { snapshot: this.snapshot } : {})
      },
      this.deps.now()
    );
  }
}
