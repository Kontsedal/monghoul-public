import { DEFAULT_SCAN_OPTIONS, NO_DEADLINE } from '@shared/databaseMap/databaseMap';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { ConnectionService } from '../providers/mongodb/catalog/connectionService';
import type { FeatureEntryDeps } from '../providers/mongodb/client/featureEntry';
import {
  type ProviderRegistry,
  providerRegistry,
  requireProviderFeature
} from '../providers/providerRegistry';
import { ProfileNotFoundError, ProviderCapabilityError } from '../providers/providerUnavailable';
import { getTelemetry, TelemetryEvents } from '../telemetry';
import { procedure, router } from '../trpc';
import type { DatabaseMapModel } from './databaseMapModel';
import { createMongoMapProvider, type MapProvider } from './mapProvider';
import { createScanOffers, type ScanOfferDeps } from './scan/scanOffer';

export interface DatabaseMapRouterDeps {
  connectionService: ConnectionService;
  databaseMapModel: DatabaseMapModel;
  features: FeatureEntryDeps['features'];
  providerOf: FeatureEntryDeps['providerOf'];
  /** The map providers beyond MongoDB's; a test passes its own. */
  mapProviders?: readonly MapProvider[];
  /** The build's registry; a test passes one. */
  registry?: ProviderRegistry;
  /** Where the scan offer's flags live. `KVRepository` in the app. */
  kv: ScanOfferDeps['kv'];
}

const target = z.object({ connectionId: z.string(), dbName: z.string() });
const end = z.object({ collection: z.string().min(1), path: z.string().min(1) });

/**
 * The Database Map's procedures.
 *
 * Each procedure that names a profile resolves the profile's map provider first, so a profile
 * whose provider has no map is refused before any work. `compare` reads only local storage, and
 * so does `getHints` for MongoDB.
 */
