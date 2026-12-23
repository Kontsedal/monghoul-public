import type { PostgresqlDestructiveReason } from '@shared/providers/postgresql/postgresqlAnalysis';
import {
  MAINTENANCE_LIGHT_TEXT,
  MAINTENANCE_NOT_HERE_TEXT,
  maintenanceInTransactionText,
  OPAQUE_CODE_NOT_HERE_TEXT,
  RESET_ALL_IN_TRANSACTION_TEXT,
  ROUTINE_NOT_HERE_TEXT,
  SET_LOCAL_IN_SCRIPT_TEXT,
  SETTING_ONLY_IN_SCRIPT_TEXT,
  searchPathOnSchemaText
} from '@shared/providers/postgresql/postgresqlAnalysis';
import { postgresqlExplainRequestFor } from '@shared/providers/postgresql/postgresqlExplainOptions';
import { postgresqlExplainPrefix } from '@shared/providers/postgresql/postgresqlPlan';
import { WRITE_NOT_AVAILABLE_TEXT } from '@shared/providers/sql/sqlAnalysis';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import { SQL_PARAMETERS_MAX } from '@shared/providers/sql/sqlLimits';
import { parametersMissingText } from '@shared/providers/sql/sqlParameterTexts';
import type { SqlParameter, SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { SqlSelectionError, StatementNotSupportedError } from '../../providerUnavailable';
import type { CoordinatedOutcome } from '../../run/queryRunCoordinator';
import type {
  SqlPlanFacts,
  SqlRunPlan,
  SqlRunSession,
  SqlScriptInput
} from '../../sql/run/sqlProviders';
import type { PostgresqlRunInput, PostgresqlRunProfile } from '../run/postgresqlExecutor';
import type {
  PostgresqlSelected,
  PostgresqlSourceOffsets,
  selectPostgresqlScript
} from '../statements/postgresqlAnalysis';
import type { PostgresStatement } from '../statements/postgresqlParser';

/**
 * The statement a PostgreSQL run sends and its policy, one validator for the draft route and MCP.
 * Explain parses its prefixed text again, so class and version gate are the executed text's; a data
 * change gets no ANALYZE, which would run the write. `$n` bind the draft's values in order. A
 * destructive write needs the user's review.
 */

/** The Explain request for the window's `wanted`; a refused option throws `explain-option`. */
function postgresqlExplainRequestOf(
  statementClass: 'read' | 'dml',
  wanted: SqlExplainRequest | undefined
): SqlExplainRequest {
  const outcome = postgresqlExplainRequestFor(wanted, statementClass);
  if ('refused' in outcome) refused('explain-option', outcome.refused);
  return outcome.request;
}

/** The `$n` a statement may use: PostgreSQL's own limit is far higher. */
const MAX_PARAMETER = SQL_PARAMETERS_MAX;

/** Why a statement's parameters do not run. */
export { parametersMissingText };
export const parametersGapText = (missing: number, highest: number) =>
  `The statement uses $${highest} but not $${missing}. PostgreSQL needs every number from $1 up to the highest.`;
export const PARAMETERS_ZERO_TEXT = 'PostgreSQL numbers parameters from $1: $0 is none.';
export const PARAMETERS_NOT_HERE_TEXT =
  'PostgreSQL takes parameters only in SELECT, INSERT, UPDATE, DELETE, MERGE and EXPLAIN. Write the value in the text.';

/**
 * Statements whose parse takes parameters; elsewhere `$n` is in a part the server does not analyze.
 */
const PARAMETER_STATEMENTS = new Set([
  'SelectStmt',
  'InsertStmt',
  'UpdateStmt',
  'DeleteStmt',
  'MergeStmt'
]);

/** Whether `statement` takes parameters: one of those, or an EXPLAIN of one. */
export function takesParameters(statement: PostgresStatement): boolean {
  if (PARAMETER_STATEMENTS.has(statement.node)) return true;
  if (statement.node !== 'ExplainStmt') return false;
  const query = (statement.stmt as { ExplainStmt?: { query?: object } }).ExplainStmt?.query;
  const inner = query ? Object.keys(query)[0] : undefined;
  return inner !== undefined && PARAMETER_STATEMENTS.has(inner);
}

export const parametersTooManyText = (highest: number) =>
  `The statement uses $${highest}. A statement takes at most ${MAX_PARAMETER} parameters.`;

/** The `$n` numbers of a parsed statement: every `ParamRef` in its tree. */
export function paramNumbersOf(node: unknown): Set<number> {
  const numbers = new Set<number>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key === 'ParamRef' && child !== null && typeof child === 'object') {
        // The parser leaves `number` out for `$0`.
        const number = (child as { number?: unknown }).number ?? 0;
        if (typeof number === 'number') numbers.add(number);
      }
      walk(child);
    }
  };
  walk(node);
  return numbers;
}

