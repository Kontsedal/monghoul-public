/**
 * The statement allowlist over the parser's AST: every node it does not name is refused. The class
 * decides the transaction: `read` runs READ ONLY, `dml` and `ddl` write. Row locks and
 * data-modifying CTEs are found at any depth.
 */
import {
  type PostgresqlDestructiveReason,
  type PostgresqlRefusalReason,
  settingValueText,
  unsafeSettingText
} from '@shared/providers/postgresql/postgresqlAnalysis';
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import { postgresqlExplainVersionRefusal } from '@shared/providers/postgresql/postgresqlExplainOptions';
import type { SqlStatementClass } from '@shared/providers/sql/sqlAnalysis';
import type { AstNode, PostgresStatement } from './postgresqlParser';

export interface PostgresqlClassification {
  command: string;
  statementClass: SqlStatementClass;
  allowed: boolean;
  requiresDestructiveReview: boolean;
  reasonCode?: PostgresqlRefusalReason;
  /** Why it is refused, when the default "<command> does not run in Monghoul." says too little. */
  reasonText?: string;
  /** A SET or RESET of a setting a script may change; the plan checks the context. */
  session?: PostgresqlSessionSetting;
  /** Runs only outside a transaction block: VACUUM, CONCURRENTLY forms, REINDEX SCHEMA. */
  noTransaction?: true;
}

/** What a SET or RESET changes. */
export interface PostgresqlSessionSetting {
  /** The setting, in lower case; null for RESET ALL. */
  name: string | null;
  /** SET LOCAL: it ends with the transaction. */
  local: boolean;
  /** RESET, or SET ... TO DEFAULT. */
  reset: boolean;
  /** The value `set_config` takes; null for a reset. */
  value: string | null;
}

/** Settings a script may SET; time limits, encoding, role and authorization stay with the run. */
const SAFE_SETTINGS = new Set([
  'work_mem',
  'maintenance_work_mem',
  'random_page_cost',
  'seq_page_cost',
  'effective_cache_size',
  'effective_io_concurrency',
  'default_statistics_target',
  'join_collapse_limit',
  'from_collapse_limit',
  'max_parallel_workers_per_gather',
  'plan_cache_mode',
  'constraint_exclusion',
  'cursor_tuple_fraction',
  'search_path'
]);
const SAFE_SETTING_PREFIXES = ['enable_', 'cpu_', 'geqo', 'jit', 'parallel_'];

/** A prefix match takes only plain identifiers, so `jit.custom` never matches. */
const safeSetting = (name: string) =>
  SAFE_SETTINGS.has(name) ||
  (/^[a-z_][a-z0-9_]*$/.test(name) &&
    SAFE_SETTING_PREFIXES.some((prefix) => name.startsWith(prefix)));

/**
 * A SET value for `set_config`, sent bound since a backslash could end a string early; null for an
 * expression.
 */
function settingValue(name: string, args: Body[] | undefined): string | null {
  const parts: string[] = [];
  for (const arg of args ?? []) {
    const constant = arg?.A_Const;
    if (!constant) return null;
    if (constant.sval) {
      const text = String(constant.sval.sval ?? '');
      parts.push(name === 'search_path' ? quoteIdentifier(text) : text);
    } else if (constant.ival) {
      parts.push(String(constant.ival.ival ?? 0));
    } else if (constant.fval) {
      parts.push(String(constant.fval.fval));
    } else if (constant.boolval) {
      parts.push(constant.boolval.boolval ? 'on' : 'off');
    } else {
      return null;
    }
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

/** The AST as plain data: the classifier reads fields by name. */
type Body = AstNode;

const WRITE_NODES = new Set(['InsertStmt', 'UpdateStmt', 'DeleteStmt', 'MergeStmt']);

/** Any key at any depth; an explicit stack, since deep expressions overflow recursion. */
function holds(value: unknown, test: (key: string, child: Body) => boolean): boolean {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === null || typeof next !== 'object') continue;
    if (Array.isArray(next)) {
      for (const item of next) stack.push(item);
      continue;
    }
    for (const [key, child] of Object.entries(next)) {
      if (test(key, child)) return true;
      stack.push(child);
    }
  }
  return false;
}

