import type { SchemaField } from '@shared/connectionTypes';
import type { MongoCatalogIndex } from '@shared/providers/mongodb/mongoCatalog';
import type { IndexKeys } from '@shared/schemaSummary';

/** What each hover card shows, built by `sidebar.previewData.ts` and each engine's preview module. */

export interface CollectionPreviewData {
  collectionName: string;
  connectionName: string;
  dbName: string;
  documentCount?: number;
  dataSize?: number;
  storageSize?: number;
  avgDocumentSize?: number;
  totalIndexSize?: number;
  schema?: {
    sampleSize: number;
    analyzedAt: string;
  };
  indexCount?: number;
  /** An engine's columns and triggers (SQLite's card); absent for MongoDB, PostgreSQL, ClickHouse. */
  columnCount?: number;
  triggerCount?: number;
  validation?: {
    level: string;
    action: string;
  };
  writeProtected?: boolean;
  /**
   * The engine's words, so another engine such as PostgreSQL draws this card through an adapter.
   * The count's noun (`documents` by default), whether the count is an estimate, the kind after the
   * path (`table`), and the hints in place of MongoDB's.
   */
  countNoun?: string;
  countEstimate?: boolean;
  kindLabel?: string;
  suggestions?: string[];
}

export interface DatabasePreviewData {
  dbName: string;
  connectionName: string;
  /** Absent: the count is not known yet (a PostgreSQL listing not whole). */
  collectionCount?: number;
  dataSize?: number;
  storageSize?: number;
  indexSize?: number;
  calculatedAt?: string;
  writeProtected?: boolean;
  /** The children's noun (`collection` by default) and the hints in place of MongoDB's. */
  childNoun?: { one: string; many: string };
  suggestions?: string[];
}

export interface SchemaPreviewData {
  collectionName: string;
  dbName: string;
  connectionName: string;
  sampleSize: number;
  analyzedAt: string;
  fields: SchemaField[];
  /** The collection's estimated count when it was sampled, on a v2 schema. */
  documentCount?: number;
  /** The first write from Monghoul since the analysis. */
  changedAt?: string;
  /** The collection's index keys, for the indexed count. */
  indexes?: IndexKeys;
  /** The count the tree last read, when it read it after the analysis. */
  currentDocumentCount?: number;
}

export interface ConnectionPreviewData {
  connectionName: string;
  /** The database engine, before the host: the row itself shows no type word. */
  engine?: string;
  host: string;
  /** Absent: nothing counted them yet (Redis before a listing); `16+` is a floor. */
  databaseCount?: number | string;
  /** Absent: the engine counts no children of its databases here. */
  totalCollections?: number;
  totalDataSize?: number;
  totalStorageSize?: number;
  serverVersion?: string;
  authMethod?: string;
  connectionType?: string;
  replicaSetName?: string;
  readPreference?: string;
  sshEnabled?: boolean;
  sslEnabled?: boolean;
  resultCap?: number;
  timeout?: number;
  /** The timeout row's label when the form names it otherwise; `Timeout` by default. */
  timeoutLabel?: string;
  autoExplain?: boolean;
  writeProtection?: {
    enabled: boolean;
    protectedDatabases?: string[];
    protectedCollections?: string[];
  };
  isOnline?: boolean;
  /**
   * When the tree's databases were listed, as epoch ms: present only for a listing from the cache
   * that this run did not read (Redis).
   */
  listedAt?: number;
  /** An engine's own settings rows, after the shared ones, such as PostgreSQL's access mode. */
  extraRows?: { label: string; value: string }[];
}

export interface IndexPreviewData {
  indexName: string;
  collectionName: string;
  dbName: string;
  connectionName: string;
  key: MongoCatalogIndex['key'];
  unique?: boolean;
  sparse?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  size?: number;
  accessOps?: number;
  accessSince?: string;
}

export interface IndexesPreviewData {
  collectionName: string;
  dbName: string;
  connectionName: string;
  indexes: Array<{
    name?: string;
    key: MongoCatalogIndex['key'];
    unique?: boolean;
    sparse?: boolean;
    size?: number;
    accessOps?: number;
  }>;
  totalIndexSize?: number;
}

/** The hover card's payload, by the kind of card. */
export type PreviewData =
  | { type: 'collection'; data: CollectionPreviewData }
  | { type: 'database'; data: DatabasePreviewData }
  | { type: 'connection'; data: ConnectionPreviewData }
  | { type: 'schema'; data: SchemaPreviewData }
  | { type: 'indexes'; data: IndexesPreviewData }
  | { type: 'index'; data: IndexPreviewData }
  | null;
