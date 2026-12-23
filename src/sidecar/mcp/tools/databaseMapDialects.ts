/**
 * The words, the map access and the joins of each engine's map tools. `databaseMapTools.ts` runs
 * one set of handlers over them.
 */
import type {
  DatabaseMap,
  DatabaseMapRelationship,
  RelationshipEnd,
  ScanOptions
} from '@shared/databaseMap/databaseMap';
import { endLabel, lookupStage } from '@shared/databaseMap/databaseMapText';
import {
  CLICKHOUSE_PROVIDER_ID,
  POSTGRESQL_PROVIDER_ID,
  SQLITE_PROVIDER_ID
} from '@shared/providers/providerTypes';
import {
  clickhouseJoin,
  joinPathSql,
  joinPipelineText,
  sqliteJoin
} from '../../databaseMap/joinPath';
import type { MapProvider } from '../../databaseMap/mapProvider';
import { profileNotFound } from '../answers/toolAnswers';
import type { MCPToolResult } from '../approval/approvalBroker';
import type { MCPToolContext } from '../mcpToolContext';
import { SQLITE_ONLY_MAIN_TEXT } from './browsing/sqliteBrowsing';
import { toolFeature } from './schemaTools';

type ToolAnswer = MCPToolResult;

/** What a map tool reads and writes, for one database of one profile. */
interface MapAccess {
  map(): Promise<DatabaseMap>;
  startScan(
    options: ScanOptions,
    resume: boolean
  ): Promise<{ scanId: string; alreadyRunning: boolean }>;
  add(input: {
    source: RelationshipEnd;
    target: RelationshipEnd;
    note?: string;
    mcpClient?: string;
    signal?: AbortSignal;
  }): Promise<DatabaseMapRelationship | null>;
}

/**
 * One provider's map tools: their names, their words, how a call reaches its map, and the join a
 * line or a path is written as. Every engine runs the same set of handlers.
 */
export interface MapDialect {
  prefix: 'mongodb' | 'postgresql' | 'clickhouse' | 'sqlite';
  /** The engine's name in the tools' words. */
  engineName: string;
  /** The map of a profile's database, or the answer that refuses it. */
  access(connectionId: string, dbName: string): Promise<MapAccess | ToolAnswer>;
  /** A relationship's two ends as the tools write them. */
  label(end: RelationshipEnd): string;
  /** What a line joins as: MongoDB's `$lookup` stage, or a SQL join in the map's database. */
  joinOf(r: DatabaseMapRelationship, dbName: string): Record<string, unknown>;
  /** A path's text: a `$lookup` pipeline, or a SQL join in the map's database. */
  pathOf(
    start: string,
    steps: Parameters<typeof joinPipelineText>[1],
    dbName: string
  ): Record<string, unknown>;
  /** A database with no scan: the note `_get` adds. A catalog map always has its read. */
  noScanNote: string;
  words: {
    get: string;
    scan: string;
    open: string;
    joinPath: string;
    findings: string;
    setVerdict: string;
    item: string;
    toField: string;
  };
}

/** The dialect refused the call: the value is the answer, not an access. */
export const isAnswer = (value: MapAccess | ToolAnswer): value is ToolAnswer => 'content' in value;

/**
 * The profile and its `databaseMap` feature, resolved before any work. A profile of another
 * provider throws its stable code.
 */
