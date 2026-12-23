/**
 * The Database Map's provider seam. The router picks the map provider of the profile's provider;
 * MongoDB's scan, check and reference read are the MongoDB map provider, and the SQL engines'
 * providers read the catalog. The stored parts of a map (confirmed lines, verdicts, hidden
 * findings, history) stay in `DatabaseMapModel` for every engine.
 */
import type {
  DatabaseMap,
  DatabaseMapRelationship,
  RelationshipEnd,
  RelationshipHints,
  ScanOptions
} from '@shared/databaseMap/databaseMap';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { ConnectionService } from '../providers/mongodb/catalog/connectionService';
import { EJSON } from '../providers/mongodb/client/bson';
import type { FeatureEntryDeps } from '../providers/mongodb/client/featureEntry';
import { mongoUtils } from '../providers/mongodb/client/mongoSerialization';
import { requireFeatureProfile } from '../trpc';
import type { DatabaseMapModel } from './databaseMapModel';

/** One database of one profile. */
export interface MapTarget {
  connectionId: string;
  dbName: string;
}

/** What a scan starts with: the options, and a tab that stops it when it closes. */
interface MapScanInput {
  options: ScanOptions;
  tabId?: string;
  resume?: boolean;
  only?: string[];
}

export interface MapProvider {
  readonly providerId: string;
  /** Refuse a profile the provider cannot map now, before any stored part is read or written. */
  check(connectionId: string): Promise<void>;
  /** The map: the nodes, the declared and Likely lines and the findings. */
  map(target: MapTarget): Promise<DatabaseMap>;
  /**
   * The document or row a reference cell names: one bounded read. `columns` names every column
   * of a key in key order, and `value` then holds one value for each. `cut` names
   * the values the read cut, and `json` the JSON columns the peek reads as nested values.
   */
  follow(
    target: MapTarget & { collection: string; path: string; columns?: string[]; value: unknown },
    signal: AbortSignal
  ): Promise<{
    document: Record<string, unknown> | null;
    ms: number;
    cut?: string[];
    json?: string[];
  }>;
  /**
   * The lines a result links by, for a provider whose lines are not in local storage.
   * Without it, the router reads MongoDB's stored relationships. With `savedOnly`, the lines of a
   * saved map only, and none when no map is saved: the SQL editor's completion never starts a
   * catalog read.
   */
  hints?(target: MapTarget, options?: { savedOnly?: boolean }): Promise<RelationshipHints>;
  /** Start a scan for Likely lines, or answer the one running. */
  startScan(
    target: MapTarget,
    input: MapScanInput
  ): Promise<{ scanId: string; alreadyRunning: boolean }>;
  /**
   * Stop the provider's own running scan. Without it, the scan is the model's, and the
   * router stops it there.
   */
  stopScan?(target: MapTarget): boolean;
  /**
   * Whether the provider's own scan of the database runs, from the read of its lines
   * on, so a Delete Map cannot come between that read and the scan's writes.
   */
  isScanning?(target: MapTarget): boolean;
  /** Whether an Add Relationship of the database is in flight: its check, then its write. */
  isAdding?(target: MapTarget): boolean;
  /** Check one line and store it: Add Relationship, a scan of one line. */
  addLine(input: {
    target: MapTarget;
    source: RelationshipEnd;
    end: RelationshipEnd;
    origin: 'user' | 'mcp';
    /** A sentence that came with a line an assistant added, and the assistant. */
    note?: string;
    mcpClient?: string;
    signal?: AbortSignal;
  }): Promise<DatabaseMapRelationship | null>;
  /** A node's description for the inspector, for a provider whose map does not hold it. */
  describe?(target: MapTarget, node: string): Promise<unknown>;
}

export interface MongoMapProviderDeps {
  connectionService: ConnectionService;
  databaseMapModel: DatabaseMapModel;
  features: FeatureEntryDeps['features'];
  providerOf: FeatureEntryDeps['providerOf'];
}

/** MongoDB's map: the sampling scan, the check of one line and `findOne` for a reference. */
export function createMongoMapProvider(deps: MongoMapProviderDeps): MapProvider {
  const { databaseMapModel } = deps;
  const entry = (connectionId: string) =>
    requireFeatureProfile(
      {
        features: deps.features,
        providerOf: deps.providerOf,
        connectionService: deps.connectionService
      },
      connectionId,
      'databaseMap'
    );
  return {
    providerId: MONGODB_PROVIDER_ID,
    async check(connectionId) {
      await entry(connectionId);
    },
    async map({ connectionId, dbName }) {
      const { connection } = await entry(connectionId);
      return {
        ...(await databaseMapModel.get(connection, dbName)),
        providerId: MONGODB_PROVIDER_ID
      };
    },
    async follow({ connectionId, dbName, collection, path, value }, signal) {
      const { connection, feature } = await entry(connectionId);
      // `value` is the cell's Extended JSON, as the result viewer holds it.
      const decoded = (EJSON.deserialize({ value }, { relaxed: true }) as { value: unknown }).value;
      const { document, ms } = await feature.followReference(
        connection,
        { dbName, collection, path, value: decoded },
        signal
      );
      return {
        document: document
          ? (mongoUtils.serializeResult(document) as Record<string, unknown>)
          : null,
        ms
      };
    },
    async startScan({ connectionId, dbName }, input) {
      const { connection, feature } = await entry(connectionId);
      return databaseMapModel.startScan(connection, dbName, {
        options: input.options,
        ...(input.tabId ? { tabId: input.tabId } : {}),
        ...(input.resume ? { resume: true } : {}),
        ...(input.only ? { only: input.only } : {}),
        clients: feature
      });
    },
    async addLine({ target, source, end, origin, note, mcpClient, signal }) {
      const { connection, feature } = await entry(target.connectionId);
      return databaseMapModel.addRelationship({
        connection,
        dbName: target.dbName,
        source,
        target: end,
        origin,
        ...(note ? { note } : {}),
        ...(mcpClient ? { mcpClient } : {}),
        clients: feature,
        ...(signal ? { signal } : {})
      });
    }
  };
}