const holdsWrite = (value: unknown) => holds(value, (key) => WRITE_NODES.has(key));
const holdsLock = (value: unknown) => holds(value, (key) => key === 'lockingClause');
const holdsInto = (value: unknown) => holds(value, (key) => key === 'intoClause');

/** The nodes whose `replace` is OR REPLACE. A rule always gives `rule`, replaced or not. */
const REPLACE_NODES = new Set(['ViewStmt', 'CreateFunctionStmt', 'CreateTrigStmt']);

/** VACUUM FULL: a `full` option that is not `false`, `off` or 0. */
function vacuumFull(body: Body): boolean {
  return (body?.options ?? []).some((option: Body) => {
    const element = option?.DefElem;
    if (element?.defname !== 'full') return false;
    const arg = element.arg;
    if (arg === undefined) return true;
    const value = arg.Boolean?.boolval ?? arg.String?.sval ?? arg.Integer?.ival;
    return !(value === false || value === 0 || value === 'false' || value === 'off');
  });
}

/** A node's `options` hold a DefElem named `name`. */
const holdsOption = (body: Body, name: string) =>
  (body?.options ?? []).some((option: Body) => option?.DefElem?.defname === name);

/** The ALTER TABLE actions that lose data: a dropped column, a column of a new type. */
const LOSSY_ALTER = new Set(['AT_DropColumn', 'AT_AlterColumnType']);

/** The reason one node of the tree gives, or null. */
function reasonOf(key: string, child: Body): PostgresqlDestructiveReason | null {
  // DO and CALL run code Monghoul cannot read, so they always ask.
  if (key === 'DoStmt' || key === 'CallStmt') return 'opaque-code';
  // The commands that replace, rewrite or change later statements.
  if (REPLACE_NODES.has(key) && child?.replace === true) return 'or-replace';
  if (key === 'AlterSeqStmt' && holdsOption(child, 'restart')) return 'sequence-restart';
  if (key === 'RefreshMatViewStmt') return 'refresh';
  if (key === 'ClusterStmt') return 'rewrite';
  if (key === 'VacuumStmt' && child?.is_vacuumcmd && vacuumFull(child)) return 'rewrite';
  if (key === 'RuleStmt') return 'rule';
  // A trigger turned off stops its checks without a word.
  if (key === 'AlterTableCmd' && child?.subtype === 'AT_DisableTrig') return 'disable-trigger';
  if (key === 'DropStmt') return 'drop';
  if (key === 'TruncateStmt') return 'truncate';
  if ((key === 'UpdateStmt' || key === 'DeleteStmt') && !child?.whereClause) return 'no-where';
  if (key === 'behavior' && child === 'DROP_CASCADE') return 'cascade';
  if ((key === 'fk_del_action' || key === 'fk_upd_action') && child === 'c') return 'cascade';
  if (key === 'AlterTableCmd' && LOSSY_ALTER.has(child?.subtype)) {
    return child.subtype === 'AT_DropColumn' ? 'drop-column' : 'alter-column-type';
  }
  if (key === 'MergeWhenClause') {
    if (child?.commandType === 'CMD_DELETE') return 'merge-delete';
    if (child?.matchKind === 'MERGE_WHEN_NOT_MATCHED_BY_SOURCE') return 'merge-by-source';
  }
  return null;
}

function destructive(stmt: unknown): boolean {
  return holds(stmt, (key, child) => reasonOf(key, child) !== null);
}

/** Every reason the statement needs review, each once; empty for none. */
export function destructiveReasons(statement: PostgresStatement): PostgresqlDestructiveReason[] {
  const reasons = new Set<PostgresqlDestructiveReason>();
  holds(statement.stmt, (key, child) => {
    const reason = reasonOf(key, child);
    if (reason) reasons.add(reason);
    return false;
  });
  return [...reasons];
}

/** A schema name that is the session's temporary schema. */
const TEMP_SCHEMA = /^pg_temp(?:_\d+)?$/;

/** The keys of a qualified name list: a routine's, a domain's and an enum type's. */
const NAME_LIST_KEYS = new Set(['funcname', 'domainname', 'typeName']);

/** A DDL statement that names the temporary schema makes or changes a temporary object. */
const namesTempSchema = (stmt: unknown) =>
  holds(
    stmt,
    (key, child) =>
      (key === 'schemaname' && typeof child === 'string' && TEMP_SCHEMA.test(child)) ||
      // `pg_temp.f`: a list of names whose first is the temporary schema.
      (NAME_LIST_KEYS.has(key) &&
        Array.isArray(child) &&
        child.length > 1 &&
        typeof child[0]?.String?.sval === 'string' &&
        TEMP_SCHEMA.test(child[0].String.sval))
  );

