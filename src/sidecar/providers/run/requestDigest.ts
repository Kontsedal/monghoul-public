import { createHash } from 'node:crypto';
import type { CommandRequest } from '@shared/providers/command/commandRequest';
import type { MongoRequest, MongoRunPolicy } from '@shared/providers/queryRun';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';

/**
 * The canonical execution digest of a MongoDB run: SHA-256, lowercase hex, of the UTF-8 JSON of
 * `[1, connectionId, configRevision, providerId, request.version, request.kind, request.database,
 * schema, request.text, parameters, effectiveRowCap, effectiveByteCap, policyMode, origin,
 * readPreference]`. MongoDB's schema, parameters and byte budget are null, [] and null; the policy
 * mode is `['mongodb-v1', sandboxOrigin, bypassWriteProtection]`. No tab, operation ID or display
 * setting, and no normalization: equal digests mean everything that decides what runs is equal.
 */
export function mongoExecutionDigest(input: {
  connectionId: string;
  configRevision: number;
  request: MongoRequest;
  resultLimit: number;
  policy: MongoRunPolicy;
}): string {
  return sha256Hex(JSON.stringify(mongoDigestTuple(input)));
}

/** The array the digest hashes; exported for its fixtures. */
export function mongoDigestTuple(input: {
  connectionId: string;
  configRevision: number;
  request: MongoRequest;
  resultLimit: number;
  policy: MongoRunPolicy;
}): unknown[] {
  const { request, policy } = input;
  return [
    1,
    input.connectionId,
    input.configRevision,
    request.providerId,
    request.version,
    request.kind,
    request.database,
    null,
    request.text,
    [],
    input.resultLimit,
    null,
    ['mongodb-v1', policy.sandboxOrigin, policy.bypassWriteProtection],
    policy.logOrigin,
    request.readPreference ?? null
  ];
}

/**
 * The canonical execution digest of a PostgreSQL run, the same array as
 * MongoDB's: `request.text` is the executed text (an EXPLAIN's too), the parameter pairs are
 * `[typeOid, text]` and a named one `[typeOid, text, name]`, the byte cap is the result budget, the policy mode is
 * `['postgresql-v1', accessMode, statementClass]` with the class the server parsed, and the last
 * slot is null, or `['page', rowOffset]` for a window past the first row, so every
 * digest of offset 0 stays the same.
 */
export function postgresqlExecutionDigest(input: {
  connectionId: string;
  configRevision: number;
  request: SqlRequest;
  resultLimit: number;
  /** The window's first row; absent or 0 for the first window. */
  rowOffset?: number;
  byteLimit: number;
  accessMode: string;
  statementClass: string;
  origin: 'user' | 'mcp';
}): string {
  return sha256Hex(JSON.stringify(postgresqlDigestTuple(input)));
}

/**
 * The canonical execution digest of a ClickHouse run: PostgreSQL's array with the
 * policy mode `['clickhouse-v1', accessMode, statementClass]`.
 */
export function clickhouseExecutionDigest(
  input: Parameters<typeof postgresqlExecutionDigest>[0]
): string {
  return sha256Hex(JSON.stringify(sqlDigestTuple('clickhouse-v1', input)));
}

/**
 * The canonical execution digest of a SQLite run: PostgreSQL's array with
 * the policy mode `['sqlite-v1', accessMode, statementClass]`.
 */
export function sqliteExecutionDigest(
  input: Parameters<typeof postgresqlExecutionDigest>[0]
): string {
  return sha256Hex(JSON.stringify(sqlDigestTuple('sqlite-v1', input)));
}

/**
 * The caller-input fingerprint of a SQL run, for every SQL engine: what the caller sent, before the profile's defaults, caps or
 * policy fill it in, so a profile edit does not change it. A write's receipt keeps it as its
 * submitted digest, and a repeated ID is the same request when it matches:
 * `[1, 'submission', 2, connectionId, request tuple, requestedResultLimit or null,
 * presentation, tabId or null, request revision or null]`, and the requested offset after them
 * only when it is above 0, so every digest of offset 0 stays the same.
 */
export function sqlSubmissionDigest(input: {
  connectionId: string;
  request: SqlRequest;
  /** The cap the caller asked for; null when it took the default. */
  requestedResultLimit: number | null;
  /** The window's first row the caller asked for; absent or 0 for the first. */
  requestedOffset?: number;
  presentation: string;
  tabId: string | null;
  requestRevision: number | null;
}): string {
  const { request } = input;
  return sha256Hex(
    JSON.stringify([
      1,
      'submission',
      2,
      input.connectionId,
      [
        request.providerId,
        request.version,
        request.kind,
        request.database,
        request.schema ?? null,
        request.text,
        request.parameters.map(parameterTuple)
      ],
      input.requestedResultLimit,
      input.presentation,
      input.tabId,
      input.requestRevision,
      ...(input.requestedOffset ? [input.requestedOffset] : [])
    ])
  );
}

/** The array the digest hashes; exported for its fixtures. */
export function postgresqlDigestTuple(
  input: Parameters<typeof postgresqlExecutionDigest>[0]
): unknown[] {
  return sqlDigestTuple('postgresql-v1', input);
}

/** A SQL engine's array, with the engine's tag in the policy mode. */
function sqlDigestTuple(
  tag: string,
  input: Parameters<typeof postgresqlExecutionDigest>[0]
): unknown[] {
  const { request } = input;
  return [
    1,
    input.connectionId,
    input.configRevision,
    request.providerId,
    request.version,
    request.kind,
    request.database,
    request.schema ?? null,
    request.text,
    request.parameters.map(parameterTuple),
    input.resultLimit,
    input.byteLimit,
    [tag, input.accessMode, input.statementClass],
    input.origin,
    input.rowOffset ? ['page', input.rowOffset] : null
  ];
}

/**
 * The canonical execution digest of a Redis console run:
 * `[1, connectionId, configRevision, 'redis', request.version, request.kind, request.database,
 * request.text, ['redis-v1', accessMode, commandClass], origin]`. Redis's reply bounds are
 * constants, so the array has no result limit.
 */
export function redisExecutionDigest(input: {
  connectionId: string;
  configRevision: number;
  request: CommandRequest;
  accessMode: 'read-only' | 'read-write';
  commandClass: 'read' | 'write';
  origin: 'user' | 'mcp';
}): string {
  const { request } = input;
  return sha256Hex(
    JSON.stringify([
      1,
      input.connectionId,
      input.configRevision,
      request.providerId,
      request.version,
      request.kind,
      request.database,
      request.text,
      ['redis-v1', input.accessMode, input.commandClass],
      input.origin
    ])
  );
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * One bound value in a digest. The name is added only when it is set, so a request with no names
 * keeps the digest it had before named values.
 */
function parameterTuple(parameter: SqlRequest['parameters'][number]): unknown[] {
  return parameter.name == null
    ? [parameter.typeOid, parameter.text]
    : [parameter.typeOid, parameter.text, parameter.name];
}
