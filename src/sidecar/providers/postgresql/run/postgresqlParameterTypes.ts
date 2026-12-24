/**
 * The types PostgreSQL gives a draft's `$n` parameters, asked when the user focuses the strip.
 * - Nothing executes: each statement with a `$n` is prepared (extended protocol, one statement) and
 *   its types read from `pg_prepared_statements` on a metadata client in a READ ONLY transaction
 *   that ends in ROLLBACK, deallocating even after errors. It is not a sandbox: PREPARE holds the
 *   named relations' locks until the rollback, and literal conversions run input routines.
 * - One deadline, `DESCRIBE_DEADLINE_MS`, from the moment the client is in hand: the profile's
 *   connect timeout bounds the connect. Each PREPARE gets the time left as its statement limit
 *   and `DESCRIBE_LOCK_MS` as its lock limit, and a lock wait or timeout stops the describe; an
 *   abort soon after the deadline ends the client.
 * - No value is sent. Numbers outside $1 to $100 (`SQL_PARAMETERS_MAX`) skip PREPARE. The run's
 *   search path applies, pinned back to `pg_catalog, pg_temp` for the catalog read. An unpreparable
 *   statement gets no types, with the server's error as the reason.
 * - Unused numbers are declared `text` and used ones `unknown`, so a statement using only `$3`
 *   still prepares.
 * - Answers are cached five minutes by revision, database, schema and text hash, unless a lock or
 *   the deadline stopped them. A profile needing its password connects nothing.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  PG_ENUM_LABELS_MAX,
  quoteIdentifier
} from '@shared/providers/postgresql/postgresqlDescription';
import { SQL_PARAMETERS_MAX } from '@shared/providers/sql/sqlLimits';
import type { SqlParameterType, SqlParameterTypes } from '@shared/providers/sql/sqlParameterTypes';
import type pg from 'pg';
import { logger } from '../../../platform/logger';
import { PasswordRequiredError } from '../../profile/sessionPasswords';
import type { PostgresqlContexts, PostgresqlTarget } from '../client/postgresqlContexts';
import {
  PARAMETERS_ZERO_TEXT,
  parametersTooManyText,
  paramNumbersOf,
  takesParameters
} from '../contract/postgresqlRunPlan';
import { parsePostgresStatements } from '../statements/postgresqlParser';

/** The time of the whole describe: a lock wait does not hold the strip or a metadata client. */
export const DESCRIBE_DEADLINE_MS = 5000;
/** The lock wait of one PREPARE. */
export const DESCRIBE_LOCK_MS = 1000;
/** After the deadline, the time the catalog read and the cleanup may take before the abort. */
const DESCRIBE_GRACE_MS = 2000;
/** The most statements one describe prepares. */
export const DESCRIBE_STATEMENTS_MAX = 10;
const CACHE_ENTRIES = 200;
const CACHE_MS = 5 * 60_000;

/** The reason of the statements a stop left: a lock wait or the deadline. */
export const DESCRIBE_STOPPED_TEXT =
  'The server was not asked: an earlier statement waited for a lock or the time ran out.';

/** SQLSTATEs that stop the describe: a lock not granted, a statement cancelled by a limit. */
const STOP_CODES = new Set(['55P03', '57014']);

/** A statement the describe prepares: its text and the `$n` numbers it uses. */
export interface DescribedStatement {
  text: string;
  /** The numbers in 1 to `SQL_PARAMETERS_MAX`, in order. */
  numbers: number[];
  /** Why the statement is not prepared: a number outside 1 to `SQL_PARAMETERS_MAX`. */
  refusal?: string;
}

/**
 * The statements of `text` whose `$n` the server can type: a SELECT, INSERT, UPDATE, DELETE or
 * MERGE that uses one, at most `DESCRIBE_STATEMENTS_MAX`. EXPLAIN is left out, because PREPARE
 * does not take it. A statement with a number outside 1 to `SQL_PARAMETERS_MAX` comes with its
 * refusal and is never prepared. Null when the text does not parse.
 */