/**
 * Values for `$1` to the highest, by name or place; gaps, missing or extra values are refused
 * early.
 */
function postgresqlBindOf(
  numbers: ReadonlySet<number>,
  parameters: SqlRequest['parameters']
): SqlParameter[] {
  if (numbers.size === 0) return [];
  if (numbers.has(0)) refused('parameters-zero', PARAMETERS_ZERO_TEXT);
  const highest = Math.max(...numbers);
  if (highest > MAX_PARAMETER) refused('parameters-too-many', parametersTooManyText(highest));
  for (let n = 1; n < highest; n++) {
    if (!numbers.has(n)) refused('parameters-gap', parametersGapText(n, highest));
  }
  const named = parameters.some((parameter) => parameter.name != null);
  const bind: SqlParameter[] = [];
  const missing: string[] = [];
  for (let n = 1; n <= highest; n++) {
    const entry = named
      ? parameters.find((parameter) => parameter.name === String(n))
      : parameters[n - 1];
    if (entry === undefined) missing.push(`$${n}`);
    else bind.push({ name: String(n), typeOid: null, text: entry.text });
  }
  if (missing.length > 0) refused('parameters-missing', parametersMissingText(missing));
  return bind;
}

/** Why Explain does not run for a statement. */
const EXPLAIN_NOT_AVAILABLE_TEXT =
  'Explain runs for a read or a data change statement that is not an EXPLAIN.';

type Selected = Extract<PostgresqlSelected, { state: 'statement' }>;

/** Shared by the draft route and MCP's `query_execute`. */
export interface PostgresqlRunDeps {
  select(text: string, offsets: PostgresqlSourceOffsets): Promise<PostgresqlSelected>;
  profile(connectionId: string): Promise<PostgresqlRunProfile>;
  run(input: PostgresqlRunInput): Promise<CoordinatedOutcome<SqlResult>>;
  /** The parser's selection of a script; absent: no script runs. */
  selectScript?: typeof selectPostgresqlScript;
  runScript?(input: SqlScriptInput): Promise<CoordinatedOutcome<SqlResult>>;
  /** Why a statement needs the user's review; the draft route reads it. */
  reasons?(statement: PostgresStatement): PostgresqlDestructiveReason[];
  /** The schemas a write targets, for the review's confirm (`postgresqlWriteTargets`). */
  targets?(statement: PostgresStatement): Array<string | null> | undefined;
  /** A write's receipt, so a retry the registry forgot answers without a second review. */
  receiptOf?(operationId: string): { submittedDigest: string; requesterId?: string } | null;
  /** A tab's open transaction. */
  session?: SqlRunSession;
}

/** PostgreSQL's plan: the shared plan with the parser's selection (`picked`). */
export interface PostgresqlRunPlan extends SqlRunPlan {
  picked: Selected;
}

/** The shared facts of an allowed statement. */
function factsOf(picked: Selected): SqlPlanFacts {
  const { classification } = picked;
  return {
    statementClass:
      classification.statementClass === 'ddl'
        ? 'ddl'
        : classification.statementClass === 'dml'
          ? 'dml'
          : 'read',
    command: classification.command,
    destructive: classification.requiresDestructiveReview,
    // It runs outside a transaction block: the maintenance runner's.
    ...(classification.noTransaction ? { noTransaction: true as const } : {})
  };
}

