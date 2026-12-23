/**
 * The type color system: one CSS variable a value type, for MongoDB and PostgreSQL values alike.
 * The names keep their `mongo-type` prefix, so saved themes keep their colors.
 */

import type { MongoType } from './types';

const TYPE_MAP: Record<string, MongoType> = {
  string: 'string',
  str: 'string',
  number: 'number',
  num: 'number',
  int: 'int32',
  integer: 'int32',
  int32: 'int32',
  long: 'long',
  int64: 'long',
  double: 'double',
  float: 'double',
  decimal: 'decimal128',
  decimal128: 'decimal128',
  boolean: 'boolean',
  bool: 'boolean',
  objectid: 'objectId',
  oid: 'objectId',
  date: 'date',
  datetime: 'date',
  timestamp: 'timestamp',
  binary: 'binary',
  bin: 'binary',
  uuid: 'uuid',
  guid: 'uuid',
  regex: 'regexp',
  regexp: 'regexp',
  object: 'object',
  obj: 'object',
  array: 'array',
  arr: 'array',
  null: 'null',
  undefined: 'undefined',
  minkey: 'minKey',
  maxkey: 'maxKey',
  symbol: 'symbol',
  code: 'code',
  dbref: 'dbRef',
  ref: 'dbRef',
  // PostgreSQL's own tokens.
  interval: 'interval',
  other: 'other'
};

function normalizeMongoType(type: string | unknown): MongoType {
  if (typeof type !== 'string') return 'null';
  return TYPE_MAP[type.toLowerCase().trim()] || 'null';
}

/** The theme variable a type's colour lives in, for code that resolves a theme itself. */
export function mongoTypeVariable(type: string | unknown): string {
  return `--color-mongo-type-${normalizeMongoType(type)}`;
}

export function getMongoTypeColorCSS(type: string | unknown): string {
  const normalized = normalizeMongoType(type);
  return `var(--color-mongo-type-${normalized}, var(--color-foreground-tertiary))`;
}

export function getMongoTypeBgCSS(type: string | unknown): string {
  const normalized = normalizeMongoType(type);
  return `var(--color-mongo-type-${normalized}-bg, rgba(107, 114, 128, 0.2))`;
}
