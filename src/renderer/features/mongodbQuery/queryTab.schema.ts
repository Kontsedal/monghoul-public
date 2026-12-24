/**
 * The query tab's schema work: analyzing the collections its code references, keeping their
 * stored schemas fresh, and the strip under the editor that speaks about them.
 *
 * Split out of `queryTab.controller.ts`. Nothing else in the controller reads
 * this state, so the seam is the whole feature: the controller hands in the signals it already
 * derives and takes back the strip's state.
 *
 * - **A background run** (no operation id) is queued, budgeted and backed off by the sidecar
 *   (`SchemaService`). It shows no strip while it runs and never toasts; a failure only feeds the
 *   missing state's reason.
 * - **A manual run** (the strip's Analyze or Re-analyze) mints an operation id, so it gets a
 *   footer row with progress and a Cancel, the strip lists it, and a failure is toasted.
 * - **Freshness.** A referenced collection whose stored schema is due a refresh
 *   (`schemaFreshness`) is re-analyzed in the background while auto analysis is on, once per
 *   stored version. With it off, the strip offers Re-analyze for the ones with a reason.
 */

import {
  type Computed,
  type Ctx,
  computed,
  createMutation,
  createQuery,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import { catalogDescriptionsQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { dbSchemasQuery } from '@renderer/data/queries/connections/connectionTree';
import { bindFor } from '@renderer/data/queries/rootQueries';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import { MANUAL_MIN_SAMPLE } from '@renderer/features/modals/collection/schemaModal/schemaModal.helpers';
import { countSinceAnalysis, schemaFreshness } from '@shared/schemaSummary';
import { nanoid } from 'nanoid';
import type { SchemaBannerState } from './queryTab.types';

export type SchemaStripInputs = {
  tabId: string;
  connectionId: ReadSignal<string | undefined>;
  dbName: ReadSignal<string | undefined>;
  isActive: ReadSignal<boolean>;
  /** Kept reference-stable across equal refetches (`structuralShare`): the identity guard keys off it. */
  dbSchemas: ReadSignal<DbSchema[]>;
  /** Detected by the editor (db.x() + $lookup.from etc.) and by the builder's onChange. */
  collectionNames: ReadSignal<string[]>;
  /** `undefined` while the global setting is still loading, which counts as off. */
  effectiveAutoSchema: ReadSignal<boolean | undefined>;
  effectiveSampleSize: ReadSignal<number>;
  /** Set by the controller's `ctx.onDispose`. Read by `analyzeOne`'s catch. */
  isDisposed: () => boolean;
};

type StaleEntry = { name: string; reason: 'written' | 'grown' | 'old' | null; analyzedAt: string };

export function schemaStrip(
  ctx: Ctx,
  inputs: SchemaStripInputs
): { schemaBanner: Computed<SchemaBannerState> } {
  const {
    tabId,
    connectionId,
    dbName,
    isActive,
    dbSchemas,
    collectionNames,
    effectiveAutoSchema,
    effectiveSampleSize
  } = inputs;

  const analyzingCollections = signal<Set<string>>(new Set());
  const analyzeStartedAt = signal<number | null>(null);
  const elapsedSeconds = signal(0);
  const emptyCollections = signal<Set<string>>(new Set());
  /** Manual runs in flight, by collection, with their operation ids: what the strip cancels. */
  const manualRuns = signal<Map<string, string>>(new Map());
  /** Why a background run failed, by collection, so the missing state can say it. */
  const backgroundFailures = signal<Map<string, string>>(new Map());
  /**
   * Strip entries the user dismissed, by collection, with the schema version they dismissed: the
   * stored `analyzedAt`, `none` for a missing schema and `empty` for an empty collection. An
   * entry comes back once that version changes.
   */
  const dismissed = signal<Map<string, string>>(new Map());
  /** A plain `Set`: nothing renders it, so it stays out of the reactive graph. */
  const schemaAutoGen = new Set<string>();

  const collectionsWithoutSchema = computed(() =>
    collectionNames.value.filter((name) => {
      const entry = dbSchemas.value.find((s) => s.collectionName === name);
      return entry && entry.schema.fields.length === 0;
    })
  );

  /** Raw, no toast — the catch toasts only for a manual run (one with an operation id). */
  const analyzeSchemaMutation = createMutation(ctx, {
    id: 'connectionTree.analyzeSchema',
    mutate: (
      vars: {
        connectionId: string;
        dbName: string;
        collectionName: string;
        sampleSize: number;
        /**
         * Present only on the MANUAL path, which is what puts the analysis in the footer's
         * operations panel with a progress bar and a Cancel — the sidecar registers the
         * operation only when it is given an id. The automatic background analyses pass nothing:
         * they fire on every code change, and a row per detected collection is noise.
         */
        operationId?: string;
        /** Sent with `operationId` and only with it — see the note above. */
        tabId?: string;
        origin: 'editor';
        /** Set on the automatic runs: the sidecar queues, dedupes and budgets them. */
        background?: boolean;
      },
      { signal }
    ) => ctx.deps.trpc.connectionTree.analyzeSchema.mutate(vars, { signal })
  });

  const cancelTaskMutation = createMutation(ctx, {
    id: 'operations.cancelTask',
    mutate: (vars: { operationId: string }, { signal }) =>
      ctx.deps.trpc.operations.cancelTask.mutate(vars, { signal })
  });

  function removeFromAnalyzing(name: string): void {
    const next = new Set(analyzingCollections.peek());
    next.delete(name);
    if (next.size === 0) analyzeStartedAt.set(null);
    analyzingCollections.set(next);
  }

  function forget(map: typeof manualRuns, name: string): void {
    if (!map.peek().has(name)) return;
    const next = new Map(map.peek());
    next.delete(name);
    map.set(next);
  }

  /**
   * One analysis. The toast gate is the operation id, not the sample size: a sample size would
   * toast background failures once Settings raised it.
   */
  async function analyzeOne(name: string, sampleSize: number, operationId?: string): Promise<void> {
    const cId = connectionId.peek();
    const db = dbName.peek();
    if (!cId || !db) return;
    const prev = analyzingCollections.peek();
    if (prev.size === 0) analyzeStartedAt.set(ctx.deps.now());
    analyzingCollections.set(new Set(prev).add(name));
    if (operationId) manualRuns.set(new Map(manualRuns.peek()).set(name, operationId));
    try {
      await analyzeSchemaMutation.run({
        connectionId: cId,
        dbName: db,
        collectionName: name,
        sampleSize,
        origin: 'editor',
        // Only a TRACKED analysis has a footer row to cancel; an untracked one is not
        // registered at all, so there is nothing for `stopByTabId` to reach.
        ...(operationId ? { operationId, tabId } : { background: true })
      });
      forget(backgroundFailures, name);
      // Refresh the two caches the analysis moved: `getDbSchemas` and the database's
      // descriptions (the sidebar's schema row). Fire-and-forget: nothing
      // sequences on them.
      void bindFor(ctx.deps.trpc, dbSchemasQuery).invalidate(cId, db);
      void bindFor(ctx.deps.trpc, catalogDescriptionsQuery).invalidate(cId, db);
      removeFromAnalyzing(name);
    } catch (err) {
      // The tab closed while the analysis was in flight. Olas rejects a `run()` on a disposed
      // controller with `Mutation disposed`, which on the manual path surfaced as "Schema
      // analysis failed … : Mutation disposed" — a toast about nothing the user did. Nothing
      // left to update either, so this returns before the signal writes.
      if (inputs.isDisposed()) return;
      removeFromAnalyzing(name);
      const message = (err as Error).message;
      if (message.includes('No documents found')) {
        emptyCollections.set(new Set(emptyCollections.peek()).add(name));
      } else if (message.includes('cancelled') || message.includes('skipped')) {
        // A cancel is the user's own click; a skip is the sidecar backing off a collection that
        // just failed. Neither is news.
      } else if (operationId) {
        ctx.deps.toast.error(`Schema analysis failed for "${name}"`, { detail: message });
      } else {
        backgroundFailures.set(new Map(backgroundFailures.peek()).set(name, message));
      }
    } finally {
      if (operationId) forget(manualRuns, name);
    }
  }

  /** The size a run the user asks for samples: Settings, at least `MANUAL_MIN_SAMPLE`. */
  const manualSampleSize = (): number => Math.max(effectiveSampleSize.peek(), MANUAL_MIN_SAMPLE);

  function handleAnalyze(names: readonly string[]): void {
    for (const name of names) {
      if (emptyCollections.peek().has(name) || analyzingCollections.peek().has(name)) continue;
      forget(backgroundFailures, name);
      void analyzeOne(name, manualSampleSize(), nanoid());
    }
  }

  function handleOpenSchema(name: string): void {
    const cId = connectionId.peek();
    const db = dbName.peek();
    if (!cId || !db) return;
    ctx.deps.modals.openRegistry('analyze-schema', {
      connectionId: cId,
      dbName: db,
      collectionName: name
    });
  }

  function handleCancel(): void {
    for (const operationId of manualRuns.peek().values()) {
      cancelTaskMutation.run({ operationId }).catch(() => {});
    }
  }

  /** The schema version a strip entry was about, which a dismissal is keyed by. */
  function versionOf(name: string): string {
    if (emptyCollections.peek().has(name)) return 'empty';
    const entry = dbSchemas.peek().find((s) => s.collectionName === name);
    return entry && entry.schema.fields.length > 0 ? entry.schema.analyzedAt : 'none';
  }

  function handleDismiss(names: readonly string[]): void {
    const next = new Map(dismissed.peek());
    for (const name of names) next.set(name, versionOf(name));
    dismissed.set(next);
  }

  /** The database's descriptions: each collection's size, which the freshness counts from. */
  const detailsSub = createQuery(ctx, catalogDescriptionsQuery, {
    key: (): [string, string | null] => [connectionId.value ?? '', dbName.value ?? ''],
    enabled: () => !!connectionId.value && !!dbName.value
  });

  /** Referenced collections whose stored schema is due a refresh (`schemaFreshness`). */
  const staleCollections = computed(() => {
    const out: StaleEntry[] = [];
    const details = detailsSub.data.value?.items ?? [];
    for (const name of collectionNames.value) {
      const entry = dbSchemas.value.find((s) => s.collectionName === name);
      if (!entry || entry.schema.fields.length === 0) continue;
      const described = details.find(
        (d) => d.kind === 'collection' && d.locator.collection === name
      );
      const sizeStats =
        described?.kind === 'collection' ? (described.stats ?? undefined) : undefined;
      const count = countSinceAnalysis(entry.schema, sizeStats);
      const freshness = schemaFreshness(entry.schema, {
        now: ctx.deps.now(),
        ...(count !== undefined ? { documentCount: count } : {})
      });
      if (freshness.refreshDue) {
        out.push({ name, reason: freshness.reason, analyzedAt: entry.schema.analyzedAt });
      }
    }
    return out;
  });

  const missing = computed(() =>
    collectionsWithoutSchema.value.filter(
      (n) =>
        !emptyCollections.value.has(n) &&
        !analyzingCollections.value.has(n) &&
        dismissed.value.get(n) !== 'none'
    )
  );
  const empty = computed(() =>
    collectionsWithoutSchema.value.filter(
      (n) => emptyCollections.value.has(n) && dismissed.value.get(n) !== 'empty'
    )
  );
  const stale = computed(() =>
    effectiveAutoSchema.value
      ? []
      : staleCollections.value.flatMap((entry) =>
          entry.reason !== null &&
          !analyzingCollections.value.has(entry.name) &&
          dismissed.value.get(entry.name) !== entry.analyzedAt
            ? [{ name: entry.name, reason: entry.reason }]
            : []
        )
  );
  const running = computed(() => [...manualRuns.value.keys()]);

  const schemaBanner = computed<SchemaBannerState>(() => ({
    show:
      running.value.length > 0 ||
      missing.value.length > 0 ||
      empty.value.length > 0 ||
      stale.value.length > 0,
    running: running.value,
    elapsedSeconds: elapsedSeconds.value,
    missing: missing.value,
    failures: Object.fromEntries(backgroundFailures.value),
    stale: stale.value,
    empty: empty.value,
    onAnalyze: handleAnalyze,
    onOpenSchema: handleOpenSchema,
    onDismiss: handleDismiss,
    onCancel: handleCancel
  }));

  // Elapsed-seconds ticker: an immediate write, then every 1s.
  ctx.effect(() => {
    const startedAt = analyzeStartedAt.value;
    if (startedAt === null) {
      elapsedSeconds.set(0);
      return;
    }
    elapsedSeconds.set(Math.floor((ctx.deps.now() - startedAt) / 1000));
    const interval = setInterval(() => {
      elapsedSeconds.set(Math.floor((ctx.deps.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(interval);
  });

  // Identity guard: the Object.is dedupe on `dbSchemas` IS the re-run gate.
  ctx.effect(() => {
    void dbSchemas.value;
    schemaAutoGen.clear();
    emptyCollections.set(new Set());
  });

  // Background refresh of a referenced collection whose stored schema is due one (a day old,
  // written to, or its count moved by a fifth). Once per stored version: the key carries
  // `analyzedAt`, and a refresh that fails is backed off by the sidecar, not retried here.
  ctx.effect(() => {
    const cId = connectionId.value;
    const db = dbName.value;
    const active = isActive.value;
    const autoOn = effectiveAutoSchema.value;
    const size = effectiveSampleSize.value;
    const due = staleCollections.value;
    if (!cId || !db || !active || !autoOn) return;
    for (const { name, analyzedAt } of due) {
      const key = `${cId}:${db}:${name}:refresh:${analyzedAt}`;
      if (schemaAutoGen.has(key)) continue;
      schemaAutoGen.add(key);
      void analyzeOne(name, size);
    }
  });

  // Auto schema generation for referenced collections that lack a schema.
  ctx.effect(() => {
    const cId = connectionId.value;
    const db = dbName.value;
    const active = isActive.value;
    const autoOn = effectiveAutoSchema.value;
    // Read up front, above the early return, so the effect TRACKS it: a sample size changed
    // while the four guards below are unmet must still re-arm this, or the next analysis runs
    // at whatever size was current when the tab last happened to be active.
    const size = effectiveSampleSize.value;
    const pending = collectionsWithoutSchema.value;
    if (!cId || !db || !active || !autoOn) return;
    for (const name of pending) {
      const key = `${cId}:${db}:${name}`;
      if (schemaAutoGen.has(key)) continue;
      schemaAutoGen.add(key);
      void analyzeOne(name, size);
    }
  });

  return { schemaBanner };
}
