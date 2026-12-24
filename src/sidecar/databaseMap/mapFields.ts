/**
 * A stored schema (`collections.schema`) as the rows a map box draws: every field, nested ones
 * under their parent, each with the one type word the map prints.
 *
 * The words: `T` for one type, `T[]` for an array of one type, `mixed` for more than one. `null`
 * and `undefined` do not count as a type, because a field that is sometimes null is still the one
 * type it holds when it holds anything. Int32, Double and Long together are `number`, because
 * the driver stores one JS number as either. A field in fewer than all sampled documents is
 * optional.
 */

import type { DatabaseMapField } from '@shared/databaseMap/databaseMap';
import type { CollectionSchema, SchemaField } from '../connections/connectionsModel';

const ABSENT = new Set(['null', 'undefined']);

/** The numeric types a stored schema may name, folded into the `number` the scan's samples hold. */
const NUMBER_TYPES = new Set(['number', 'Int32', 'Double', 'Long']);

/** One type word for a set of types: the type itself, `number` for numbers only, else null. */
function oneType(types: readonly string[]): string | null {
  if (types.length === 1) return types[0] ?? null;
  return types.every((type) => NUMBER_TYPES.has(type)) ? 'number' : null;
}

/** The one type word the map prints for a field. */
export function displayType(types: readonly string[]): string {
  const present = types.filter((type) => !ABSENT.has(type));
  if (present.length === 0) return types.length > 0 ? 'null' : 'unknown';
  const only = oneType(present);
  if (only === null) return 'mixed';
  const array = /^array<(.+)>$/.exec(only);
  if (array?.[1]) {
    const member = oneType(array[1].split('|').filter((type) => !ABSENT.has(type)));
    return member === null ? 'mixed[]' : `${member}[]`;
  }
  return only === 'array' ? 'array' : only;
}

/**
 * The type a path holds most in the stored schema, for the scan's type evidence.
 *
 * It is compared with the types of the scan's own sample, which is promoted, so every number
 * type reads `number` there. A v2 schema names Int32 and Double apart, and without the fold a
 * collection with numeric ids would stop matching the references that point at it.
 */
export function fieldTypes(schema: CollectionSchema | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const field of flattenSchema(schema)) {
    if (field.type !== 'mixed' && field.type !== 'unknown') {
      const type = field.type.endsWith('[]') ? field.type.slice(0, -2) : field.type;
      out.set(field.path, NUMBER_TYPES.has(type) ? 'number' : type);
    }
  }
  return out;
}

/** Every field, depth first, `_id` first at the top level, as the schema analyzer orders them. */
export function flattenSchema(schema: CollectionSchema | undefined): DatabaseMapField[] {
  if (!schema || schema.fields.length === 0) return [];
  const out: DatabaseMapField[] = [];
  const walk = (fields: readonly SchemaField[], prefix: string, depth: number) => {
    for (const field of fields) {
      const path = prefix ? `${prefix}.${field.name}` : field.name;
      out.push({
        path,
        depth,
        type: displayType(field.types),
        optional: schema.sampleSize > 0 && field.count < schema.sampleSize
      });
      if (field.nested && field.nested.length > 0) walk(field.nested, path, depth + 1);
    }
  };
  walk(schema.fields, '', 0);
  return out;
}