const ALTER_TABLE_COMMANDS = new Set([
  'AT_AddColumn',
  'AT_DropColumn',
  'AT_ColumnDefault',
  'AT_SetNotNull',
  'AT_DropNotNull',
  'AT_AlterColumnType',
  'AT_AddConstraint',
  'AT_DropConstraint',
  'AT_ValidateConstraint',
  // Statistics, identity, a constraint's timing and a named trigger on or off.
  'AT_SetStatistics',
  'AT_AddIdentity',
  'AT_SetIdentity',
  'AT_DropIdentity',
  'AT_AlterConstraint',
  'AT_EnableTrig',
  'AT_DisableTrig'
]);
const DROP_TYPES = new Map([
  ['OBJECT_TABLE', 'DROP TABLE'],
  ['OBJECT_INDEX', 'DROP INDEX'],
  ['OBJECT_SCHEMA', 'DROP SCHEMA'],
  // The tree's Drop of a view: destructive, so always reviewed.
  ['OBJECT_VIEW', 'DROP VIEW'],
  ['OBJECT_MATVIEW', 'DROP MATERIALIZED VIEW'],
  // The objects of routine development.
  ['OBJECT_SEQUENCE', 'DROP SEQUENCE'],
  ['OBJECT_TYPE', 'DROP TYPE'],
  ['OBJECT_DOMAIN', 'DROP DOMAIN'],
  ['OBJECT_FUNCTION', 'DROP FUNCTION'],
  ['OBJECT_PROCEDURE', 'DROP PROCEDURE'],
  ['OBJECT_TRIGGER', 'DROP TRIGGER'],
  ['OBJECT_RULE', 'DROP RULE']
]);
const COMMENT_TYPES = new Set([
  'OBJECT_TABLE',
  'OBJECT_COLUMN',
  'OBJECT_INDEX',
  'OBJECT_SCHEMA',
  'OBJECT_VIEW',
  'OBJECT_MATVIEW',
  'OBJECT_SEQUENCE',
  'OBJECT_FUNCTION',
  'OBJECT_PROCEDURE',
  'OBJECT_TYPE',
  'OBJECT_DOMAIN',
  'OBJECT_TRIGGER',
  'OBJECT_TABCONSTRAINT'
]);

/** The refused nodes that have a reason of their own. */
const REFUSED_NODES: Record<string, [string, PostgresqlRefusalReason]> = {
  CopyStmt: ['COPY', 'copy'],
  PrepareStmt: ['PREPARE', 'prepared-statement'],
  ExecuteStmt: ['EXECUTE', 'prepared-statement'],
  DeallocateStmt: ['DEALLOCATE', 'prepared-statement'],
  DiscardStmt: ['DISCARD', 'session-setting'],
  TransactionStmt: ['TRANSACTION', 'transaction-control'],
  CheckPointStmt: ['CHECKPOINT', 'maintenance'],
  CreateRoleStmt: ['CREATE ROLE', 'administration'],
  AlterRoleStmt: ['ALTER ROLE', 'administration'],
  AlterRoleSetStmt: ['ALTER ROLE', 'administration'],
  DropRoleStmt: ['DROP ROLE', 'administration'],
  GrantStmt: ['GRANT', 'administration'],
  GrantRoleStmt: ['GRANT', 'administration'],
  AlterDefaultPrivilegesStmt: ['ALTER DEFAULT PRIVILEGES', 'administration'],
  ReassignOwnedStmt: ['REASSIGN OWNED', 'administration'],
  DropOwnedStmt: ['DROP OWNED', 'administration'],
  CreatedbStmt: ['CREATE DATABASE', 'administration'],
  AlterDatabaseStmt: ['ALTER DATABASE', 'administration'],
  AlterDatabaseSetStmt: ['ALTER DATABASE', 'administration'],
  DropdbStmt: ['DROP DATABASE', 'administration'],
  CreateExtensionStmt: ['CREATE EXTENSION', 'administration'],
  AlterExtensionStmt: ['ALTER EXTENSION', 'administration'],
  AlterExtensionContentsStmt: ['ALTER EXTENSION', 'administration'],
  AlterSystemStmt: ['ALTER SYSTEM', 'administration'],
  CreateTableSpaceStmt: ['CREATE TABLESPACE', 'administration'],
  DropTableSpaceStmt: ['DROP TABLESPACE', 'administration'],
  LoadStmt: ['LOAD', 'administration']
};