export function createDatabaseMapRouter({
  connectionService,
  databaseMapModel,
  features,
  providerOf,
  mapProviders = [],
  registry = providerRegistry,
  kv
}: DatabaseMapRouterDeps) {
  const offers = createScanOffers({
    kv,
    latestScan: (connectionId, dbName) => databaseMapModel.mapRows.latestScan(connectionId, dbName),
    listRelationships: (connectionId, dbName) =>
      databaseMapModel.mapRows.listRelationships(connectionId, dbName),
    isScanning: (connectionId, dbName) => databaseMapModel.isScanning(connectionId, dbName)
  });
  const providers = new Map<string, MapProvider>(
    [
      createMongoMapProvider({ connectionService, databaseMapModel, features, providerOf }),
      ...mapProviders
    ].map((provider) => [provider.providerId, provider])
  );

  /** The profile's map provider, checked: a missing profile is NOT_FOUND, another one refused. */
  async function providerFor(connectionId: string): Promise<MapProvider> {
    const providerId = await providerOf(connectionId);
    if (providerId === undefined) {
      const cause = new ProfileNotFoundError(connectionId);
      throw new TRPCError({ code: 'NOT_FOUND', message: cause.message, cause });
    }
    const provider = providers.get(providerId);
    if (!provider) {
      requireProviderFeature(registry, connectionId, providerId, 'databaseMap');
      throw new ProviderCapabilityError(connectionId, providerId, 'databaseMap');
    }
    try {
      await provider.check(connectionId);
    } catch (error) {
      if (error instanceof ProfileNotFoundError) {
        throw new TRPCError({ code: 'NOT_FOUND', message: error.message, cause: error });
      }
      throw error;
    }
    return provider;
  }

  return router({
    get: procedure.input(target).query(async (req) => {
      const provider = await providerFor(req.input.connectionId);
      return provider.map(req.input);
    }),

    /** What the last scan shows that an earlier one did not. */
    compare: procedure.input(target.extend({ baseline: z.string().min(1) })).query(async (req) => {
      return databaseMapModel.history(req.input.connectionId, req.input.dbName, req.input.baseline);
    }),

    /**
     * The document a reference in a result points at: one `findOne` on the runtime's pool, with
     * the scan's per-command time limit and the request's signal. `value` is the cell's Extended
     * JSON, as the result viewer holds it. For a PostgreSQL key, `columns` names the key's
     * columns in key order and `value` holds the text of each.
     */
    followReference: procedure
      .input(
        target.extend({
          collection: z.string().min(1),
          path: z.string().min(1),
          columns: z.array(z.string().min(1)).min(1).max(32).optional(),
          value: z.unknown()
        })
      )
      .query(async (req) => {
        const provider = await providerFor(req.input.connectionId);
        return provider.follow(req.input, req.signal ?? new AbortController().signal);
      }),

    /**
     * For the editors' autocomplete and a result's links. MongoDB's read only local storage, so
     * they never wait on the server. A provider with its own hints answers them: PostgreSQL's from
     * the saved map, or one catalog read when there is none.
     */
    getHints: procedure
      .input(target.extend({ savedOnly: z.boolean().optional() }))
      .query(async (req) => {
        const { savedOnly, ...at } = req.input;
        const providerId = await providerOf(at.connectionId);
        const provider = providerId === undefined ? undefined : providers.get(providerId);
        if (provider?.hints) return provider.hints(at, savedOnly ? { savedOnly } : undefined);
        return databaseMapModel.getHints(req.input.connectionId, req.input.dbName);
      }),

    startScan: procedure
      .input(
        target.extend({
          sampleSize: z.number().int().min(1).max(10_000).default(DEFAULT_SCAN_OPTIONS.sampleSize),
          // 10 seconds to an hour, or `NO_DEADLINE` for none.
          deadlineSeconds: z
            .number()
            .int()
            .min(NO_DEADLINE)
            .max(3600)
            .refine((seconds) => seconds === NO_DEADLINE || seconds >= 10, {
              message: 'A time limit is at least 10 seconds, or 0 for no limit'
            })
            .default(DEFAULT_SCAN_OPTIONS.deadlineSeconds),
          verify: z.boolean().default(DEFAULT_SCAN_OPTIONS.verify),
          /** Closing this tab stops the scan, the way the footer's Cancel does. */
          tabId: z.string().optional(),
          /** Continue the stopped scan from its checkpoint. */
          resume: z.boolean().optional(),
          /** Scan only these collections, into the last scan. */
          only: z.array(z.string()).optional()
        })
      )
      .mutation(async (req) => {
        const provider = await providerFor(req.input.connectionId);
        const started = await provider.startScan(req.input, {
          options: {
            sampleSize: req.input.sampleSize,
            deadlineSeconds: req.input.deadlineSeconds,
            verify: req.input.verify
          },
          ...(req.input.tabId ? { tabId: req.input.tabId } : {}),
          ...(req.input.resume ? { resume: true } : {}),
          ...(req.input.only ? { only: req.input.only } : {})
        });
        if (!started.alreadyRunning) {
          getTelemetry().track(TelemetryEvents.DATABASE_MAP_SCANNED, {
            provider: provider.providerId,
            kind: req.input.only ? 'collection' : req.input.resume ? 'resume' : 'full'
          });
        }
        return started;
      }),

    stopScan: procedure.input(target).mutation(async (req) => {
      const provider = await providerFor(req.input.connectionId);
      return {
        stopped: provider.stopScan
          ? provider.stopScan(req.input)
          : databaseMapModel.stopScan(req.input.connectionId, req.input.dbName)
      };
    }),

    /** Delete Map: the scans, their history, and the relationships, but kept decisions. */
    deleteMap: procedure
      .input(target.extend({ keepDecisions: z.boolean() }))
      .mutation(async (req) => {
        const provider = await providerFor(req.input.connectionId);
        // An Add Relationship in flight writes its line when its check ends.
        if (provider.isAdding?.(req.input)) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'A relationship is being added to this map. Wait for it, then delete the map.'
          });
        }
        // A provider's own scan writes its lines back, as the model's does.
        const deleted = provider.isScanning?.(req.input)
          ? null
          : await databaseMapModel.deleteMap(req.input);
        if (!deleted) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'A scan of this database is running. Stop it, then delete the map.'
          });
        }
        // A map the user deleted is not offered again.
        offers.decline(req.input.connectionId, req.input.dbName);
        return deleted;
      }),

    /**
     * Whether to offer a scan of a MongoDB database. Any other engine, and a profile that
     * is gone, answer false: the offer is a hint and never an error.
     */
    offer: procedure
      .input(target)
      .query(async (req): Promise<{ offer: boolean; connectionName?: string }> => {
        const providerId = await providerOf(req.input.connectionId);
        if (providerId !== 'mongodb') return { offer: false };
        if (!(await offers.offerFor(req.input.connectionId, req.input.dbName))) {
          return { offer: false };
        }
        // The tip names the connection: `shop` can be on Dev and on Prod.
        const profile = await connectionService.getById(req.input.connectionId);
        return profile ? { offer: true, connectionName: profile.name } : { offer: false };
      }),

    /** Not now, or the offer's close button: the database is not offered again. */
    declineOffer: procedure.input(target).mutation((req) => {
      offers.decline(req.input.connectionId, req.input.dbName);
      return { ok: true };
    }),

    /** The App Menu's Offer to scan databases switch. */
    offersOff: procedure.query(() => ({ off: offers.offersOff() })),
    setOffersOff: procedure.input(z.object({ off: z.boolean() })).mutation((req) => {
      offers.setOffersOff(req.input.off);
      return { ok: true };
    }),

    setVerdict: procedure
      .input(
        target.extend({
          relationshipId: z.string(),
          verdict: z.enum(['confirmed', 'dismissed']).nullable()
        })
      )
      .mutation(async (req) => {
        await providerFor(req.input.connectionId);
        const updated = await databaseMapModel.setVerdict({ ...req.input, origin: 'user' });
        if (!updated) throw new TRPCError({ code: 'NOT_FOUND', message: 'Relationship not found' });
        return updated;
      }),

    addRelationship: procedure
      .input(target.extend({ source: end, target: end }))
      .mutation(async (req) => {
        const provider = await providerFor(req.input.connectionId);
        const added = await provider.addLine({
          target: req.input,
          source: req.input.source,
          end: req.input.target,
          origin: 'user',
          ...(req.signal ? { signal: req.signal } : {})
        });
        if (!added)
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message: 'The relationship was not saved'
          });
        return added;
      }),

    removeRelationship: procedure
      .input(target.extend({ relationshipId: z.string() }))
      .mutation(async (req) => {
        await providerFor(req.input.connectionId);
        const removed = await databaseMapModel.removeRelationship({ ...req.input, origin: 'user' });
        if (!removed) throw new TRPCError({ code: 'NOT_FOUND', message: 'Relationship not found' });
        return { removed };
      }),

    setFindingHidden: procedure
      .input(target.extend({ findingId: z.string().min(1).max(500), hidden: z.boolean() }))
      .mutation(async (req) => {
        await providerFor(req.input.connectionId);
        databaseMapModel.setFindingHidden(req.input);
        return { ok: true };
      })
  });
}