export async function statementsToDescribe(text: string): Promise<DescribedStatement[] | null> {
  const parsed = await parsePostgresStatements(text);
  if (!parsed.ok) return null;
  const statements: DescribedStatement[] = [];
  let prepared = 0;
  for (const statement of parsed.statements) {
    const used = paramNumbersOf(statement.stmt);
    if (used.size === 0 || statement.node === 'ExplainStmt') continue;
    if (!takesParameters(statement)) continue;
    const numbers = [...used]
      .filter((n) => n >= 1 && n <= SQL_PARAMETERS_MAX)
      .sort((a, b) => a - b);
    const highest = Math.max(...used);
    if (used.has(0) || highest > SQL_PARAMETERS_MAX) {
      const refusal = used.has(0) ? PARAMETERS_ZERO_TEXT : parametersTooManyText(highest);
      statements.push({ text: statement.text, numbers, refusal });
      continue;
    }
    statements.push({ text: statement.text, numbers });
    if (++prepared === DESCRIBE_STATEMENTS_MAX) break;
  }
  return statements;
}

/** The types of the prepared statements, `$n` by `$n`, each with its base type and enum labels. */
const TYPES_SQL = `
SELECT s.name, p.ord::int AS number,
       pg_catalog.format_type(t.oid, NULL) AS type,
       pg_catalog.format_type(b.oid, NULL) AS base,
       b.typcategory::text AS category,
       CASE WHEN b.typtype = 'e' THEN pg_catalog.array_to_json(ARRAY(
         SELECT e.enumlabel::text FROM pg_catalog.pg_enum e
          WHERE e.enumtypid = b.oid ORDER BY e.enumsortorder LIMIT ${PG_ENUM_LABELS_MAX + 1}
       ))::text END AS labels
  FROM pg_catalog.pg_prepared_statements s
 CROSS JOIN LATERAL pg_catalog.unnest(s.parameter_types::pg_catalog.oid[])
       WITH ORDINALITY AS p(oid, ord)
  JOIN pg_catalog.pg_type t ON t.oid = p.oid
  JOIN pg_catalog.pg_type b
    ON b.oid = CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END
 WHERE s.name = ANY($1::text[])`;

interface TypeRow {
  name: string;
  number: number;
  type: string;
  base: string;
  category: string;
  /** The labels as JSON text: a metadata client reads every column as text. */
  labels: string | null;
}

/**
 * The type list of a PREPARE: `unknown` for a number the statement uses, `text` for a gap. A
 * number outside 1 to `SQL_PARAMETERS_MAX` throws before any list is built.
 */