/** The parser's selection of a statement in a text, from the provider's analysis. */
export type SelectStatement = (
  text: string,
  offsets: PostgresqlSourceOffsets
) => Promise<PostgresqlSelected>;

function refused(reason: string, message: string): never {
  throw new StatementNotSupportedError(reason, message);
}

/** Where a statement runs, for the statements that only some places allow. */
export interface PostgresqlPlanContext {
  /** DO and CALL run: the user's own draft, with the review they always ask. */
  opaqueCode?: boolean;
  /**
   * Part of a script, which keeps a SET to its end; `alone` does not open a pending Manual-commit
   * transaction.
   */
  script?: { transaction: boolean; schema: string | null; alone?: boolean };
  /**
   * No-transaction commands: `all` for the user's draft, `light` (plain VACUUM) for an assistant.
   */
  maintenance?: 'all' | 'light';
}

/** Throws `SqlSelectionError`, `StatementNotSupportedError` or the parser's unavailable error. */
export async function planPostgresqlRun(
  select: SelectStatement,
  source: string,
  offsets: PostgresqlSourceOffsets,
  options: {
    explain: boolean;
    /** The Explain request the window wants; absent: the default of the class. */
    request?: SqlExplainRequest;
    parameters: SqlRequest['parameters'];
    writes: boolean;
  } & PostgresqlPlanContext
): Promise<PostgresqlRunPlan> {
  const picked = await select(source, offsets);
  if (picked.state === 'refused') {
    const message = picked.diagnostic?.message ?? `No statement runs: ${picked.reasonCode}`;
    throw new SqlSelectionError(picked.reasonCode, message);
  }
  const { startUtf16, endUtf16 } = picked.statement;
  const statementText = source.slice(startUtf16, endUtf16);
  const place = { sourceStartUtf16: startUtf16, sourceEndUtf16: endUtf16 };
  let plan: PostgresqlRunPlan = {
    text: statementText,
    picked,
    ...place,
    prefixUtf16: 0,
    facts: factsOf(picked)
  };
  if (options.explain) {
    const { command, statementClass } = picked.classification;
    if (command === 'EXPLAIN' || (statementClass !== 'read' && statementClass !== 'dml')) {
      refused('explain-not-available', EXPLAIN_NOT_AVAILABLE_TEXT);
    }
    const explain = postgresqlExplainRequestOf(statementClass, options.request);
    const prefix = postgresqlExplainPrefix(explain);
    const text = `${prefix}${statementText}`;
    const again = await select(text, {
      selectionStart: 0,
      selectionEnd: text.length,
      cursorOffset: 0
    });
    if (again.state !== 'statement') refused('explain-not-available', EXPLAIN_NOT_AVAILABLE_TEXT);
    plan = {
      text,
      picked: again,
      ...place,
      prefixUtf16: prefix.length,
      explain,
      facts: factsOf(again)
    };
  }
  const { classification, statement } = plan.picked;
  if (!classification.allowed) {
    refused(
      classification.reasonCode ?? 'unlisted-statement',
      classification.reasonText ?? `${classification.command} does not run in Monghoul.`
    );
  }
  contextRefusal(plan.picked, options);
  if (classification.statementClass !== 'read') {
    if (!options.writes) refused('write-not-available', WRITE_NOT_AVAILABLE_TEXT);
  }
  // After the class, so a refused statement never asks for a value.
  const numbers = paramNumbersOf(statement.stmt);
  if (numbers.size > 0 && !takesParameters(statement)) {
    refused('parameters-not-here', PARAMETERS_NOT_HERE_TEXT);
  }
  const bind = postgresqlBindOf(numbers, options.parameters);
  return { ...plan, bind };
}

