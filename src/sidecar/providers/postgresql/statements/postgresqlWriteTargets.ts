/**
 * The schemas a PostgreSQL write targets, for the confirm's schema row.
 * The parse tree is the rule: the relation, the sequence, the view, the routine or the type
 * that the top statement changes. A name with no schema gives null: the run's search path finds
 * it, and the tab's schema is first on that path.
 *
 * A statement whose targets this module cannot name gives `undefined`, so the confirm names no
 * schema rather than a wrong one: DO and CALL, a data-modifying CTE, a COMMENT, a temporary
 * relation, and every node not listed below.
 */
import type { AstNode, PostgresStatement } from './postgresqlParser';

type Body = AstNode;

/** One target: its schema, or null for a name with no schema. */
type Target = string | null;

/** The schema of a `RangeVar`; `undefined` for a temporary relation, which is in `pg_temp`. */
function rangeVarSchema(rangeVar: Body): Target | undefined {
  if (!rangeVar || typeof rangeVar.relname !== 'string') return undefined;
  if (rangeVar.relpersistence === 't') return undefined;
  return typeof rangeVar.schemaname === 'string' && rangeVar.schemaname !== ''
    ? rangeVar.schemaname
    : null;
}

/** The schema of a qualified name list (`schema.name`, `db.schema.name`); null for one part. */
function nameListSchema(items: Body): Target | undefined {
  if (!Array.isArray(items) || items.length === 0) return undefined;
  if (items.length === 1) return null;
  const schema = items.at(-2)?.String?.sval;
  return typeof schema === 'string' ? schema : undefined;
}

/** The nodes whose `relation` is the relation they change. */
const RELATION_NODES = new Set([
  'InsertStmt',
  'UpdateStmt',
  'DeleteStmt',
  'MergeStmt',
  'AlterTableStmt',
  'CreateStmt',
  'IndexStmt',
  'RefreshMatViewStmt',
  'ClusterStmt',
  'CreateTrigStmt',
  'RuleStmt',
  'RenameStmt'
]);

/** The nodes that write through a CTE: the top node is then not the only target. */
const WRITE_KEYS = new Set(['InsertStmt', 'UpdateStmt', 'DeleteStmt', 'MergeStmt']);

/** Whether a CTE list holds a write, at any depth. */
function cteWrites(withClause: Body): boolean {
  const stack: unknown[] = [withClause];
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === null || typeof next !== 'object') continue;
    for (const [key, child] of Object.entries(next)) {
      if (WRITE_KEYS.has(key)) return true;
      stack.push(child);
    }
  }
  return false;
}

/**
 * The objects that belong to a relation: the name list is the relation's name, then the object's
 * own name (`DROP TRIGGER audit ON sales.orders` is `sales`, `orders`, `audit`).
 */
const SUBORDINATE_OBJECTS = new Set(['OBJECT_TRIGGER', 'OBJECT_RULE', 'OBJECT_POLICY']);

/** The objects whose name list starts with an index method (`DROP OPERATOR CLASS c USING btree`). */
const METHOD_FIRST_OBJECTS = new Set(['OBJECT_OPCLASS', 'OBJECT_OPFAMILY']);

function dropObjectSchema(object: Body, removeType: unknown): Target | undefined {
  // DROP SCHEMA names the schema itself.
  if (removeType === 'OBJECT_SCHEMA') {
    const name = object?.String?.sval;
    return typeof name === 'string' ? name : undefined;
  }
  if (object?.List) {
    const items: unknown = object.List.items;
    if (!Array.isArray(items)) return undefined;
    if (SUBORDINATE_OBJECTS.has(String(removeType))) return nameListSchema(items.slice(0, -1));
    if (METHOD_FIRST_OBJECTS.has(String(removeType))) return nameListSchema(items.slice(1));
    return nameListSchema(items);
  }
  if (object?.ObjectWithArgs) return nameListSchema(object.ObjectWithArgs.objname);
  if (object?.TypeName) return nameListSchema(object.TypeName.names);
  return undefined;
}

/** Each target of the top node, or `undefined` when this module cannot name them. */
function targetsOf(node: string, body: Body): Array<Target | undefined> | undefined {
  if (body?.withClause && cteWrites(body.withClause)) return undefined;
  if (RELATION_NODES.has(node)) return [rangeVarSchema(body.relation)];
  switch (node) {
    case 'TruncateStmt':
      return (body.relations ?? []).map((item: Body) => rangeVarSchema(item?.RangeVar));
    case 'DropStmt':
      return (body.objects ?? []).map((item: Body) => dropObjectSchema(item, body.removeType));
    case 'VacuumStmt':
      return (body.rels ?? []).map((item: Body) => rangeVarSchema(item?.VacuumRelation?.relation));
    case 'CreateSeqStmt':
    case 'AlterSeqStmt':
      return [rangeVarSchema(body.sequence)];
    case 'ViewStmt':
      return [rangeVarSchema(body.view)];
    case 'CreateTableAsStmt':
      return [rangeVarSchema(body.into?.rel)];
    case 'CompositeTypeStmt':
      return [rangeVarSchema(body.typevar)];
    case 'CreateFunctionStmt':
      return [nameListSchema(body.funcname)];
    case 'CreateDomainStmt':
      return [nameListSchema(body.domainname)];
    case 'CreateEnumStmt':
    case 'AlterEnumStmt':
      return [nameListSchema(body.typeName)];
    case 'CreateSchemaStmt':
      return typeof body.schemaname === 'string' ? [body.schemaname] : undefined;
    default:
      return undefined;
  }
}

/**
 * The schema of each target of `statement`, null for a name with no schema, in the order the
 * statement names them; `undefined` when this module cannot name every target.
 */
export function postgresqlWriteTargets(statement: PostgresStatement): Target[] | undefined {
  const body: Body = (statement.stmt as Body)[statement.node];
  const targets = targetsOf(statement.node, body ?? {});
  if (!targets || targets.length === 0 || targets.includes(undefined)) return undefined;
  return targets as Target[];
}