export function prepareTypes(numbers: readonly number[]): string {
  if (numbers.length === 0 || numbers.some((n) => !Number.isInteger(n) || n < 1)) {
    throw new RangeError('A PREPARE takes the numbers $1 and up.');
  }
  const highest = Math.max(...numbers);
  if (highest > SQL_PARAMETERS_MAX) throw new RangeError(parametersTooManyText(highest));
  const used = new Set(numbers);
  return Array.from({ length: highest }, (_, i) => (used.has(i + 1) ? 'unknown' : 'text')).join(
    ', '
  );
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The draft's search path for the PREPARE: its schema, else the role's default. */
async function setDraftPath(client: pg.Client, schema: string | null): Promise<void> {
  if (schema === null) await client.query('SET LOCAL search_path TO DEFAULT');
  else {
    await client.query("SELECT pg_catalog.set_config('search_path', $1, true)", [
      quoteIdentifier(schema)
    ]);
  }
}

/** The answer of one read, and whether a lock wait or the deadline stopped it. */
export interface ParameterTypesRead {
  answer: Extract<SqlParameterTypes, { state: 'described' }>;
  stopped: boolean;
}

/**
 * Prepares each statement and reads its parameter types, on `client` inside `readOnly`'s
 * transaction, until `deadlineAt`. A statement whose PREPARE fails rolls back to its savepoint, and
 * its numbers get the error as the reason; a lock wait or a time limit also stops the loop. A
 * number two statements use takes the first type the server told.
 */
export async function readParameterTypes(
  client: pg.Client,
  statements: readonly DescribedStatement[],
  schema: string | null,
  timing: { deadlineAt: number; now?: () => number; limitMs?: number }
): Promise<ParameterTypesRead> {
  const now = timing.now ?? Date.now;
  const types: Record<string, SqlParameterType> = {};
  const unknown: Record<string, string> = {};
  const prepared = new Map<string, DescribedStatement>();
  const prefix = `monghoul_describe_${randomUUID().replace(/-/g, '')}`;
  let stop: string | null = null;
  try {
    for (const [index, statement] of statements.entries()) {
      const reason = statement.refusal ?? stop;
      if (reason !== null) {
        for (const number of statement.numbers) unknown[String(number)] ??= reason;
        continue;
      }
      const left = Math.trunc(timing.deadlineAt - now());
      if (left <= 0) {
        stop = DESCRIBE_STOPPED_TEXT;
        for (const number of statement.numbers) unknown[String(number)] ??= stop;
        continue;
      }
      const name = `${prefix}_${index}`;
      await client.query('SAVEPOINT monghoul_describe');
      try {
        // The profile's query timeout still caps each PREPARE.
        await client.query(
          `SET LOCAL statement_timeout = ${Math.min(left, timing.limitMs ?? left)}`
        );
        await client.query(`SET LOCAL lock_timeout = ${Math.min(DESCRIBE_LOCK_MS, left)}`);
        await setDraftPath(client, schema);
        // The extended protocol takes one statement: a `;` in the text cannot run a second one.
        await client.query({
          text: `PREPARE ${name} (${prepareTypes(statement.numbers)}) AS ${statement.text}`,
          queryMode: 'extended'
        } as pg.QueryConfig);
        prepared.set(name, statement);
        await client.query('RELEASE SAVEPOINT monghoul_describe');
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT monghoul_describe');
        await client.query('RELEASE SAVEPOINT monghoul_describe');
        for (const number of statement.numbers) unknown[String(number)] ??= messageOf(error);
        if (STOP_CODES.has((error as { code?: unknown }).code as string)) {
          stop = DESCRIBE_STOPPED_TEXT;
        }
      }
    }
    const stopped = stop !== null;
    if (prepared.size === 0) return { answer: { state: 'described', types, unknown }, stopped };
    await client.query('SET LOCAL search_path = pg_catalog, pg_temp');
    await client.query(`SET LOCAL statement_timeout = ${DESCRIBE_GRACE_MS}`);
    await client.query('SAVEPOINT monghoul_describe_read');
    let rows: TypeRow[];
    try {
      rows = (await client.query<TypeRow>(TYPES_SQL, [[...prepared.keys()]])).rows;
    } catch (error) {
      // The deallocations below need a transaction that still takes statements.
      await client.query('ROLLBACK TO SAVEPOINT monghoul_describe_read');
      throw error;
    }
    // In statement order, so the first statement's type of a number wins.
    for (const [name, statement] of prepared) {
      for (const row of rows.filter((each) => each.name === name)) {
        const key = String(row.number);
        // A gap's `text` is no type the statement gave.
        if (types[key] || !statement.numbers.includes(Number(row.number))) continue;
        if (row.base === 'unknown') {
          unknown[key] ??= 'The server gives this parameter no type.';
          continue;
        }
        const labels = row.labels === null ? null : (JSON.parse(row.labels) as string[]);
        types[key] = {
          type: row.type,
          base: row.base,
          category: row.category,
          ...(labels && labels.length <= PG_ENUM_LABELS_MAX ? { labels } : {})
        };
        delete unknown[key];
      }
    }
    return { answer: { state: 'described', types, unknown }, stopped };
  } finally {
    for (const name of prepared.keys()) await client.query(`DEALLOCATE ${name}`);
  }
}

export interface PostgresqlParameterTypesDeps {
  contexts: Pick<PostgresqlContexts, 'withMetadataClient'>;
  /** The saved profile's target; throws `PasswordRequiredError` when it needs its password. */
  targetOf(connectionId: string): Promise<PostgresqlTarget>;
  /** The saved profile's revision, with no secret read. */
  revisionOf(connectionId: string): Promise<number>;
  now?: () => number;
}

export interface ParameterTypesInput {
  connectionId: string;
  database: string;
  schema: string | null;
  text: string;
}

/** An answer and the profile revision it holds for; null when no profile was read. */
export type DescribedTypes = SqlParameterTypes & { revision: number | null };

/** The describe with its answers kept. */
export class PostgresqlParameterTypes {
  readonly #deps: PostgresqlParameterTypesDeps;
  readonly #now: () => number;
  readonly #kept = new Map<string, { at: number; answer: DescribedTypes }>();

  constructor(deps: PostgresqlParameterTypesDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  async describe(input: ParameterTypesInput, signal?: AbortSignal): Promise<DescribedTypes> {
    const statements = await statementsToDescribe(input.text);
    if (statements === null) return { state: 'none', reason: 'unparsed', revision: null };
    const revision = await this.#deps.revisionOf(input.connectionId);
    // No statement to prepare (none, or each refused): the answer needs no client.
    if (statements.every((statement) => statement.refusal !== undefined)) {
      const unknown: Record<string, string> = {};
      for (const statement of statements) {
        for (const number of statement.numbers) unknown[String(number)] ??= statement.refusal ?? '';
      }
      return { state: 'described', types: {}, unknown, revision };
    }
    const key = [
      input.connectionId,
      revision,
      input.database,
      input.schema ?? '',
      createHash('sha256').update(input.text).digest('hex')
    ].join('\u0000');
    const kept = this.#kept.get(key);
    if (kept && this.#now() - kept.at < CACHE_MS) return kept.answer;
    let target: PostgresqlTarget;
    try {
      target = await this.#deps.targetOf(input.connectionId);
    } catch (error) {
      // A profile that needs its password: no prompt, and no connection.
      if (error instanceof PasswordRequiredError) {
        return { state: 'none', reason: 'locked', revision };
      }
      throw error;
    }
    // The deadline starts with the client in hand. The profile's connect timeout bounds the
    // connect, so a slow network does not spend the deadline before the first PREPARE.
    const deadline = new AbortController();
    let deadlineAt: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = (): number => {
      if (deadlineAt === undefined) {
        deadlineAt = this.#now() + DESCRIBE_DEADLINE_MS;
        // The whole describe ends a little after its deadline: the abort ends the client.
        timer = setTimeout(
          () => deadline.abort(new DOMException('The describe ran out of time.', 'TimeoutError')),
          DESCRIBE_DEADLINE_MS + DESCRIBE_GRACE_MS
        );
      }
      return deadlineAt;
    };
    let read: ParameterTypesRead;
    try {
      read = await this.#deps.contexts.withMetadataClient(
        target,
        input.database,
        signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal,
        (client) =>
          readParameterTypes(client, statements, input.schema, {
            deadlineAt: start(),
            now: this.#now,
            // A target the tests make may carry no configuration: then no cap but the deadline.
            ...(target.config?.queryTimeoutMs ? { limitMs: target.config.queryTimeoutMs } : {})
          }),
        { limitMs: DESCRIBE_DEADLINE_MS, rollback: true, onClient: start }
      );
    } catch (error) {
      logger.debug({ err: messageOf(error) }, 'The parameter describe failed');
      return { state: 'none', reason: 'failed', revision: target.revision };
    } finally {
      clearTimeout(timer);
    }
    const answer: DescribedTypes = { ...read.answer, revision: target.revision };
    // A lock wait or the deadline is of this moment: the next focus asks again.
    if (read.stopped) return answer;
    this.#kept.delete(key);
    this.#kept.set(key, { at: this.#now(), answer });
    // The oldest entry goes first: a Map keeps the order of insertion.
    if (this.#kept.size > CACHE_ENTRIES) {
      const oldest = this.#kept.keys().next().value;
      if (oldest !== undefined) this.#kept.delete(oldest);
    }
    return answer;
  }
}