/** Refuses a statement its place does not allow: SET outside a script, DO and CALL, a routine. */
function contextRefusal(picked: PostgresqlSelected, context: PostgresqlPlanContext): void {
  if (picked.state !== 'statement') return;
  const { classification, statement } = picked;
  const session = classification.session;
  if (session) {
    if (!context.script) refused('session-setting', SETTING_ONLY_IN_SCRIPT_TEXT);
    if (session.local && !context.script.transaction) {
      refused('session-setting', SET_LOCAL_IN_SCRIPT_TEXT);
    }
    // A RESET of search_path would drop the tab's schema too.
    if (session.name === 'search_path' && context.script.schema !== null) {
      refused('session-setting', searchPathOnSchemaText(context.script.schema));
    }
    // In one transaction the settings are set once, so RESET ALL would clear them.
    if (session.name === null && context.script.transaction) {
      refused('session-setting', RESET_ALL_IN_TRANSACTION_TEXT);
    }
  }
  if ((statement.node === 'DoStmt' || statement.node === 'CallStmt') && !context.opaqueCode) {
    refused(statement.node === 'DoStmt' ? 'do' : 'call', OPAQUE_CODE_NOT_HERE_TEXT);
  }
  // A routine, a trigger or a rule holds code that runs later: the user's own draft only.
  if (ROUTINE_NODES.has(statement.node) && !context.opaqueCode) {
    refused('routine', ROUTINE_NOT_HERE_TEXT);
  }
  if (classification.noTransaction) maintenanceRefusal(classification, statement, context);
}

/** Where a command that runs outside a transaction may not run. */
function maintenanceRefusal(
  classification: Selected['classification'],
  statement: PostgresStatement,
  context: PostgresqlPlanContext
): void {
  if (context.maintenance === undefined) refused('maintenance', MAINTENANCE_NOT_HERE_TEXT);
  if (context.maintenance === 'light' && !plainVacuum(statement, classification)) {
    refused('maintenance', MAINTENANCE_LIGHT_TEXT);
  }
  if (context.script?.transaction && !context.script.alone) {
    refused('maintenance', maintenanceInTransactionText(classification.command));
  }
}

/** VACUUM with at most ANALYZE; FULL, FREEZE and the rest are the user's. */
function plainVacuum(
  statement: PostgresStatement,
  classification: { command: string; requiresDestructiveReview: boolean }
): boolean {
  if (statement.node !== 'VacuumStmt' || classification.requiresDestructiveReview) return false;
  const body = (statement.stmt as { VacuumStmt?: { is_vacuumcmd?: boolean; options?: unknown[] } })
    .VacuumStmt;
  if (body?.is_vacuumcmd !== true) return false;
  return (body.options ?? []).every(
    (option) => (option as { DefElem?: { defname?: string } }).DefElem?.defname === 'analyze'
  );
}

/** The statements that make code which runs later. */
const ROUTINE_NODES = new Set(['CreateFunctionStmt', 'CreateTrigStmt', 'RuleStmt']);

/** The run policy of a planned statement, for the executor. */
export function runPolicyOf(
  plan: PostgresqlRunPlan,
  logOrigin: 'user' | 'mcp',
  requestRevision?: number,
  /** The route consumed the user's review token for this Run. */
  reviewed = false
): PostgresqlRunInput['policy'] {
  const { classification, statement } = plan.picked;
  return {
    statementClass: classification.statementClass,
    // A SET or RESET runs on the script's session, outside a transaction.
    ...(classification.session ? { setting: classification.session } : {}),
    mode: classification.session
      ? 'session'
      : classification.command === 'SHOW'
        ? 'show'
        : 'cursor',
    command: classification.command,
    statement,
    logOrigin,
    destructive: classification.requiresDestructiveReview,
    // The maintenance runner's, with no transaction.
    ...(classification.noTransaction ? { noTransaction: true as const } : {}),
    reviewed,
    ...(requestRevision === undefined ? {} : { requestRevision }),
    ...(plan.explain ? { explain: plan.explain } : {}),
    // A tab's read names its place for its result; an Explain's text is not the tab's.
    ...(requestRevision !== undefined && plan.prefixUtf16 === 0
      ? {
          place: { sourceStartUtf16: plan.sourceStartUtf16, sourceEndUtf16: plan.sourceEndUtf16 }
        }
      : {})
  };
}