function mongodbDialect(deps: MCPToolContext): MapDialect {
  const { databaseMapModel } = deps;
  return {
    prefix: 'mongodb',
    engineName: 'MongoDB',
    async access(connectionId, dbName) {
      const resolved = await toolFeature(deps, connectionId, 'databaseMap');
      if (!resolved) return profileNotFound(`Connection ${connectionId} not found`);
      const { connection, feature } = resolved;
      return {
        map: () => databaseMapModel.get(connection, dbName),
        startScan: (options, resume) =>
          databaseMapModel.startScan(connection, dbName, {
            options,
            ...(resume ? { resume: true } : {}),
            clients: feature
          }),
        add: (input) =>
          databaseMapModel.addRelationship({
            connection,
            dbName,
            source: input.source,
            target: input.target,
            origin: 'mcp',
            ...(input.note ? { note: input.note } : {}),
            ...(input.mcpClient ? { mcpClient: input.mcpClient } : {}),
            clients: feature,
            ...(input.signal ? { signal: input.signal } : {})
          })
      };
    },
    label: (end) => `${end.collection}.${end.path}`,
    joinOf: (r) => ({ lookup: lookupStage(r) }),
    pathOf: (start, steps) => ({ pipeline: joinPipelineText(start, steps) }),
    noScanNote: 'No scan yet: the references are empty. Call mongodb_map_scan to build the map.',
    words: {
      get: "Read a database's map: its collections, and the references between them (a field in one collection that holds another collection's _id or key), each with a tier (verified, likely, possible), a score, the evidence in words, and the $lookup stage that follows it. Answers from what the last scan found and never starts one: call mongodb_map_scan when there is no scan. On a large database pass collectionName and hops to get one collection and its neighbours. includeFields adds each collection's fields and types.",
      scan: "Start a scan that builds a database's map: it samples each collection, finds the fields that reference other collections, and looks a few sampled values up to check them. Budgeted: one command at a time, each with a 3-second limit, and a whole-scan limit. Returns at once; call mongodb_map_get to read the progress and the result. A scan already running is not started twice. resume continues a stopped scan from where it stopped.",
      open: "Open a database's map in a tab, or bring its open tab to the front, and optionally select a collection or a relationship (an id from mongodb_map_get). Nothing is scanned and nothing is written.",
      joinPath:
        "The shortest chain of references between two collections of a database's map, and the $lookup pipeline that follows it, as text. Each reference can be walked either way. Only what the map shows by default is used (verified, likely and confirmed), and nothing is run: read the pipeline, then run it with query_execute if it is what you want.",
      findings:
        "The Database Map's findings for a database: observations from the last scan's sample that may need attention, such as a reference with no index, a field with mixed types, ObjectIds stored as strings, unmatched references, names that differ only by case, large documents or arrays, and unused indexes. Each says how much it looked at. Hidden findings are left out unless includeHidden is true.",
      setVerdict:
        "Confirm, dismiss or clear the verdict on a relationship of a database's map (a relationshipId from mongodb_map_get), or add one the scan did not find. What you write is stored as yours: the user sees that an assistant decided it, and can undo it. A relationship you add counts as likely until the user confirms it, and its values are checked once when it is added.",
      item: 'collection',
      toField: 'For add: the field it holds, usually _id'
    }
  };
}

/** A SQL engine's map of a profile's database through its map provider. */
async function sqlAccess(
  deps: MCPToolContext,
  providerId: string,
  provider: MapProvider | undefined,
  connectionId: string,
  dbName: string
): Promise<MapAccess | ToolAnswer> {
  // The provider gate refuses a profile of another provider before the call gets here.
  if ((await deps.profileService.providerOf(connectionId)) !== providerId || !provider) {
    return profileNotFound(`Connection ${connectionId} not found`);
  }
  // A SQLite file has one database, main.
  if (providerId === SQLITE_PROVIDER_ID && dbName !== 'main') {
    return { content: [{ type: 'text', text: SQLITE_ONLY_MAIN_TEXT }], isError: true };
  }
  const target = { connectionId, dbName };
  return {
    map: () => provider.map(target),
    startScan: (options) => provider.startScan(target, { options }),
    add: (input) =>
      provider.addLine({
        target,
        source: input.source,
        end: input.target,
        origin: 'mcp',
        ...(input.note ? { note: input.note } : {}),
        ...(input.mcpClient ? { mcpClient: input.mcpClient } : {}),
        ...(input.signal ? { signal: input.signal } : {})
      })
  };
}

