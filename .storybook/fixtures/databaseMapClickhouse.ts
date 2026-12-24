/**
 * A ClickHouse Database Map: the fixture database's tables,
 * a view and a materialized view, keyed by name in one database. ClickHouse has no foreign keys, so
 * every line is a Likely line from the names: `events.user_id` to `users.id`, checked by a Scan and
 * still Likely because no key is unique, and `events.country` to `countries.code`, not
 * checked yet. The findings are ClickHouse's: a MergeTree table with no sorting key, and a skip
 * index on the key's first column.
 */
import type {
  DatabaseMap,
  DatabaseMapCollection,
  DatabaseMapField,
  RelationshipEvidence
} from '@shared/databaseMap/databaseMap';
import { EVENTS_CH_ID } from './clickhouseCatalog';

const READ_AT = '2026-10-24T13:00:00.000Z';
const DATABASE = 'monghoul_ch_test';

const columns = (...pairs: [string, string][]): DatabaseMapField[] =>
  pairs.map(([path, type]) => ({
    path,
    depth: 0,
    type,
    optional: type.startsWith('Nullable(')
  }));

const node = (
  name: string,
  fields: DatabaseMapField[],
  kind: DatabaseMapCollection['kind'] = 'table'
): DatabaseMapCollection => ({
  name,
  relation: { schema: DATABASE, name },
  kind,
  status: 'done',
  fields
});

const evidence = (patch: Partial<RelationshipEvidence>): RelationshipEvidence => ({
  rivals: [],
  rivalsChecked: 0,
  nameMatch: 'exact',
  sourceTypes: { UInt64: 1 },
  targetType: 'UInt64',
  queryUses: 0,
  querySources: [],
  dbRef: false,
  sourceIndexed: true,
  targetUnique: false,
  presence: { documents: 0, sampled: 0 },
  ...patch
});

export const CLICKHOUSE_MAP: DatabaseMap = {
  connectionId: EVENTS_CH_ID,
  dbName: DATABASE,
  providerId: 'clickhouse',
  collections: [
    node(
      'events',
      columns(
        ['event_time', "DateTime('UTC')"],
        ['user_id', 'UInt64'],
        ['kind', 'LowCardinality(String)'],
        ['country', 'Nullable(String)'],
        ['amount', 'Decimal(18, 2)']
      )
    ),
    node('users', columns(['id', 'UInt64'], ['name', 'String'], ['version', 'UInt32'])),
    node('countries', columns(['code', 'FixedString(2)'], ['name', 'String'])),
    node('unsorted', columns(['id', 'UInt64'], ['note', 'String'])),
    node('big_buyers', columns(['user_id', 'UInt64'], ['total', 'Decimal(38, 2)']), 'view'),
    node(
      'daily_counts_mv',
      columns(['day', 'Date'], ['kind', 'LowCardinality(String)'], ['n', 'UInt64']),
      'materialized-view'
    )
  ],
  relationships: [
    {
      id: 'likely:events:user_id:users:id',
      source: { collection: 'events', path: 'user_id', columns: ['user_id'] },
      target: { collection: 'users', path: 'id', columns: ['id'] },
      tier: 'likely',
      score: 85,
      evidence: evidence({
        values: { tested: 30, matched: 30, valueType: 'UInt64', checkedAt: READ_AT },
        presence: { documents: 1000, sampled: 1000 },
        targetDocuments: 1000
      }),
      verdict: null,
      origin: 'scan',
      updatedAt: READ_AT
    },
    {
      id: 'likely:events:country:countries:code',
      source: { collection: 'events', path: 'country', columns: ['country'] },
      target: { collection: 'countries', path: 'code', columns: ['code'] },
      tier: 'likely',
      score: 30,
      evidence: evidence({
        valuesUnknown: 'not-checked',
        sourceTypes: { 'Nullable(String)': 1 },
        targetType: 'FixedString(2)',
        sourceIndexed: false
      }),
      verdict: null,
      origin: 'scan',
      updatedAt: READ_AT
    }
  ],
  findings: [
    {
      id: 'no-sorting-key:unsorted',
      kind: 'no-sorting-key',
      collection: 'unsorted',
      hidden: false
    },
    {
      id: 'skip-index-on-key:users:by_id',
      kind: 'skip-index-on-key',
      collection: 'users',
      hidden: false,
      index: 'by_id',
      column: 'id',
      sql: 'ALTER TABLE `monghoul_ch_test`.`users` DROP INDEX `by_id`;'
    }
  ],
  scan: {
    id: `catalog:${READ_AT}`,
    status: 'finished',
    options: { sampleSize: 100, deadlineSeconds: 120, verify: true },
    startedAt: READ_AT,
    finishedAt: READ_AT,
    elapsedMs: 0,
    progress: { collectionsDone: 6, collectionsTotal: 6 },
    budget: { valuesChecked: 0, valuesBudget: 0, commands: 3 },
    found: { verified: 0, likely: 2 },
    gaps: [],
    remaining: 0
  },
  scannedAt: READ_AT
};
