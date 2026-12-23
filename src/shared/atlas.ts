// Atlas Admin API catalogs, shared by the server mapper and the renderer.
//
// MongoDB Atlas exposes a *subset* of MongoDB's built-in roles and privilege
// actions, and names custom-role actions in UPPER_SNAKE_CASE (`FIND`) where the
// self-hosted `createRole` command uses lowerCamelCase (`find`). These catalogs
// power the Atlas role/action pickers and the DTO mapping in AtlasUserProvider.
//
// The action list is curated (high-confidence common actions). Unknown actions
// coming back from Atlas are best-effort converted; the API's own 400 is the
// final arbiter on save. Reconcile against:
//   https://www.mongodb.com/docs/atlas/reference/custom-role-actions/

/** Atlas built-in database roles assignable via a database user's `roles[].roleName`. */
export const ATLAS_BUILTIN_ROLES = {
  /** Apply across all databases; assigned on the `admin` database. */
  projectWide: [
    'atlasAdmin',
    'readWriteAnyDatabase',
    'readAnyDatabase',
    'dbAdminAnyDatabase',
    'backup',
    'clusterMonitor',
    'enableSharding'
  ],
  /** Require a target database (and optionally a collection). */
  perDatabase: ['read', 'readWrite', 'dbAdmin']
} as const;

/** `atlas` = Atlas Admin API action name; `mongo` = self-hosted privilege-action name. */
interface AtlasActionDef {
  atlas: string;
  mongo: string;
  label: string;
}

const ATLAS_ACTION_CATALOG: { group: string; actions: AtlasActionDef[] }[] = [
  {
    group: 'Query & Write',
    actions: [
      { atlas: 'FIND', mongo: 'find', label: 'Find' },
      { atlas: 'INSERT', mongo: 'insert', label: 'Insert' },
      { atlas: 'UPDATE', mongo: 'update', label: 'Update' },
      { atlas: 'REMOVE', mongo: 'remove', label: 'Remove' },
      {
        atlas: 'BYPASS_DOCUMENT_VALIDATION',
        mongo: 'bypassDocumentValidation',
        label: 'Bypass document validation'
      },
      { atlas: 'USE_UUID', mongo: 'useUUID', label: 'Use UUID' }
    ]
  },
  {
    group: 'Change Streams',
    actions: [{ atlas: 'CHANGE_STREAM', mongo: 'changeStream', label: 'Change stream' }]
  },
  {
    group: 'Database Management',
    actions: [
      { atlas: 'CREATE_COLLECTION', mongo: 'createCollection', label: 'Create collection' },
      { atlas: 'CREATE_INDEX', mongo: 'createIndex', label: 'Create index' },
      { atlas: 'DROP_COLLECTION', mongo: 'dropCollection', label: 'Drop collection' },
      { atlas: 'DROP_INDEX', mongo: 'dropIndex', label: 'Drop index' },
      { atlas: 'DROP_DATABASE', mongo: 'dropDatabase', label: 'Drop database' },
      { atlas: 'COLL_MOD', mongo: 'collMod', label: 'Modify collection (collMod)' },
      { atlas: 'COMPACT', mongo: 'compact', label: 'Compact' },
      { atlas: 'CONVERT_TO_CAPPED', mongo: 'convertToCapped', label: 'Convert to capped' },
      {
        atlas: 'RENAME_COLLECTION_SAME_DB',
        mongo: 'renameCollectionSameDB',
        label: 'Rename collection (same db)'
      },
      { atlas: 'ENABLE_PROFILER', mongo: 'enableProfiler', label: 'Enable profiler' },
      { atlas: 'RE_INDEX', mongo: 'reIndex', label: 'Reindex' },
      { atlas: 'VALIDATE', mongo: 'validate', label: 'Validate' }
    ]
  },
  {
    group: 'Diagnostics',
    actions: [
      { atlas: 'COLL_STATS', mongo: 'collStats', label: 'Collection stats' },
      { atlas: 'DB_STATS', mongo: 'dbStats', label: 'Database stats' },
      { atlas: 'DB_HASH', mongo: 'dbHash', label: 'Database hash' },
      { atlas: 'LIST_DATABASES', mongo: 'listDatabases', label: 'List databases' },
      { atlas: 'LIST_COLLECTIONS', mongo: 'listCollections', label: 'List collections' },
      { atlas: 'LIST_INDEXES', mongo: 'listIndexes', label: 'List indexes' },
      { atlas: 'LIST_SESSIONS', mongo: 'listSessions', label: 'List sessions' },
      { atlas: 'SERVER_STATUS', mongo: 'serverStatus', label: 'Server status' },
      { atlas: 'INDEX_STATS', mongo: 'indexStats', label: 'Index stats' },
      { atlas: 'TOP', mongo: 'top', label: 'Top' }
    ]
  },
  {
    group: 'Sessions & Operations',
    actions: [
      { atlas: 'KILL_ANY_SESSION', mongo: 'killAnySession', label: 'Kill any session' },
      { atlas: 'KILL_ANY_CURSOR', mongo: 'killAnyCursor', label: 'Kill any cursor' },
      // Irregular: self-hosted spelling is `killop` (all lowercase), not `killOp`.
      { atlas: 'KILL_OP', mongo: 'killop', label: 'Kill operation' }
    ]
  },
  {
    group: 'Sharding',
    actions: [
      { atlas: 'ENABLE_SHARDING', mongo: 'enableSharding', label: 'Enable sharding' },
      { atlas: 'MOVE_CHUNK', mongo: 'moveChunk', label: 'Move chunk' },
      { atlas: 'SPLIT_CHUNK', mongo: 'splitChunk', label: 'Split chunk' },
      { atlas: 'SPLIT_VECTOR', mongo: 'splitVector', label: 'Split vector' }
    ]
  }
];

/** Derived lookup maps for the catalog's known actions. */
const ATLAS_TO_MONGO_ACTION: Record<string, string> = {};
const MONGO_TO_ATLAS_ACTION: Record<string, string> = {};
for (const group of ATLAS_ACTION_CATALOG) {
  for (const action of group.actions) {
    ATLAS_TO_MONGO_ACTION[action.atlas] = action.mongo;
    MONGO_TO_ATLAS_ACTION[action.mongo] = action.atlas;
  }
}

export function isKnownMongoAction(mongo: string): boolean {
  return mongo in MONGO_TO_ATLAS_ACTION;
}

function snakeToCamel(value: string): string {
  return value.toLowerCase().replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}
function camelToSnake(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toUpperCase();
}

/** Atlas action name → self-hosted; catalog first, best-effort mechanical fallback. */
export function atlasActionToMongo(atlas: string): string {
  return ATLAS_TO_MONGO_ACTION[atlas] ?? snakeToCamel(atlas);
}
/** Self-hosted action name → Atlas; catalog first, best-effort mechanical fallback. */
export function mongoActionToAtlas(mongo: string): string {
  return MONGO_TO_ATLAS_ACTION[mongo] ?? camelToSnake(mongo);
}