/** A node that names a schema object change: a refused one is `unlisted-ddl`, not a statement. */
const DDL_NODE = /^(?:Create|Alter|Drop|Define|View|Rule|Comment|Rename|SecLabel|CompositeType)/;

function refused(command: string, reasonCode: PostgresqlRefusalReason): PostgresqlClassification {
  return {
    command,
    statementClass: 'unsupported',
    allowed: false,
    requiresDestructiveReview: false,
    reasonCode
  };
}

function allowedAs(
  command: string,
  statementClass: 'read' | 'dml' | 'ddl',
  stmt: unknown
): PostgresqlClassification {
  return {
    command,
    statementClass,
    allowed: true,
    requiresDestructiveReview: statementClass !== 'read' && destructive(stmt)
  };
}

/** SELECT, VALUES, TABLE and the DML nodes: a lock or an INTO anywhere refuses them. */
function queryClass(node: string, body: Body, stmt: unknown): PostgresqlClassification {
  const command = node === 'SelectStmt' ? 'SELECT' : node.slice(0, -4).toUpperCase();
  if (holdsInto(body)) return refused(command, 'select-into');
  if (holdsLock(body)) return refused(command, 'row-lock');
  return allowedAs(command, node === 'SelectStmt' && !holdsWrite(body) ? 'read' : 'dml', stmt);
}

/** EXPLAIN is a read; EXPLAIN ANALYZE runs the statement, so only a read SELECT may be wrapped. */
function explainClass(body: Body): PostgresqlClassification {
  const options: Body[] = body.options ?? [];
  // Any `analyze` option counts, whatever its value: `ANALYZE false` and `ANALYZE 0` too.
  const analyze = options.some((option) => {
    const name = option?.DefElem?.defname;
    return name === 'analyze' || name === 'analyse';
  });
  const inner = body.query as Body | undefined;
  const innerNode = inner ? (Object.keys(inner)[0] ?? '') : '';
  const known = innerNode === 'SelectStmt' || WRITE_NODES.has(innerNode);
  const wrapped = known ? queryClass(innerNode, inner?.[innerNode] ?? {}, inner) : null;
  if (analyze && !(innerNode === 'SelectStmt' && wrapped?.statementClass === 'read')) {
    return refused('EXPLAIN', 'explain-analyze');
  }
  if (!wrapped?.allowed) return refused('EXPLAIN', 'explain-other');
  return {
    command: 'EXPLAIN',
    statementClass: 'read',
    allowed: true,
    requiresDestructiveReview: false
  };
}

/** A plain persistent table; LIKE, WITH, tablespace, access method and ON COMMIT are refused. */
function createTableClass(body: Body, stmt: unknown): PostgresqlClassification {
  const elements: Body[] = body.tableElts ?? [];
  const plain =
    body.relation?.relpersistence === 'p' &&
    body.partspec === undefined &&
    body.partbound === undefined &&
    body.inhRelations === undefined &&
    body.ofTypename === undefined &&
    body.options === undefined &&
    body.tablespacename === undefined &&
    body.accessMethod === undefined &&
    (body.oncommit === undefined || body.oncommit === 'ONCOMMIT_NOOP') &&
    elements.every((element) => element?.TableLikeClause === undefined);
  return plain ? allowedAs('CREATE TABLE', 'ddl', stmt) : refused('CREATE TABLE', 'unlisted-ddl');
}

function alterTableClass(body: Body, stmt: unknown): PostgresqlClassification {
  const commands: Body[] = body.cmds ?? [];
  const plain =
    body.objtype === 'OBJECT_TABLE' &&
    commands.length > 0 &&
    commands.every((cmd) => ALTER_TABLE_COMMANDS.has(cmd?.AlterTableCmd?.subtype));
  return plain ? allowedAs('ALTER TABLE', 'ddl', stmt) : refused('ALTER TABLE', 'unlisted-ddl');
}