function postgresqlDialect(deps: MCPToolContext): MapDialect {
  return {
    prefix: 'postgresql',
    engineName: 'PostgreSQL',
    access: (connectionId, dbName) =>
      sqlAccess(deps, POSTGRESQL_PROVIDER_ID, deps.postgresqlMap, connectionId, dbName),
    label: endLabel,
    joinOf: (r) => ({
      join: joinPathSql(r.source.collection, [
        {
          relationship: r,
          from: r.source.collection,
          to: r.target.collection,
          direction: 'forward'
        }
      ])
    }),
    pathOf: (start, steps) => ({ sql: joinPathSql(start, steps) }),
    noScanNote: 'The map has no lines yet.',
    words: {
      get: "Read a PostgreSQL database's map: its tables, views and materialized views by schema (named schema.table, quoted when not plain lower case), and the lines between them: each declared foreign key (exact, verified, with every column in key order) and each likely line a column's name suggests, with a tier, a score, the evidence in words, and the SQL join that follows it. Each call reads the catalog with three bounded queries and no table row. On a large database pass collectionName (a table's schema.table) and hops to get one table and its neighbours. includeFields adds each table's columns and types.",
      scan: "Check a PostgreSQL map's likely lines against their values: for each line one bounded statement reads a sample of the column's distinct values and looks them up in the target key, and the evidence moves the line to verified, keeps it likely, or lowers it. Declared foreign keys need no check. Returns at once; call postgresql_map_get to read the progress and the result. A scan already running is not started twice, and a stopped one starts again from the first line.",
      open: "Open a PostgreSQL database's map in a tab, or bring its open tab to the front, and optionally select a table (schema.table) or a line (an id from postgresql_map_get). Nothing is checked and nothing is written.",
      joinPath:
        "The shortest chain of lines between two tables of a PostgreSQL database's map (each schema.table), and the SQL join that follows it, as text, with every key column and a LIMIT. Each line can be walked either way. Only what the map shows by default is used (declared, verified, likely and confirmed), and nothing is run: read the SQL, then run it with query_execute if it is what you want.",
      findings:
        "A PostgreSQL map's findings, read from the catalog: a foreign key with no index that leads with its columns, a table with no primary key, and a foreign key between columns of different types. Each has the SQL that would address it; nothing runs it. Hidden findings are left out unless includeHidden is true.",
      setVerdict:
        "Confirm, dismiss or clear the verdict on a likely line of a PostgreSQL database's map (a relationshipId from postgresql_map_get), or add a line the map does not have. A declared foreign key takes no verdict. What you write is stored as yours: the user sees that an assistant decided it, and can undo it. A line you add counts as likely until the user confirms it, and its values are checked once when it is added.",
      item: 'table',
      toField: "For add: the column it holds, usually the target table's primary key"
    }
  };
}

/**
 * ClickHouse's six tools: the same handlers over its map provider. A
 * node is a table's bare name in the one database, every line is inferred from the names (no
 * foreign keys), and no line is Verified: only a confirm makes it a link. The join is
 * written for ClickHouse, which builds a JOIN's right table in memory.
 */
function clickhouseDialect(deps: MCPToolContext): MapDialect {
  return {
    prefix: 'clickhouse',
    engineName: 'ClickHouse',
    access: (connectionId, dbName) =>
      sqlAccess(deps, CLICKHOUSE_PROVIDER_ID, deps.clickhouseMap, connectionId, dbName),
    label: (end) => `${end.collection}.${end.path}`,
    joinOf: (r, dbName) => ({
      join: joinPathSql(
        r.source.collection,
        [
          {
            relationship: r,
            from: r.source.collection,
            to: r.target.collection,
            direction: 'forward'
          }
        ],
        100,
        clickhouseJoin(dbName)
      )
    }),
    pathOf: (start, steps, dbName) => ({
      sql: joinPathSql(start, steps, 100, clickhouseJoin(dbName))
    }),
    noScanNote: 'The map has no lines yet.',
    words: {
      get: "Read a ClickHouse database's map: its tables, views and materialized views (each by its name in the database), and the likely lines a column's name suggests, such as events.user_id to users.id, with a tier, a score, the evidence in words, and the SQL join that follows it. ClickHouse has no foreign keys and no unique keys, so no line is verified: a line links only when the user or you confirm it. Each call reads the catalog with three bounded queries and no table row. On a large database pass collectionName and hops to get one table and its neighbours. includeFields adds each table's columns and types.",
      scan: "Check a ClickHouse map's likely lines against their values: for each line one bounded statement (a time limit and a row limit) reads a sample of the column's distinct values and looks them up in the target column. The evidence keeps a line likely or lowers it; it never makes one verified. A login that cannot set a time limit gets no value check. Returns at once; call clickhouse_map_get to read the progress and the result.",
      open: "Open a ClickHouse database's map in a tab, or bring its open tab to the front, and optionally select a table or a line (an id from clickhouse_map_get). Nothing is checked and nothing is written.",
      joinPath:
        "The shortest chain of lines between two tables of a ClickHouse database's map, and the SQL join that follows it, as text, with a LIMIT. ClickHouse builds a JOIN's right table in memory, so the LIMIT does not bound that work. Each line can be walked either way. Only what the map shows by default is used (likely and confirmed), and nothing is run: read the SQL, then run it with query_execute if it is what you want.",
      findings:
        "A ClickHouse map's findings, read from the catalog: a MergeTree table with no sorting key, and a skip index on the column that leads the primary key, with the SQL that would drop it; nothing runs it. Hidden findings are left out unless includeHidden is true.",
      setVerdict:
        "Confirm, dismiss or clear the verdict on a line of a ClickHouse database's map (a relationshipId from clickhouse_map_get), or add a line the map does not have. A confirmed line is the only one a result's cell links by. What you write is stored as yours: the user sees that an assistant decided it, and can undo it. A line you add is checked once when it is added.",
      item: 'table',
      toField: "For add: the column it holds, usually a column of the target table's primary key"
    }
  };
}

