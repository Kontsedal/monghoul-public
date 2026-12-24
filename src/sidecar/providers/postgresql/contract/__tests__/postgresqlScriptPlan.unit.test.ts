import { describe, expect, it } from 'bun:test';
import {
  MAINTENANCE_LIGHT_TEXT,
  MAINTENANCE_NOT_HERE_TEXT,
  maintenanceInTransactionText,
  OPAQUE_CODE_NOT_HERE_TEXT,
  ROUTINE_NOT_HERE_TEXT,
  SET_LOCAL_IN_SCRIPT_TEXT,
  SETTING_ONLY_IN_SCRIPT_TEXT
} from '@shared/providers/postgresql/postgresqlAnalysis';
import { EMPTY_SCRIPT_TEXT, SQL_SCRIPT_MAX_STATEMENTS } from '@shared/providers/sql/sqlScript';
import { planPostgresqlRun } from '@sidecar/providers/postgresql/contract/postgresqlRunPlan';
import { planPostgresqlScript } from '@sidecar/providers/postgresql/contract/postgresqlScriptPlan';
import {
  selectPostgresqlScript,
  selectPostgresqlStatement
} from '@sidecar/providers/postgresql/statements/postgresqlAnalysis';
import {
  SqlSelectionError,
  StatementNotSupportedError
} from '@sidecar/providers/providerUnavailable';

/** The plan of a PostgreSQL script: every statement, planned before any runs. */

const whole = (text: string) => ({
  selectionStart: 0,
  selectionEnd: 0,
  cursorOffset: text.length
});

const plan = (
  text: string,
  options: {
    writes?: boolean;
    parameters?: { typeOid: null; text: string }[];
    transaction?: boolean;
    schema?: string | null;
    opaqueCode?: boolean;
    maintenance?: 'all' | 'light';
  } = {},
  offsets = whole(text)
) =>
  planPostgresqlScript(selectPostgresqlScript, text, offsets, {
    parameters: options.parameters ?? [],
    writes: options.writes ?? true,
    ...(options.transaction === undefined ? {} : { transaction: options.transaction }),
    ...(options.schema === undefined ? {} : { schema: options.schema }),
    ...(options.opaqueCode === undefined ? {} : { opaqueCode: options.opaqueCode }),
    ...(options.maintenance === undefined ? {} : { maintenance: options.maintenance })
  });

const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as Error & { reason?: string; code?: string };
  }
  throw new Error('no refusal');
};

describe('planPostgresqlScript', () => {
  it('plans every statement of the whole text in order, with their places and classes', async () => {
    const text = 'VACUUM t;\nSELECT 1;\n\nUPDATE t SET v = 1 WHERE id = 2';
    // VACUUM is refused, so this script starts at the SELECT.
    const from = text.indexOf('SELECT');
    const planned = await plan(text.slice(from));
    expect(planned.steps.map((step) => [step.text, step.facts.statementClass])).toEqual([
      ['SELECT 1', 'read'],
      ['UPDATE t SET v = 1 WHERE id = 2', 'dml']
    ]);
    expect(planned.sourceStartUtf16).toBe(0);
  });

  it('takes the selection only, in the whole text offsets', async () => {
    const text = 'SELECT 1;\nSELECT 2;\nSELECT 3;';
    const start = text.indexOf('SELECT 2');
    const planned = await plan(
      text,
      {},
      {
        selectionStart: start,
        selectionEnd: text.length,
        cursorOffset: start
      }
    );
    expect(planned.steps.map((step) => step.text)).toEqual(['SELECT 2', 'SELECT 3']);
    expect(planned.steps[0]?.sourceStartUtf16).toBe(start);
    expect(text.slice(planned.sourceStartUtf16, planned.sourceEndUtf16)).toBe(
      'SELECT 2;\nSELECT 3'
    );
  });

  it('a refused statement refuses the whole script and names its number', async () => {
    const error = await refusal(plan('SELECT 1;\nVACUUM t;\nSELECT 2;'));
    expect(error).toBeInstanceOf(StatementNotSupportedError);
    expect(error.message).toMatch(/^Statement 2 of the script: /);
    const write = await refusal(plan('SELECT 1;\nDELETE FROM t;', { writes: false }));
    expect(write.message).toMatch(/^Statement 2 of the script: /);
  });

  it('binds each statement its own $n from the one list of values', async () => {
    const planned = await plan('SELECT $1;\nSELECT $2, $1;', {
      parameters: [
        { typeOid: null, text: 'a' },
        { typeOid: null, text: 'b' }
      ]
    });
    expect(planned.steps.map((step) => step.bind?.map((p) => p.text))).toEqual([['a'], ['a', 'b']]);
    const missing = await refusal(plan('SELECT 1;\nSELECT $1;'));
    expect(missing.message).toMatch(/^Statement 2 of the script: /);
  });

  it('refuses a parse error, no statement, and more statements than a script runs', async () => {
    expect(await refusal(plan('SELECT 1;\nSELEC 2;'))).toBeInstanceOf(SqlSelectionError);
    const empty = await refusal(plan('  -- nothing\n'));
    expect(empty).toBeInstanceOf(SqlSelectionError);
    expect(empty.message).toBe(EMPTY_SCRIPT_TEXT);
    const long = await refusal(plan('SELECT 1;\n'.repeat(SQL_SCRIPT_MAX_STATEMENTS + 1)));
    expect(long.reason).toBe('script-too-long');
  });
});