/** The objects `RENAME TO` may rename; a view's, a materialized view's and a schema's are the tree's Rename. */
const RENAME_TYPES = new Map([
  ['OBJECT_TABLE', 'ALTER TABLE'],
  ['OBJECT_VIEW', 'ALTER VIEW'],
  ['OBJECT_MATVIEW', 'ALTER MATERIALIZED VIEW'],
  ['OBJECT_SCHEMA', 'ALTER SCHEMA'],
  // The objects of routine development.
  ['OBJECT_INDEX', 'ALTER INDEX'],
  ['OBJECT_SEQUENCE', 'ALTER SEQUENCE'],
  ['OBJECT_TYPE', 'ALTER TYPE'],
  ['OBJECT_DOMAIN', 'ALTER DOMAIN'],
  ['OBJECT_FUNCTION', 'ALTER FUNCTION'],
  ['OBJECT_PROCEDURE', 'ALTER PROCEDURE'],
  ['OBJECT_TRIGGER', 'ALTER TRIGGER']
]);

/** A view's column rename stays refused. */
function renameClass(body: Body, stmt: unknown): PostgresqlClassification {
  if (body.renameType === 'OBJECT_COLUMN' && body.relationType === 'OBJECT_TABLE') {
    return allowedAs('ALTER TABLE', 'ddl', stmt);
  }
  const command = RENAME_TYPES.get(body.renameType);
  return command ? allowedAs(command, 'ddl', stmt) : refused('ALTER', 'unlisted-ddl');
}

/** A plain persistent view; CREATE OR REPLACE gets the `or-replace` review. */
function viewClass(body: Body, stmt: unknown): PostgresqlClassification {
  const plain = body.view?.relpersistence === 'p' && body.options === undefined;
  return plain ? allowedAs('CREATE VIEW', 'ddl', stmt) : refused('CREATE VIEW', 'unlisted-ddl');
}

/** The query runs now, so it is checked as a read; temporary or unlogged is refused. */
function createTableAsClass(body: Body, stmt: unknown): PostgresqlClassification {
  const command =
    body.objtype === 'OBJECT_MATVIEW' ? 'CREATE MATERIALIZED VIEW' : 'CREATE TABLE AS';
  const plain =
    (body.objtype === 'OBJECT_TABLE' || body.objtype === 'OBJECT_MATVIEW') &&
    body.into?.rel?.relpersistence === 'p' &&
    body.into?.options === undefined &&
    body.into?.tableSpaceName === undefined &&
    body.into?.accessMethod === undefined &&
    body.query?.SelectStmt !== undefined &&
    !holdsLock(body.query) &&
    !holdsInto(body.query) &&
    !holdsWrite(body.query);
  return plain ? allowedAs(command, 'ddl', stmt) : refused(command, 'unlisted-ddl');
}

/** A command the server runs outside a transaction block only. */
const outsideTransaction = (command: string, stmt: unknown): PostgresqlClassification => ({
  ...allowedAs(command, 'ddl', stmt),
  noTransaction: true
});

/** A maintenance refusal that says what to do. */
const maintenanceRefusal = (command: string, reasonText: string): PostgresqlClassification => ({
  ...refused(command, 'maintenance'),
  reasonText
});

/** Whole-database REINDEX and CLUSTER are refused. */
function maintenanceClass(node: string, body: Body, stmt: unknown): PostgresqlClassification {
  switch (node) {
    case 'VacuumStmt':
      return body.is_vacuumcmd
        ? outsideTransaction('VACUUM', stmt)
        : allowedAs('ANALYZE', 'ddl', stmt);
    case 'ReindexStmt': {
      if (body.kind === 'REINDEX_OBJECT_DATABASE' || body.kind === 'REINDEX_OBJECT_SYSTEM') {
        return maintenanceRefusal(
          'REINDEX',
          'REINDEX DATABASE and REINDEX SYSTEM do not run in Monghoul. Reindex a schema, a table or an index.'
        );
      }
      const one = body.kind === 'REINDEX_OBJECT_TABLE' || body.kind === 'REINDEX_OBJECT_INDEX';
      const concurrent = (body.params ?? []).some(
        (param: Body) => param?.DefElem?.defname === 'concurrently'
      );
      return one && !concurrent
        ? allowedAs('REINDEX', 'ddl', stmt)
        : outsideTransaction('REINDEX', stmt);
    }
    case 'RefreshMatViewStmt':
      return body.concurrent
        ? outsideTransaction('REFRESH MATERIALIZED VIEW', stmt)
        : allowedAs('REFRESH MATERIALIZED VIEW', 'ddl', stmt);
    default:
      return body.relation
        ? allowedAs('CLUSTER', 'ddl', stmt)
        : maintenanceRefusal(
            'CLUSTER',
            'CLUSTER with no table rewrites every clustered table of the database, so it does not run in Monghoul. Name the table.'
          );
  }
}

