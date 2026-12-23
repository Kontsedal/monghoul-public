import type { SchemaField } from '@shared/types';

/**
 * Flattening an analyzed schema into the dotted paths a completion list is made of, and the
 * operator sets that are worth offering for the type found at one.
 */
export const collectAllFieldPaths = (fields: SchemaField[], prefix = ''): string[] => {
  const paths: string[] = [];
  for (const field of fields) {
    const fullPath = prefix ? `${prefix}.${field.name}` : field.name;
    paths.push(fullPath);
    if (field.nested && field.nested.length > 0) {
      paths.push(...collectAllFieldPaths(field.nested, fullPath));
    }
  }
  return paths;
};

// Collect field paths with type metadata for stage-aware completions
export type FieldPathInfo = {
  path: string;
  types: string[];
  isArray: boolean;
  isObjectId: boolean;
};

export const collectFieldPathsWithInfo = (fields: SchemaField[], prefix = ''): FieldPathInfo[] => {
  const result: FieldPathInfo[] = [];
  for (const field of fields) {
    if (!field?.name || !Array.isArray(field.types)) continue;
    const fullPath = prefix ? `${prefix}.${field.name}` : field.name;
    const isArray = field.types.some((t) => typeof t === 'string' && t.startsWith('array'));
    const isObjectId = field.types.includes('ObjectId');
    result.push({ path: fullPath, types: field.types, isArray, isObjectId });
    if (field.nested && Array.isArray(field.nested) && field.nested.length > 0) {
      result.push(...collectFieldPathsWithInfo(field.nested, fullPath));
    }
  }
  return result;
};

// Type-aware operator priority mapping for query context
const NUMERIC_OPERATORS = new Set([
  '$eq',
  '$ne',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$in',
  '$nin',
  '$exists',
  '$type',
  '$mod'
]);
const STRING_OPERATORS = new Set([
  '$eq',
  '$ne',
  '$in',
  '$nin',
  '$regex',
  '$not',
  '$exists',
  '$type'
]);
const BOOLEAN_OPERATORS = new Set(['$eq', '$ne', '$exists', '$type']);
const OBJECTID_OPERATORS = new Set(['$eq', '$ne', '$in', '$nin', '$exists', '$type']);
const DATE_OPERATORS = new Set([
  '$eq',
  '$ne',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$in',
  '$nin',
  '$exists',
  '$type'
]);
const ARRAY_OPERATORS = new Set([
  '$all',
  '$elemMatch',
  '$size',
  '$in',
  '$nin',
  '$exists',
  '$type',
  '$not'
]);

export const getTypeAwareOperators = (fieldInfo: FieldPathInfo | undefined): Set<string> => {
  if (!fieldInfo) return new Set();
  const types = fieldInfo.types;
  if (types.some((t) => ['number', 'Long', 'Int32', 'Double', 'Decimal128'].includes(t)))
    return NUMERIC_OPERATORS;
  if (types.includes('Date')) return DATE_OPERATORS;
  if (types.includes('ObjectId')) return OBJECTID_OPERATORS;
  if (types.includes('boolean')) return BOOLEAN_OPERATORS;
  if (types.includes('string')) return STRING_OPERATORS;
  if (fieldInfo.isArray) return ARRAY_OPERATORS;
  return new Set();
};

/** The schema-derived datasets a suggestion is built from, memoized by the editor off `dbSchemas`. */
