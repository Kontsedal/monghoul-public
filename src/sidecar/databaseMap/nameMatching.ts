/**
 * Does a field's name name a collection? `customerId` names `customers`, `items.productId` names
 * `products`, `billingAccountId` ends in a name for `accounts`, and `parentId` points into its own
 * collection. An embedded reference names it with the key above its id: `customer._id` names
 * `customers`, and `product.sku` names `products.sku`.
 *
 * Name evidence is one input to `databaseMapScoring.ts`, and it is the input that lets an integer or a short
 * string reach Verified: ids 1..N match any collection that also counts from 1, so values alone
 * prove nothing for those types.
 */

import type { NameMatch } from '@shared/databaseMap/databaseMap';

/** Suffixes that mark a reference, longest first so `_ids` is tried before `_id`. */
const ID_SUFFIXES = ['_ids', '_id', 'ids', 'id', '_refs', '_ref', 'refs', 'ref'];

/**
 * Suffixes that mark a reference to a field other than `_id`: `couponCode` → `coupons.code`.
 * Each is also the target field's name.
 */
const KEY_SUFFIXES = ['code', 'key', 'slug', 'sku', 'uuid', 'email'];

/** Leaf names that point into their own collection. */
const SELF_NAMES = new Set(['parent', 'parentid', 'parent_id', 'ancestors', 'children']);

/** Leaf names that say only "the id", so the key above them names the collection. */
const ID_LEAVES = new Set(['_id', 'id']);

/** Lower case, with `_`, `-` and spaces removed: `Order_Items` → `orderitems`. */
function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[_\-\s]/g, '');
}

/** The singular of a normalized collection name: `categories` → `category`. */
export function singular(name: string): string {
  if (name.endsWith('ies') && name.length > 4) return `${name.slice(0, -3)}y`;
  if (/(sses|shes|ches|xes|zes)$/.test(name)) return name.slice(0, -2);
  if (name.endsWith('people')) return `${name.slice(0, -6)}person`;
  if (name.endsWith('s') && !name.endsWith('ss')) return name.slice(0, -1);
  return name;
}

/** The last key of a dot-notation path: `items.productId` → `productId`. */
function leafOf(path: string): string {
  const dot = path.lastIndexOf('.');
  return dot === -1 ? path : path.slice(dot + 1);
}

/** The key above the leaf: `order.customer._id` → `customer`. `null` for a top-level path. */
function parentOf(path: string): string | null {
  const parts = path.split('.');
  return parts.length >= 2 ? (parts[parts.length - 2] ?? null) : null;
}

/**
 * The target field a leaf names on its own: `_id` for `_id` or `id`, the key word for `code`,
 * `sku` and the rest. `null` for any other leaf.
 */
function keyWordOf(leaf: string): string | null {
  const lower = leaf.toLowerCase();
  if (ID_LEAVES.has(lower)) return '_id';
  return KEY_SUFFIXES.includes(lower) ? lower : null;
}

/**
 * The key that names what a path points at: the leaf, or the key above it when the leaf is only
 * an id or a key word. `customer._id` → `customer`, `customerId` → `customerId`.
 */
function namingKeyOf(path: string): string {
  const leaf = leafOf(path);
  return (keyWordOf(leaf) && parentOf(path)) || leaf;
}

export type FieldStem = {
  /** Normalized and singular: `customerId` → `customer`. */
  stem: string;
  /** The target field a key suffix names: `couponCode` → `code`. `_id` otherwise. */
  targetPath: string;
};

/**
 * What a field's leaf name says it points at. `null` when it has no reference suffix, which is
 * most fields: `status`, `total`, `createdAt`.
 *
 * A leaf that is only an id or a key word (`_id`, `id`, `code`, `sku`) takes its stem from the
 * key above it, because an embedded reference keeps the target's own field names:
 * `customer: { _id, name }`. A top-level `_id` or `id` is the document's own, so it has none.
 */
export function stemOf(path: string): FieldStem | null {
  const leaf = leafOf(path);
  const lower = leaf.toLowerCase();
  const keyWord = keyWordOf(leaf);
  if (keyWord) {
    const parent = parentOf(path);
    if (!parent) return null;
    const stem = singular(normalizeName(parent));
    return stem.length >= 2 ? { stem, targetPath: keyWord } : null;
  }
  for (const suffix of ID_SUFFIXES) {
    if (lower.length > suffix.length && lower.endsWith(suffix)) {
      const stem = singular(normalizeName(leaf.slice(0, leaf.length - suffix.length)));
      if (stem.length >= 2) return { stem, targetPath: '_id' };
    }
  }
  for (const suffix of KEY_SUFFIXES) {
    if (lower.length > suffix.length && lower.endsWith(suffix)) {
      const stem = singular(normalizeName(leaf.slice(0, leaf.length - suffix.length)));
      if (stem.length >= 2) return { stem, targetPath: suffix };
    }
  }
  return null;
}

export type NameCandidate = { collection: string; match: NameMatch; targetPath: string };

/**
 * Every collection the field's name points at, best match first. The source collection is
 * matched as `self` only through `SELF_NAMES` or an exact stem, so `categories.categoryId` is
 * not read as a self-reference by accident of spelling. `parent._id` is `parentId` embedded.
 */
export function nameCandidates(
  sourceCollection: string,
  path: string,
  collections: readonly string[]
): NameCandidate[] {
  const out: NameCandidate[] = [];
  const stem = stemOf(path);
  const namingKey = namingKeyOf(path);
  if (SELF_NAMES.has(normalizeName(namingKey)) || SELF_NAMES.has(namingKey.toLowerCase())) {
    out.push({
      collection: sourceCollection,
      match: 'self',
      targetPath: stem?.targetPath ?? '_id'
    });
  }
  if (!stem) return out;
  for (const collection of collections) {
    const name = singular(normalizeName(collection));
    if (name === stem.stem) {
      out.push({
        collection,
        match: collection === sourceCollection ? 'self' : 'exact',
        targetPath: stem.targetPath
      });
    } else if (stem.stem.length > name.length && name.length >= 3 && stem.stem.endsWith(name)) {
      out.push({ collection, match: 'partial', targetPath: stem.targetPath });
    }
  }
  const rank: Record<NameMatch, number> = { exact: 0, self: 1, partial: 2, none: 3 };
  return out.sort((a, b) => rank[a.match] - rank[b.match]);
}