/** A persistent sequence: a temporary or an unlogged one is not in the list. */
function sequenceClass(body: Body, stmt: unknown): PostgresqlClassification {
  return body.sequence?.relpersistence === 'p'
    ? allowedAs('CREATE SEQUENCE', 'ddl', stmt)
    : refused('CREATE SEQUENCE', 'unlisted-ddl');
}

/** A SET or RESET of a safe setting is a session-changing read, allowed in a script only. */
function settingClass(body: Body): PostgresqlClassification {
  const kind = String(body.kind);
  const command = kind.startsWith('VAR_RESET') ? 'RESET' : 'SET';
  // SET ... TO DEFAULT is a RESET of the setting.
  const reset = command === 'RESET' || kind === 'VAR_SET_DEFAULT';
  if (kind === 'VAR_RESET_ALL') {
    return {
      ...allowedAs('RESET', 'read', null),
      session: { name: null, local: false, reset, value: null }
    };
  }
  const name = typeof body.name === 'string' ? body.name.toLowerCase() : '';
  if (kind !== 'VAR_SET_VALUE' && kind !== 'VAR_SET_DEFAULT' && kind !== 'VAR_RESET') {
    return refused(command, 'session-setting');
  }
  if (!safeSetting(name)) {
    return { ...refused(command, 'session-setting'), reasonText: unsafeSettingText(command, name) };
  }
  const value = reset ? null : settingValue(name, body.args);
  if (!reset && value === null) {
    return { ...refused(command, 'session-setting'), reasonText: settingValueText(name) };
  }
  return {
    ...allowedAs(command, 'read', null),
    session: { name, local: body.is_local === true, reset, value }
  };
}

/** The class of one parsed statement. */
export function classifyStatement(statement: PostgresStatement): PostgresqlClassification {
  const classification = classifyNode(statement);
  // DDL on the temporary schema makes or changes a temporary object, which the allowlist refuses.
  if (classification.statementClass === 'ddl' && namesTempSchema(statement.stmt)) {
    return refused(classification.command, 'unlisted-ddl');
  }
  return classification;
}

