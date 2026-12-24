import { DB_MEMBERS_THAT_ARE_NOT_COLLECTIONS } from './astWalkers';

/**
 * Extracts all collection names referenced in MongoDB query code.
 *
 * Detects collections from:
 * - `db.collection("name")` / `db.getCollection("name")` calls
 * - the shell shorthand, `db.name.find(…)`
 * - Stage properties: `$lookup.from`, `$graphLookup.from`, `$unionWith.coll`,
 *   `$merge.into`, `$out` values
 *
 * Used to trigger auto schema analysis for referenced collections.
 */

/**
 * Extract all unique collection names referenced in the code.
 * Uses lightweight regex patterns — no AST needed since we're just scanning
 * for string literals in known positions.
 */
export function extractReferencedCollections(code: string): string[] {
  const names = new Set<string>();

  // db.collection("name") / db.getCollection("name")
  for (const m of code.matchAll(/(?:db\.)?(?:collection|getCollection)\s*\(\s*["']([^"']+)["']/g)) {
    names.add(m[1]!);
  }

  // The SHELL SHORTHAND — `db.orders.find(…)`. Without it a tab written the shell way triggered
  // no schema analysis at all, so the completion provider had nothing to suggest from even after
  // it learned to resolve the collection: the two halves of the shorthand have to land together.
  // A method call is required after the name, so a bare `db.orders` is not read as a reference,
  // and the excluded names are the driver's own members that the shorthand loses to.
  for (const m of code.matchAll(/\bdb\.([A-Za-z_$][\w$]*)\s*\.\s*[A-Za-z_$][\w$]*\s*\(/g)) {
    const name = m[1]!;
    if (!DB_MEMBERS_THAT_ARE_NOT_COLLECTIONS.has(name)) names.add(name);
  }

  // Stage properties that reference collection names:
  // from: "name", into: "name", coll: "name"
  for (const m of code.matchAll(/(?:from|into|coll)\s*:\s*["']([^"']+)["']/g)) {
    names.add(m[1]!);
  }

  // $out: "name" (string form, not object form)
  for (const m of code.matchAll(/\$out\s*:\s*["']([^"']+)["']/g)) {
    names.add(m[1]!);
  }

  return [...names].sort();
}
