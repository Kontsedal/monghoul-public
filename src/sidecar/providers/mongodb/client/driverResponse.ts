/**
 * Reading a driver response by checking it rather than asserting it. A `listCollections` entry or a
 * `collStats` reply comes from a server version this app does not choose: a cast `validationLevel`
 * could carry any value into the UI, and `collStats` (deprecated from 6.2) differs across versions
 * and Atlas tiers, so an absent field read as zero would show 0 B for real data. These narrow
 * instead, fall back to a default, and log the unexpected value.
 */

import type { CollectionSizeStats } from '../../../connections/connectionsModel';
import { logger } from '../../../platform/logger';

const VALIDATION_LEVELS = ['off', 'moderate', 'strict'] as const;
const VALIDATION_ACTIONS = ['error', 'warn'] as const;

type ValidationLevel = (typeof VALIDATION_LEVELS)[number];
type ValidationAction = (typeof VALIDATION_ACTIONS)[number];

export interface CollectionValidation {
  validator: Record<string, unknown> | null;
  validationLevel: ValidationLevel;
  validationAction: ValidationAction;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * One of `allowed`, or the default.
 *
 * `undefined` is the ordinary case — a collection with no validator — so it takes the default
 * without a word. Anything else present and unrecognised is a server saying something this build
 * does not know, which is worth a line.
 */
function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
  field: string
): T {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value))
    return value as T;
  logger.warn(
    { field, value, allowed, using: fallback },
    'Unexpected value in a listCollections reply; using the default'
  );
  return fallback;
}

/**
 * The validation options of a collection, from its `listCollections` entry.
 *
 * Takes the whole entry rather than `options`, because "the collection does not exist" and "the
 * collection has no validator" are both `null` here and both mean the same thing to every caller.
 */
export function collectionValidation(info: unknown): CollectionValidation {
  const options = asRecord(asRecord(info)?.['options']);
  return {
    validator: asRecord(options?.['validator']),
    validationLevel: oneOf(
      options?.['validationLevel'],
      VALIDATION_LEVELS,
      'off',
      'validationLevel'
    ),
    validationAction: oneOf(
      options?.['validationAction'],
      VALIDATION_ACTIONS,
      'error',
      'validationAction'
    )
  };
}

/** True when the collection has a validator with at least one rule in it. */
export function hasValidator(info: unknown): boolean {
  const validator = collectionValidation(info).validator;
  return validator !== null && Object.keys(validator).length > 0;
}

/**
 * The usage figures for one index, from an `$indexStats` stage.
 *
 * `$indexStats` is a server-computed reply, so the rows arrive as bare `Document`s.
 * `accesses.since` is a `Date` from the server and `accesses.ops` a BSON Long on a busy index, so
 * neither is the plain field a cast implies.
 *
 * A row that does not carry both `name` and `accesses` is skipped.
 */
export function indexUsage(row: unknown): { name: string; ops: number; since: string } | null {
  const stat = asRecord(row);
  if (!stat) return null;
  const name = stat['name'];
  const accesses = asRecord(stat['accesses']);
  if (typeof name !== 'string' || !accesses) return null;

  const rawOps = accesses['ops'];
  const ops =
    typeof rawOps === 'number'
      ? rawOps
      : typeof rawOps === 'object' && rawOps !== null && 'toNumber' in rawOps
        ? (rawOps as { toNumber: () => number }).toNumber()
        : 0;

  const since = accesses['since'];
  const sinceIso =
    since instanceof Date
      ? since.toISOString()
      : typeof since === 'string' || typeof since === 'number'
        ? new Date(since).toISOString()
        : new Date().toISOString();

  return { name, ops: Number.isFinite(ops) ? ops : 0, since: sinceIso };
}

/**
 * The six numbers a size column shows, from a `collStats` reply.
 *
 * Every field is optional in practice. A missing field reads as 0, because a size column has to
 * show something, but the names of the missing ones are logged once per call — so "this
 * collection says 0 B" is traceable to the reply that did not carry `size` rather than to a
 * collection that is empty.
 */
export function collectionSizeStats(
  response: unknown,
  collectionName: string
): CollectionSizeStats {
  const stats = asRecord(response) ?? {};
  const missing: string[] = [];

  const num = (field: string): number => {
    const value = stats[field];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    // The driver returns a BSON Long for a large count, which carries its own `toNumber`.
    if (typeof value === 'object' && value !== null && 'toNumber' in value) {
      const converted = (value as { toNumber: () => number }).toNumber();
      if (Number.isFinite(converted)) return converted;
    }
    if (value !== undefined) missing.push(`${field} (${typeof value})`);
    else missing.push(field);
    return 0;
  };

  const sizeStats: CollectionSizeStats = {
    dataSize: num('size'),
    storageSize: num('storageSize'),
    documentCount: num('count'),
    avgDocumentSize: num('avgObjSize'),
    totalIndexSize: num('totalIndexSize'),
    indexCount: num('nindexes'),
    calculatedAt: new Date().toISOString()
  };

  // An empty collection legitimately has no `avgObjSize`, so a single absence is not news. Half
  // the reply missing is a shape this build does not understand.
  if (missing.length > 2) {
    logger.warn(
      { collectionName, missing, keys: Object.keys(stats).slice(0, 20) },
      'collStats did not carry the fields the size column reads; reporting zeros for them'
    );
  }

  return sizeStats;
}