function classifyNode(statement: PostgresStatement): PostgresqlClassification {
  const node = statement.node;
  const stmt = statement.stmt;
  const body: Body = (stmt as Body)[node] ?? {};
  switch (node) {
    case 'SelectStmt':
    case 'InsertStmt':
    case 'UpdateStmt':
    case 'DeleteStmt':
    case 'MergeStmt':
      return queryClass(node, body, stmt);
    case 'VariableShowStmt':
      return allowedAs('SHOW', 'read', stmt);
    case 'ExplainStmt':
      return explainClass(body);
    case 'CreateStmt':
      return createTableClass(body, stmt);
    case 'CreateSchemaStmt':
      return body.schemaElts === undefined
        ? allowedAs('CREATE SCHEMA', 'ddl', stmt)
        : refused('CREATE SCHEMA', 'unlisted-ddl');
    case 'AlterTableStmt':
      return alterTableClass(body, stmt);
    case 'RenameStmt':
      return renameClass(body, stmt);
    case 'ViewStmt':
      return viewClass(body, stmt);
    // CONCURRENTLY runs outside a transaction block.
    case 'IndexStmt':
      return body.concurrent
        ? outsideTransaction('CREATE INDEX', stmt)
        : allowedAs('CREATE INDEX', 'ddl', stmt);
    case 'DropStmt': {
      const command = DROP_TYPES.get(body.removeType);
      if (body.concurrent) {
        return body.removeType === 'OBJECT_INDEX'
          ? outsideTransaction('DROP INDEX', stmt)
          : refused(command ?? 'DROP', 'concurrent-index');
      }
      return command ? allowedAs(command, 'ddl', stmt) : refused('DROP', 'unlisted-ddl');
    }
    case 'TruncateStmt':
      return allowedAs('TRUNCATE TABLE', 'ddl', stmt);
    case 'CommentStmt':
      return COMMENT_TYPES.has(body.objtype)
        ? allowedAs('COMMENT', 'ddl', stmt)
        : refused('COMMENT', 'unlisted-ddl');
    case 'CreateTableAsStmt':
      return createTableAsClass(body, stmt);
    // Routines, triggers and rules: the user's own draft only (`contextRefusal`).
    case 'CreateSeqStmt':
      return sequenceClass(body, stmt);
    case 'AlterSeqStmt':
      return allowedAs('ALTER SEQUENCE', 'ddl', stmt);
    case 'CreateEnumStmt':
    case 'CompositeTypeStmt':
      return allowedAs('CREATE TYPE', 'ddl', stmt);
    case 'AlterEnumStmt':
      return allowedAs('ALTER TYPE', 'ddl', stmt);
    case 'CreateDomainStmt':
      return allowedAs('CREATE DOMAIN', 'ddl', stmt);
    case 'CreateFunctionStmt':
      return allowedAs(body.is_procedure ? 'CREATE PROCEDURE' : 'CREATE FUNCTION', 'ddl', stmt);
    case 'CreateTrigStmt':
      return allowedAs('CREATE TRIGGER', 'ddl', stmt);
    case 'RuleStmt':
      return allowedAs('CREATE RULE', 'ddl', stmt);
    case 'VacuumStmt':
    case 'ReindexStmt':
    case 'RefreshMatViewStmt':
    case 'ClusterStmt':
      return maintenanceClass(node, body, stmt);
    // Always asks, since the code can change anything.
    case 'DoStmt':
      return allowedAs('DO', 'dml', stmt);
    case 'CallStmt':
      return allowedAs('CALL', 'dml', stmt);
    case 'VariableSetStmt':
      return settingClass(body);
  }
  // The tag of a transaction or a RESET statement is in its kind: `TRANS_STMT_COMMIT` is COMMIT.
  if (node === 'TransactionStmt' && typeof body.kind === 'string') {
    return refused(
      body.kind.replace('TRANS_STMT_', '').replaceAll('_', ' '),
      'transaction-control'
    );
  }
  const known = REFUSED_NODES[node];
  if (known) return refused(known[0], known[1]);
  return refused(node, DDL_NODE.test(node) ? 'unlisted-ddl' : 'unlisted-statement');
}

/** A form newer than the server, refused before dispatch. */
export interface PostgresqlVersionRefusal {
  feature: string;
  minimumVersion: number;
}

/** The first form this `server_version_num` cannot run, or null. */
export function versionRefusal(
  statement: PostgresStatement,
  serverVersion: number
): PostgresqlVersionRefusal | null {
  const stmt = statement.stmt as Body;
  if (statement.node === 'ExplainStmt') {
    const options: Body[] = stmt.ExplainStmt?.options ?? [];
    const names = options.flatMap((option) => {
      const name = option?.DefElem?.defname;
      return typeof name === 'string' ? [name] : [];
    });
    const explained = postgresqlExplainVersionRefusal(names, serverVersion);
    if (explained) return explained;
  }
  const gates: Array<[number, string, () => boolean]> = [
    [
      180000,
      'RETURNING WITH (OLD | NEW AS ...)',
      () =>
        holds(stmt, (key, child) => key === 'returningClause' && (child?.options ?? []).length > 0)
    ],
    [
      170000,
      'MERGE inside WITH',
      () =>
        holds(
          stmt,
          (key, child) => key === 'CommonTableExpr' && child?.ctequery?.MergeStmt !== undefined
        )
    ],
    [
      170000,
      'MERGE ... RETURNING',
      () => holds(stmt, (key, child) => key === 'MergeStmt' && child?.returningClause !== undefined)
    ],
    [
      170000,
      'WHEN NOT MATCHED BY SOURCE',
      () =>
        holds(
          stmt,
          (key, child) =>
            key === 'MergeWhenClause' && child?.matchKind === 'MERGE_WHEN_NOT_MATCHED_BY_SOURCE'
        )
    ]
  ];
  for (const [minimumVersion, feature, used] of gates) {
    if (serverVersion < minimumVersion && used()) return { feature, minimumVersion };
  }
  return null;
}
