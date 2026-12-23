/**
 * The Database Map's shapes. A relationship is a field holding values of another collection's
 * field. Each keeps what the scan measured (`tier`, `score`, `evidence`) apart from what a person
 * decided (`verdict`); a rescan rewrites only the first.
 */

/** What the scan measured. `possible` is hidden on the map unless the user asks for it. */
export type RelationshipTier = 'verified' | 'likely' | 'possible';

/** What a person decided. `null` means nobody has. */
export type RelationshipVerdict = 'confirmed' | 'dismissed';

/**
 * Who made it exist. A catalog foreign key is read on each open, never stored, so it has no
 * verdict.
 */
export type RelationshipOrigin = 'scan' | 'user' | 'mcp' | 'catalog';

/** How the field's name relates to the collection it points at. */
export type NameMatch =
  /** `customerId` names `customers`. */
  | 'exact'
  /** `billingCustomerId` ends in a name for `customers`. */
  | 'partial'
  /** `parentId` in `categories`, pointing into its own collection. */
  | 'self'
  | 'none';

/** What the check against the target found, when the scan ran one. */
export type ValueCheck = {
  /** Distinct sampled values looked up in the target. */
  tested: number;
  /** How many of them the target holds. */
  matched: number;
  /** The BSON type of the values that were looked up. */
  valueType: string;
  /** ISO time of the check. */
  checkedAt: string;
};

/** Everything the scan saw about one relationship. Numbers, not sentences: see `databaseMapText`. */
export type RelationshipEvidence = {
  values?: ValueCheck;
  /** Set instead of `values` when the lookup could not run. */
  valuesUnknown?: 'timeout' | 'unauthorized' | 'error' | 'not-checked';
  /** Other collections whose values also matched at least half of the tested ones. */
  rivals: string[];
  /** Collections also checked; 0 means the absence of rivals proves nothing. */
  rivalsChecked: number;
  nameMatch: NameMatch;
  /** How many sampled values of each BSON type the source field holds. */
  sourceTypes: Record<string, number>;
  /** The target field's type, when a stored schema or the check knows it. */
  targetType?: string;
  /** The target's size; under 20 documents every one is looked up. */
  targetDocuments?: number;
  /** `$lookup` stages that join these two fields, in saved queries, history and views. */
  queryUses: number;
  /** Where those stages are: a saved query's name, `history`, or a view's name. At most 5. */
  querySources: string[];
  /** A DBRef in the source names the target collection. */
  dbRef: boolean;
  /** An index leads with the source field. `undefined` when the scan could not list indexes. */
  sourceIndexed?: boolean;
  /** A unique index covers the target field. Always true for `_id`. */
  targetUnique?: boolean;
  /** No unique key on the engine, so only a person's Confirm makes a link. */
  noUniqueKey?: true;
  /** Rivals by name only: same-name tables in other schemas. */
  rivalsByName?: true;
  /** How many sampled documents hold the field, out of how many were sampled. */
  presence: { documents: number; sampled: number };
  /** For a field inside an array: how many values one document holds. */
  arrayShape?: { median: number; max: number };
  /** A convention, not the sample, makes it: GridFS `files_id` to `<bucket>.files`. */
  rule?: 'gridfs';
};

/**
 * A collection and a field path; a PostgreSQL end lists its key columns, `path` being the first.
 */
export type RelationshipEnd = { collection: string; path: string; columns?: string[] };

/** The fields of an end in key order: its columns, or MongoDB's one path. */
export const endColumns = (end: RelationshipEnd): string[] => end.columns ?? [end.path];

export type DatabaseMapRelationship = {
  id: string;
  source: RelationshipEnd;
  target: RelationshipEnd;
  tier: RelationshipTier;
  /** 0 to 100. */
  score: number;
  /** `null` for a relationship added by hand and never checked. */
  evidence: RelationshipEvidence | null;
  verdict: RelationshipVerdict | null;
  verdictOrigin?: 'user' | 'mcp';
  verdictAt?: string;
  origin: RelationshipOrigin;
  /** A note that came with a relationship added by hand or over MCP. */
  note?: string;
  /** The assistant behind the last MCP write, as its client names itself: "Claude Code". */
  mcpClient?: string;
  updatedAt: string;
};

/** What a collection is, as `listCollections` says. Views are read from their definition. */
export type DatabaseMapCollectionKind =
  | 'collection'
  | 'view'
  | 'timeseries'
  // A PostgreSQL relation; a partitioned table is a table with partitions.
  | 'table'
  | 'materialized-view';

