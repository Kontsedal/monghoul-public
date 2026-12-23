/**
 * The SELECT shape a grid edit needs: one SELECT of one table, with plain columns or `*`, and
 * WHERE, ORDER BY, LIMIT and OFFSET. Pure: it reads the parser's tree only.
 *
 * The shape is the first gate, not the proof. The capture (`postgresqlEditCapture.ts`) maps every
 * result column to the table through the driver's relation OID and attribute number, and the
 * catalog read checks the table itself. A shape the check refuses gives a read-only result.
 */
import type { AstNode, PostgresStatement } from '../statements/postgresqlParser';

type Node = AstNode;

/** The one table the SELECT reads, as the text names it. */
export interface EditableSelect {
  schema: string | null;
  name: string;
}

/** The clauses that make a result something other than rows of one table. */
const REFUSED_CLAUSES = [
  'withClause',
  'distinctClause',
  'groupClause',
  'groupDistinct',
  'havingClause',
  'windowClause',
  'lockingClause',
  'intoClause',
  'valuesLists'
] as const;

/** Whether `value` holds, at any depth, a key `key`; an own stack, as the classifier's walk. */
function holdsKey(value: unknown, key: string): boolean {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === null || typeof next !== 'object') continue;
    if (Array.isArray(next)) {
      for (const item of next) stack.push(item);
      continue;
    }
    for (const [name, child] of Object.entries(next)) {
      if (name === key) return true;
      stack.push(child);
    }
  }
  return false;
}

const present = (value: unknown) =>
  value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0);

const nameOf = (field: Node): string | null =>
  typeof field?.String?.sval === 'string' ? field.String.sval : null;

/**
 * A target that is a plain column of the table or `*`: `col`, `t.col`, `schema.t.col`, `t.*`.
 * `qualifiers` are the names the table answers to (its alias, or its name).
 */
function plainTarget(target: Node, qualifiers: ReadonlySet<string>): boolean {
  const ref = target?.ResTarget?.val?.ColumnRef;
  const fields: Node[] | undefined = ref?.fields;
  if (!Array.isArray(fields) || fields.length === 0 || fields.length > 3) return false;
  const last = fields[fields.length - 1];
  const lastOk = last?.A_Star !== undefined || nameOf(last) !== null;
  if (!lastOk) return false;
  if (fields.length === 1) return true;
  const qualifier = nameOf(fields[fields.length - 2]);
  return qualifier !== null && qualifiers.has(qualifier);
}

/** The one table of an editable SELECT, or null when the shape is not one. */
export function editableSelect(statement: PostgresStatement): EditableSelect | null {
  if (statement.node !== 'SelectStmt') return null;
  const select: Node = (statement.stmt as Node).SelectStmt;
  if (select?.op !== 'SETOP_NONE' || select.larg || select.rarg) return null;
  for (const clause of REFUSED_CLAUSES) if (present(select[clause])) return null;
  const from: Node[] | undefined = select.fromClause;
  if (!Array.isArray(from) || from.length !== 1) return null;
  const range = from[0]?.RangeVar;
  if (!range || typeof range.relname !== 'string' || range.catalogname) return null;
  // A three-part qualifier names the table with its schema, so `schema.t.col` is plain too.
  const qualifiers = new Set<string>([range.alias?.aliasname ?? range.relname]);
  const targets: Node[] | undefined = select.targetList;
  if (!Array.isArray(targets) || targets.length === 0) return null;
  for (const target of targets) {
    const fields: Node[] = target?.ResTarget?.val?.ColumnRef?.fields ?? [];
    if (fields.length === 3) {
      const schema = nameOf(fields[0]);
      const table = nameOf(fields[1]);
      if (range.alias || schema !== (range.schemaname ?? null) || table !== range.relname) {
        return null;
      }
      continue;
    }
    if (!plainTarget(target, qualifiers)) return null;
  }
  // A subquery anywhere (WHERE, ORDER BY, LIMIT) reads another table.
  if (holdsKey(select, 'SubLink') || holdsKey(select, 'RangeSubselect')) return null;
  return { schema: range.schemaname ?? null, name: range.relname };
}
