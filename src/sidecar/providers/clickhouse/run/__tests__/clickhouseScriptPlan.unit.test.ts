import { describe, expect, it } from 'bun:test';
import { EMPTY_SCRIPT_TEXT, SQL_SCRIPT_MAX_STATEMENTS } from '@shared/providers/sql/sqlScript';
import { planClickhouseScript } from '@sidecar/providers/clickhouse/run/clickhouseScriptPlan';
import {
  SqlSelectionError,
  StatementNotSupportedError
} from '@sidecar/providers/providerUnavailable';

/**
 * The plan of a ClickHouse script: every statement of the selection, else of the whole text, with
 * the checks of a single Run; a refusal names its statement, and nothing runs.
 */

const caret = (at: number) => ({ selectionStart: at, selectionEnd: at, cursorOffset: at });
const options = { parameters: [], writes: true };

function refusal(text: string, offsets = caret(0), writes = true): Error {
  try {
    planClickhouseScript(text, offsets, { parameters: [], writes });
  } catch (error) {
    return error as Error;
  }
  throw new Error('the plan did not refuse');
}

describe('planClickhouseScript', () => {
  it('plans every statement of the whole text with no selection, each with its place and class', () => {
    const text = 'SELECT 1;\nINSERT INTO t VALUES (1);\nSELECT 2';
    const plan = planClickhouseScript(text, caret(3), options);
    expect(plan.steps.map((step) => [step.text, step.facts.statementClass])).toEqual([
      ['SELECT 1', 'read'],
      ['INSERT INTO t VALUES (1)', 'dml'],
      ['SELECT 2', 'read']
    ]);
    expect(plan.sourceStartUtf16).toBe(0);
    expect(plan.sourceEndUtf16).toBe(text.length);
    expect(text.slice(plan.steps[1]!.sourceStartUtf16, plan.steps[1]!.sourceEndUtf16)).toBe(
      'INSERT INTO t VALUES (1)'
    );
  });

  it('plans the statements of a selection only', () => {
    const text = 'SELECT 1;\nSELECT 2;\nSELECT 3';
    const start = text.indexOf('SELECT 2');
    const plan = planClickhouseScript(
      text,
      { selectionStart: start, selectionEnd: text.length, cursorOffset: text.length },
      options
    );
    expect(plan.steps.map((step) => step.text)).toEqual(['SELECT 2', 'SELECT 3']);
    expect(plan.sourceStartUtf16).toBe(start);
  });

  it('a refused statement refuses the script and names it; writes off refuses a write', () => {
    const refused = refusal('SELECT 1;\nSYSTEM SHUTDOWN');
    expect(refused).toBeInstanceOf(StatementNotSupportedError);
    expect(refused.message).toMatch(/^Statement 2 of the script: /);
    const write = refusal('SELECT 1;\nINSERT INTO t VALUES (1)', caret(0), false);
    expect(write.message).toMatch(/^Statement 2 of the script: /);
  });

  it('no statement, an unclosed string and too many statements refuse', () => {
    expect(refusal('  -- nothing\n')).toBeInstanceOf(SqlSelectionError);
    expect(refusal('  -- nothing\n').message).toBe(EMPTY_SCRIPT_TEXT);
    expect(refusal("SELECT 'open")).toBeInstanceOf(SqlSelectionError);
    const many = Array.from({ length: SQL_SCRIPT_MAX_STATEMENTS + 1 }, () => 'SELECT 1').join(';');
    expect(refusal(many).message).toMatch(/at most 200 statements/);
  });
});