/** Where a collection stands in the last scan. */
export type CollectionScanStatus =
  | 'done'
  /** It did not answer in time, or the login may not read it. Its references are unknown. */
  | 'unknown'
  /** Not sampled on purpose: a view, or GridFS chunks. */
  | 'skipped'
  /** Not reached yet: the scan is running, or it stopped first. */
  | 'pending';

/** One field of a collection as the map draws it, from the stored schema. */
export type DatabaseMapField = {
  /** Dot notation, a path through an array reads like a query path: `items.productId`. */
  path: string;
  /** 0 for a top-level field. */
  depth: number;
  /** What the map prints: `ObjectId`, `string[]`, `mixed`, … */
  type: string;
  /** Present in fewer than all sampled documents. */
  optional: boolean;
};

export type DatabaseMapCollection = {
  name: string;
  /** The group the map draws the node in: a PostgreSQL schema; none in MongoDB. */
  group?: string;
  /** A PostgreSQL node's relation, unquoted, for a draft that opens it. */
  relation?: { schema: string; name: string };
  /** The partitions a partitioned table has; they are counted, not drawn. */
  partitions?: number;
  kind: DatabaseMapCollectionKind;
  documents?: number;
  /** Bytes. */
  avgSize?: number;
  /** Bytes. */
  dataSize?: number;
  indexCount?: number;
  /** Bytes. */
  indexSize?: number;
  /** Documents the last scan sampled. */
  sampled?: number;
  status: CollectionScanStatus;
  /** Why the collection is `unknown`, in words. */
  gap?: string;
  /** From `collections.schema`. Empty until a schema exists. */
  fields: DatabaseMapField[];
  /** How many documents the stored schema was built from, and when. */
  schema?: { sampleSize: number; analyzedAt: string };
};

export type ScanStatus = 'running' | 'stopped' | 'finished' | 'failed';

export type ScanOptions = {
  /** Documents per collection. */
  sampleSize: number;
  /** Seconds before the scan stops, keeping done work; `NO_DEADLINE` (0) sets none. */
  deadlineSeconds: number;
  /** Look sampled values up in the target collections. */
  verify: boolean;
};

/** `ScanOptions.deadlineSeconds` for a scan with no time limit. */
export const NO_DEADLINE = 0;

export const DEFAULT_SCAN_OPTIONS: ScanOptions = {
  sampleSize: 100,
  deadlineSeconds: 120,
  verify: true
};

/** The per-command and per-collection limits. Not settings: the first-run screen states them. */
export const SCAN_LIMITS = {
  /** `maxTimeMS` on every command the scan sends. */
  commandMs: 3000,
  /** BSON bytes sampled from one collection. */
  bytesPerCollection: 32 * 1024 * 1024,
  /** Distinct values looked up per candidate. */
  valuesPerCandidate: 32,
  /** Values looked up over the whole scan. */
  valuesPerScan: 2000,
  /** Fields checked per collection, likeliest references first. */
  fieldsPerCollection: 256,
  /** Up to this many collections, an unnamed ObjectId or UUID field is probed against each. */
  probeAllUpTo: 60
} as const;

export type ScanGap = {
  /** The collection it concerns, when it concerns one. */
  collection?: string;
  /** `fields`: the collection was read, but not every field that could be a reference was checked. */
  kind: 'timeout' | 'unauthorized' | 'error' | 'deadline' | 'fields';
  /** The command that failed, e.g. `listIndexes`. */
  command?: string;
  message: string;
};

type ScanProgress = {
  collectionsDone: number;
  collectionsTotal: number;
  /** What the one running command is doing. */
  current?: {
    collection: string;
    step: 'reading' | 'sampling' | 'checking';
    /** For `checking`: the field and the collection it is looked up in. */
    path?: string;
    target?: string;
    done?: number;
    total?: number;
  };
};

export type DatabaseMapScan = {
  id: string;
  status: ScanStatus;
  options: ScanOptions;
  startedAt: string;
  finishedAt?: string;
  /** Total run time; the pause before a Resume does not count. */
  elapsedMs: number;
  progress: ScanProgress;
  budget: {
    valuesChecked: number;
    valuesBudget: number;
    commands: number;
    slowest?: { ms: number; collection: string };
  };
  found: { verified: number; likely: number };
  gaps: ScanGap[];
  /** Set when the scan could not start. */
  error?: { message: string; command?: string };
  /** Collections still to do, when a stopped scan can be resumed. */
  remaining: number;
};

/** An observation from the sample, never a claim about the whole collection. */
export type FindingKind =
  | 'no-index'
  | 'mixed-types'
  | 'string-object-id'
  | 'unmatched'
  | 'case-variants'
  | 'large-documents'
  | 'large-arrays'
  | 'unused-index'
  // A PostgreSQL catalog's own findings.
  | 'foreign-key-no-index'
  | 'no-primary-key'
  | 'type-mismatch'
  // A ClickHouse database's own findings.
  | 'no-sorting-key'
  | 'skip-index-on-key'
  // Against an earlier scan's snapshot.
  | 'new-collection'
  | 'new-field'
  | 'new-type';

