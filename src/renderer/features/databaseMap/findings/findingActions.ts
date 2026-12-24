/**
 * The one action each finding ends in. Every action is one the app already has: a query tab with
 * the query written, the Create Index dialog with the field filled in, or the collection in the
 * tree. So the Findings view adds no write path of its own, and nothing runs until a person runs
 * it.
 */
import { stringLiteral as quote } from '@shared/codeLiterals';
import type { DatabaseMapFinding } from '@shared/databaseMap/databaseMap';

export type FindingAction =
  | { kind: 'query'; label: string; title: string; code: string }
  /** A PostgreSQL finding's SQL, opened in a draft that runs nothing. */
  | { kind: 'sql'; label: string; title: string; text: string }
  | { kind: 'create-index'; label: string; keys: Record<string, number> }
  | { kind: 'tree'; label: string };

/** `$type` names for the type words the scan reports. `number` covers every number type. */
const TYPE_ALIASES: Record<string, string[]> = {
  number: ['int', 'long', 'double'],
  Int32: ['int'],
  Long: ['long'],
  Double: ['double'],
  Decimal128: ['decimal'],
  string: ['string'],
  ObjectId: ['objectId'],
  Date: ['date'],
  boolean: ['bool'],
  object: ['object'],
  array: ['array'],
  Binary: ['binData'],
  UUID: ['binData'],
  Timestamp: ['timestamp'],
  Code: ['javascript'],
  MinKey: ['minKey'],
  MaxKey: ['maxKey']
};

/**
 * The limit on every query the map opens in a tab. A person opens one to look at a few documents,
 * and an unbounded find or `$lookup` on a large collection is a slow first run for that. It is the
 * number `documentCodegen.ts` puts on "Filter by this value", so the app writes one limit.
 */
export const OPENED_QUERY_LIMIT = 100;

/** `.limit(100)` on a find the map writes. */
const limited = (find: string) => `${find}.limit(${OPENED_QUERY_LIMIT})`;

/** A field name as an object key: bare when it can be, quoted when it has a dot or a symbol. */
const key = (path: string) => (/^[A-Za-z_$][\w$]*$/.test(path) ? path : quote(path));
const on = (collection: string) => `db.getCollection(${quote(collection)})`;

export function findingAction(finding: DatabaseMapFinding): FindingAction | null {
  const { collection } = finding;
  switch (finding.kind) {
    case 'no-index':
      return finding.path
        ? { kind: 'create-index', label: 'Create index…', keys: { [finding.path]: 1 } }
        : null;
    case 'mixed-types': {
      if (!finding.path) return null;
      const [, ...minority] = Object.entries(finding.types).sort((a, b) => b[1] - a[1]);
      const aliases = minority.flatMap(([type]) => TYPE_ALIASES[type] ?? []);
      if (aliases.length === 0) return null;
      return {
        kind: 'query',
        label: 'Show documents',
        title: `${collection}: ${finding.path} types`,
        code: limited(
          `${on(collection)}.find({ ${key(finding.path)}: { $type: [${aliases.map(quote).join(', ')}] } })`
        )
      };
    }
    case 'string-object-id':
      if (!finding.path) return null;
      return {
        kind: 'query',
        label: 'Show documents',
        title: `${collection}: ${finding.path} strings`,
        code: limited(
          `${on(collection)}.find({ ${key(finding.path)}: { $type: 'string', $regex: /^[0-9a-f]{24}$/i } })`
        )
      };
    case 'unmatched': {
      if (!finding.path) return null;
      return {
        kind: 'query',
        label: 'Find unmatched',
        title: `${collection}: unmatched ${finding.path}`,
        code: [
          `${on(collection)}.aggregate([`,
          `  { $match: { ${key(finding.path)}: { $exists: true } } },`,
          `  { $lookup: { from: ${quote(finding.target)}, localField: ${quote(finding.path)}, foreignField: '_id', as: '_matched' } },`,
          `  { $match: { _matched: { $size: 0 } } },`,
          `  { $limit: 20 }`,
          `])`
        ].join('\n')
      };
    }
    case 'case-variants': {
      const rare = finding.variants.slice(1).map((v) => `{ ${key(v.path)}: { $exists: true } }`);
      if (rare.length === 0) return null;
      return {
        kind: 'query',
        label: 'Show documents',
        title: `${collection}: ${finding.path ?? ''} names`,
        code: limited(
          `${on(collection)}.find(${rare.length === 1 ? rare[0] : `{ $or: [${rare.join(', ')}] }`})`
        )
      };
    }
    case 'large-documents':
      return {
        kind: 'query',
        label: 'Show the largest',
        title: `${collection}: largest documents`,
        code: [
          `${on(collection)}.aggregate([`,
          `  { $project: { bytes: { $bsonSize: '$$ROOT' } } },`,
          `  { $sort: { bytes: -1 } },`,
          `  { $limit: 10 }`,
          `])`
        ].join('\n')
      };
    case 'unused-index':
      return { kind: 'tree', label: 'Show in the tree' };
    case 'new-field':
      if (!finding.path) return null;
      return {
        kind: 'query',
        label: 'Show documents',
        title: `${collection}: ${finding.path}`,
        code: limited(`${on(collection)}.find({ ${key(finding.path)}: { $exists: true } })`)
      };
    case 'new-type': {
      const aliases = TYPE_ALIASES[finding.type];
      if (!finding.path || !aliases) return null;
      return {
        kind: 'query',
        label: 'Show documents',
        title: `${collection}: ${finding.path} as ${finding.type}`,
        code: limited(
          `${on(collection)}.find({ ${key(finding.path)}: { $type: [${aliases.map(quote).join(', ')}] } })`
        )
      };
    }
    case 'foreign-key-no-index':
      return {
        kind: 'sql',
        label: 'Open CREATE INDEX',
        title: `${collection}: index`,
        text: finding.sql
      };
    case 'no-primary-key':
      return {
        kind: 'sql',
        label: 'Open ADD PRIMARY KEY',
        title: `${collection}: primary key`,
        text: finding.sql
      };
    case 'type-mismatch':
      return {
        kind: 'sql',
        label: 'Open ALTER COLUMN',
        title: `${collection}: types`,
        text: finding.sql
      };
    case 'skip-index-on-key':
      return {
        kind: 'sql',
        label: 'Open DROP INDEX',
        title: `${collection}: ${finding.index}`,
        text: finding.sql
      };
    // A new sorting key needs a new table: there is no one statement to open.
    case 'no-sorting-key':
      return null;
    case 'large-arrays':
    case 'new-collection':
      return null;
  }
}
