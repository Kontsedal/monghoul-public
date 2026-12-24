/**
 * Which relations a PostgreSQL statement reads more than once. The server names
 * one table and column for both aliases of a self-join, so a result's composite key could pair
 * `a.customer_id` with `b.region` from another row. The lookups link a key of more columns only
 * for a relation the statement reads one time.
 *
 * The parse tree is the rule: each `RangeVar` is one read of a relation, also in a subquery, a
 * CTE or a join. A name with no schema can be any relation of that name, so it counts for each.
 * A CTE read more than once, and a text the parser cannot read, give null: the reads cannot be
 * told apart.
 */
import { parsePostgresStatements } from './postgresqlParser';

/** One relation of the result, by its schema and name. */
export interface ReadRelation {
  schema: string;
  name: string;
}

/** Each `RangeVar` of a parse tree, and each CTE name. */
function readsOf(tree: unknown): { ranges: { schema?: string; name: string }[]; ctes: string[] } {
  const ranges: { schema?: string; name: string }[] = [];
  const ctes: string[] = [];
  const stack: unknown[] = [tree];
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === null || typeof next !== 'object') continue;
    if (Array.isArray(next)) {
      stack.push(...next);
      continue;
    }
    for (const [key, child] of Object.entries(next)) {
      if (key === 'RangeVar' && child && typeof child === 'object') {
        const range = child as { schemaname?: unknown; relname?: unknown };
        if (typeof range.relname === 'string') {
          ranges.push({
            name: range.relname,
            ...(typeof range.schemaname === 'string' && range.schemaname !== ''
              ? { schema: range.schemaname }
              : {})
          });
        }
      } else if (key === 'CommonTableExpr' && child && typeof child === 'object') {
        const name = (child as { ctename?: unknown }).ctename;
        if (typeof name === 'string') ctes.push(name);
      }
      stack.push(child);
    }
  }
  return { ranges, ctes };
}

/**
 * The relations of `relations` that the statement `text` reads more than once, as their index in
 * `relations`; null when the reads cannot be told apart.
 */
export async function relationsReadMoreThanOnce(
  text: string,
  relations: readonly ReadRelation[]
): Promise<ReadonlySet<number> | null> {
  let parsed: Awaited<ReturnType<typeof parsePostgresStatements>>;
  try {
    parsed = await parsePostgresStatements(text);
  } catch {
    return null;
  }
  if (!parsed.ok || parsed.statements.length !== 1) return null;
  const { ranges, ctes } = readsOf(parsed.statements[0]?.stmt);
  // A CTE read more than once reads its own relations more than once too.
  for (const cte of new Set(ctes)) {
    if (ranges.filter((range) => range.schema === undefined && range.name === cte).length > 1) {
      return null;
    }
  }
  const out = new Set<number>();
  relations.forEach((relation, index) => {
    const reads = ranges.filter(
      (range) =>
        range.name === relation.name &&
        (range.schema === undefined || range.schema === relation.schema)
    );
    if (reads.length > 1) out.add(index);
  });
  return out;
}