describe('the statements only some places run', () => {
  const single = (text: string, opaqueCode?: boolean) =>
    planPostgresqlRun(selectPostgresqlStatement, text, whole(text), {
      explain: false,
      parameters: [],
      writes: true,
      ...(opaqueCode === undefined ? {} : { opaqueCode })
    });

  it('a script keeps a SET of the safe list, as a read with its session mode', async () => {
    const planned = await plan('SET work_mem = 1024;\nSELECT 1;\nRESET ALL;');
    expect(planned.steps.map((step) => [step.facts.command, step.facts.statementClass])).toEqual([
      ['SET', 'read'],
      ['SELECT', 'read'],
      ['RESET', 'read']
    ]);
  });

  it('a single Run refuses SET and RESET: each Run has its own session', async () => {
    for (const text of ['SET work_mem = 1024', 'RESET ALL']) {
      const error = await refusal(single(text, true));
      expect(error).toMatchObject({
        reason: 'session-setting',
        message: SETTING_ONLY_IN_SCRIPT_TEXT
      });
    }
  });

  it('SET LOCAL runs only in one transaction', async () => {
    const error = await refusal(plan("SELECT 1;\nSET LOCAL work_mem = '64MB';"));
    expect(error.message).toBe(`Statement 2 of the script: ${SET_LOCAL_IN_SCRIPT_TEXT}`);
    const planned = await plan("SET LOCAL work_mem = '64MB';\nSELECT 1;", { transaction: true });
    expect(planned.steps).toHaveLength(2);
  });

  it('neither SET nor RESET of search_path runs on a tab that selects a schema', async () => {
    for (const text of ['SET search_path = a;', 'RESET search_path;']) {
      const error = await refusal(plan(text, { schema: 'sales' }));
      expect(error.message).toMatch(
        /^Statement 1 of the script: This tab selects the schema sales/
      );
    }
    expect((await plan('SET search_path = a;', { schema: null })).steps).toHaveLength(1);
  });

  it('RESET ALL does not run in one transaction, which sets its own settings once', async () => {
    const error = await refusal(plan('RESET ALL;', { transaction: true }));
    expect(error.message).toMatch(/^Statement 1 of the script: RESET ALL also clears/);
    expect((await plan('RESET ALL;')).steps).toHaveLength(1);
  });

  it('a SET of a setting a run owns names it', async () => {
    const error = await refusal(plan('SET statement_timeout = 0;'));
    expect(error.message).toBe(
      'Statement 1 of the script: SET statement_timeout does not run in Monghoul: a script may change the planner and memory settings and search_path only.'
    );
  });

  it('DO and CALL run only where the caller allows them, as writes that always ask', async () => {
    for (const text of ['DO $$ BEGIN END $$', 'CALL p()']) {
      const error = await refusal(single(text));
      expect(error.message).toBe(OPAQUE_CODE_NOT_HERE_TEXT);
      const planned = await single(text, true);
      expect(planned.facts).toMatchObject({ statementClass: 'dml', destructive: true });
    }
    const error = await refusal(plan('SELECT 1;\nCALL p();'));
    expect(error.message).toBe(`Statement 2 of the script: ${OPAQUE_CODE_NOT_HERE_TEXT}`);
    expect((await plan('SELECT 1;\nCALL p();', { opaqueCode: true })).steps).toHaveLength(2);
  });

  it('a routine, a trigger and a rule run only where DO runs, as DDL', async () => {
    for (const text of [
      "CREATE FUNCTION f() RETURNS int LANGUAGE sql AS 'SELECT 1'",
      'CREATE TRIGGER tr AFTER INSERT ON t FOR EACH ROW EXECUTE FUNCTION f()',
      'CREATE RULE r AS ON INSERT TO t DO INSTEAD NOTHING'
    ]) {
      const error = await refusal(single(text));
      expect(error.message).toBe(ROUTINE_NOT_HERE_TEXT);
      expect((await single(text, true)).facts.statementClass).toBe('ddl');
    }
    // The other commands run anywhere a write runs.
    expect((await single('CREATE SEQUENCE q')).facts.statementClass).toBe('ddl');
  });
});

