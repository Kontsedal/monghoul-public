/**
 * The name and the `createIndex` command of a MongoDB index with a collation.
 * A module with one small import, so the Create index window reads it without the plan
 * code.
 *
 * The server refuses a second index of the same keys with the server's own name, so an index with
 * a collation gets a name of its own (checked on 8.0.15): the keys, the locale and the strength,
 * then four characters that tell it from a collation that differs in any other field
 * (`status_1_en_2_k3f9`). The simple collation is `status_1_simple`.
 */
import { collectionCall } from '../../codeLiterals';

/** The fields of a collation that decide string order, in one order: `version` is no setting. */
export function settingsOf(collation: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(collation)
      .filter((field) => field !== 'version')
      .sort()
      .map((field) => [field, collation[field]])
  );
}

/** Four base-36 characters of a 32-bit FNV-1a hash of the text. */
function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(4, '0').slice(-4);
}

/** The name of an index of `keys` with `collation`. */
export function collatedIndexName(
  keys: Record<string, number>,
  collation: Record<string, unknown>
): string {
  const parts = Object.entries(keys).map(([field, dir]) => `${field}_${dir}`);
  const locale = collation['locale'];
  if (locale === 'simple') return [...parts, 'simple'].join('_');
  for (const field of ['locale', 'strength']) {
    const value = collation[field];
    if (typeof value === 'string' || typeof value === 'number') parts.push(String(value));
  }
  parts.push(shortHash(settingsOf(collation)));
  return parts.join('_');
}

/** `base`, or `base_2`, `base_3` and on: the first that no name of `taken` holds. */
export function freeIndexName(base: string, taken: ReadonlySet<string>): string {
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
  return name;
}

/** The `createIndex` command of an offer: the keys, then the name and the collation it carries. */
export function indexCommand(
  collection: string,
  keys: Record<string, number>,
  options: { name?: string; collation?: Record<string, unknown> } = {}
): string {
  const { name, collation } = options;
  const option = collation ? `, ${JSON.stringify({ name, collation })}` : '';
  return `${collectionCall(collection)}.createIndex(${JSON.stringify(keys)}${option})`;
}