/** The Findings view marks severity once per group, not on every row. */
export type FindingGroup = 'attention' | 'info' | 'newly-seen';

type FindingBase = {
  /** Stable across scans, so a hidden finding stays hidden: kind, collection and field. */
  id: string;
  collection: string;
  path?: string;
  /** The person hid it. It shows again only under "Show hidden". */
  hidden: boolean;
};

export type DatabaseMapFinding = FindingBase &
  (
    | { kind: 'no-index'; relationshipId: string; target: string }
    | {
        kind: 'unmatched';
        relationshipId: string;
        target: string;
        tested: number;
        matched: number;
      }
    /** Documents that hold each type, counting number types as one. */
    | { kind: 'mixed-types'; types: Record<string, number>; sampled: number }
    /** Strings of 24 hex digits in a field that holds ObjectIds or points at an ObjectId `_id`. */
    | { kind: 'string-object-id'; strings: number; sampled: number; target?: string }
    | { kind: 'case-variants'; variants: { path: string; documents: number }[]; sampled: number }
    /** BSON bytes of the largest sampled document. */
    | { kind: 'large-documents'; largest: number; sampled: number }
    | { kind: 'large-arrays'; max: number; median: number; sampled: number }
    /** No operation on the index, on the member the scan read, since `since`. */
    | { kind: 'unused-index'; index: string; since: string }
    /** A foreign key no index leads with, so a delete of a target row reads the whole table. */
    | {
        kind: 'foreign-key-no-index';
        relationshipId: string;
        target: string;
        columns: string[];
        /** The SQL the action opens in a draft, with quoted names; it never runs. */
        sql: string;
      }
    /** A PostgreSQL table with no primary key. */
    | { kind: 'no-primary-key'; sql: string }
    /** A ClickHouse MergeTree table whose sorting key is empty (`ORDER BY tuple()`). */
    | { kind: 'no-sorting-key' }
    /** A ClickHouse skip index on the column that leads the primary key. */
    | { kind: 'skip-index-on-key'; index: string; column: string; sql: string }
    /** A foreign key whose columns and target columns differ in type, pair by pair. */
    | {
        kind: 'type-mismatch';
        relationshipId: string;
        target: string;
        pairs: { column: string; type: string; targetColumn: string; targetType: string }[];
        sql: string;
      }
    /** `baseline` is when the earlier scan the finding compares against ended. */
    | { kind: 'new-collection'; documents?: number; baseline: string }
    | {
        kind: 'new-field';
        documents: number;
        sampled: number;
        baselineSampled: number;
        baseline: string;
      }
    | {
        kind: 'new-type';
        type: string;
        documents: number;
        sampled: number;
        /** The types the earlier sample held at this path. */
        baselineTypes: string[];
        baseline: string;
      }
  );

/** Comparable scans, newest first, and the one "Newly seen" uses. */
export type DatabaseMapHistory = {
  snapshots: { scanId: string; takenAt: string }[];
  /** The earlier scan the newly-seen findings compare against; absent with fewer than two. */
  baseline?: { scanId: string; takenAt: string };
};

/**
 * A relationship for editor autocomplete: only what the map draws, with its words already written.
 */
export type RelationshipHint = {
  /** The relationship's id, so a result's menu can confirm a Likely one without the map. */
  id: string;
  source: RelationshipEnd;
  target: RelationshipEnd;
  shown: 'verified' | 'likely' | 'confirmed';
  /** The only Likely candidate for its field; a result links it unconfirmed. */
  sole?: true;
  /** One sentence for the suggestion's details: "Verified: 31 of 32 sampled values found in customers." */
  summary: string;
  /** The source is a field inside an array, so one document references many. */
  many: boolean;
  /** The `as` a `$lookup` that follows it takes. */
  as: string;
};

export type RelationshipHints = {
  relationships: RelationshipHint[];
  /** When the scan the hints come from ended. */
  scannedAt?: string;
};

/** What `databaseMap.get` answers. */
export type DatabaseMap = {
  connectionId: string;
  dbName: string;
  providerId?: string;
  collections: DatabaseMapCollection[];
  relationships: DatabaseMapRelationship[];
  /** From the last scan's sample and the relationships, hidden ones included. */
  findings: DatabaseMapFinding[];
  history?: DatabaseMapHistory;
  /** The running scan, or the last one. */
  scan: DatabaseMapScan | null;
  /** When the last scan that finished or stopped ended. */
  scannedAt?: string;
};