describe('where a command outside a transaction plans', () => {
  const one = (
    text: string,
    context: {
      maintenance?: 'all' | 'light';
      script?: { transaction: boolean; schema: string | null; alone?: boolean };
    } = {}
  ) =>
    planPostgresqlRun(selectPostgresqlStatement, text, whole(text), {
      explain: false,
      parameters: [],
      writes: true,
      ...context
    });

  it('runs where the caller allows it, with its fact; nowhere else', async () => {
    expect((await refusal(one('VACUUM t'))).message).toBe(MAINTENANCE_NOT_HERE_TEXT);
    const planned = await one('VACUUM t', { maintenance: 'all' });
    expect(planned.facts).toMatchObject({ statementClass: 'ddl', noTransaction: true });
    expect(
      (await one('CREATE INDEX CONCURRENTLY i ON t (c)', { maintenance: 'all' })).facts
    ).toMatchObject({ noTransaction: true });
  });

  it('an AI assistant runs a plain VACUUM or VACUUM ANALYZE only', async () => {
    for (const text of ['VACUUM t', 'VACUUM ANALYZE t', 'VACUUM (ANALYZE) t', 'VACUUM']) {
      expect({
        text,
        noTransaction: (await one(text, { maintenance: 'light' })).facts.noTransaction
      }).toEqual({
        text,
        noTransaction: true
      });
    }
    for (const text of [
      'VACUUM FULL t',
      'VACUUM FREEZE t',
      'VACUUM (FREEZE) t',
      'VACUUM (DISABLE_PAGE_SKIPPING true) t',
      'VACUUM (INDEX_CLEANUP off) t',
      'VACUUM (VERBOSE) t',
      'VACUUM (ANALYZE, FREEZE) t',
      'CREATE INDEX CONCURRENTLY i ON t (c)',
      'REINDEX TABLE CONCURRENTLY t'
    ]) {
      expect((await refusal(one(text, { maintenance: 'light' }))).message).toBe(
        MAINTENANCE_LIGHT_TEXT
      );
    }
  });

  it('a transaction refuses it; Manual commit with none open runs it alone', async () => {
    const inTransaction = { transaction: true, schema: null };
    expect(
      (await refusal(one('VACUUM t', { maintenance: 'all', script: inTransaction }))).message
    ).toBe(maintenanceInTransactionText('VACUUM'));
    const alone = { ...inTransaction, alone: true };
    expect((await one('VACUUM t', { maintenance: 'all', script: alone })).facts.noTransaction).toBe(
      true
    );
  });

  it('a script that commits each statement runs it; one in one transaction refuses it', async () => {
    expect((await plan('VACUUM t;\nSELECT 1;', { maintenance: 'all' })).steps).toHaveLength(2);
    const error = await refusal(plan('VACUUM t;', { maintenance: 'all', transaction: true }));
    expect(error.message).toBe(
      `Statement 1 of the script: ${maintenanceInTransactionText('VACUUM')}`
    );
  });
});