/**
 * SQLite's six tools: the same handlers over its map provider. A
 * node is a table's name in the main file, a declared foreign key is a verified line, and SQLite
 * has unique keys, so a Scan can make a likely line verified. The join has no database prefix.
 */
function sqliteDialect(deps: MCPToolContext): MapDialect {
  return {
    prefix: 'sqlite',
    engineName: 'SQLite',
    access: (connectionId, dbName) =>
      sqlAccess(deps, SQLITE_PROVIDER_ID, deps.sqliteMap, connectionId, dbName),
    label: (end) => `${end.collection}.${end.path}`,
    joinOf: (r) => ({
      join: joinPathSql(
        r.source.collection,
        [
          {
            relationship: r,
            from: r.source.collection,
            to: r.target.collection,
            direction: 'forward'
          }
        ],
        100,
        sqliteJoin()
      )
    }),
    pathOf: (start, steps) => ({ sql: joinPathSql(start, steps, 100, sqliteJoin()) }),
    noScanNote: 'The map has no lines yet.',
    words: {
      get: "Read a SQLite file's map (dbName is always main): its tables and views (each by its name), the declared foreign keys as verified lines with every column in key order, and the likely lines a column's name suggests, such as orders.customer_id to customers.id, with a tier, a score, the evidence in words, and the SQL join that follows it. Each call reads the file's catalog once and no table row. On a large file pass collectionName and hops to get one table and its neighbours. includeFields adds each table's columns and declared types.",
      scan: "Check a SQLite map's likely lines against their values: for each line one bounded statement reads a sample of the column's distinct values and looks them up in the target column. SQLite has unique keys, so a line whose values all match a unique column can become verified. Returns at once; call sqlite_map_get to read the progress and the result.",
      open: "Open a SQLite file's map in a tab, or bring its open tab to the front, and optionally select a table or a line (an id from sqlite_map_get). Nothing is checked and nothing is written.",
      joinPath:
        "The shortest chain of lines between two tables of a SQLite file's map, and the SQL join that follows it, as text, with a LIMIT. Each line can be walked either way. Only what the map shows by default is used (verified, likely and confirmed), and nothing is run: read the SQL, then run it with query_execute if it is what you want.",
      findings:
        "A SQLite map's findings, read from the catalog: a foreign key that no index leads with, with the CREATE INDEX that would add one; nothing runs it. Hidden findings are left out unless includeHidden is true.",
      setVerdict:
        "Confirm, dismiss or clear the verdict on a line of a SQLite file's map (a relationshipId from sqlite_map_get), or add a line the map does not have. What you write is stored as yours: the user sees that an assistant decided it, and can undo it. A line you add is checked once when it is added.",
      item: 'table',
      toField: "For add: the column it holds, usually the target table's primary key"
    }
  };
}

/** The dialect of each engine with a map, in the order their tools are registered. */
export function mapDialects(deps: MCPToolContext): MapDialect[] {
  return [
    mongodbDialect(deps),
    postgresqlDialect(deps),
    clickhouseDialect(deps),
    sqliteDialect(deps)
  ];
}
