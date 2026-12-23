import { describe, expect, it } from 'bun:test';
import { failedFiles, summaryOf } from '../failedTests';

/** A `bun test` run as Windows prints it: two files fail, one passes, one prints log lines. */
const RUN = [
  'bun test v1.5.0 (9749a871a)',
  '',
  'tests\\integration\\providers\\previewFeature.test.ts:',
  "267 |       tabId: 'tab-s1'",
  'error: expect(received).toBe(expected)',
  '(fail) preview and generated features > a generated write answers success [332.34ms]',
  '',
  'tests\\integration\\query\\scriptWorkerParity.test.ts:',
  'Redis reply server: no rule for ["FLUSHALL"]',
  '',
  'tests\\integration\\providers\\postgresql\\postgresqlMap.test.ts:',
  '(fail) the lookups of a SQL result > pg15: each result column names its node [5110.59ms]',
  '(fail) the lookups of a SQL result > pg18: a table read two times [5.2s]',
  '(fail) a case with no time',
  '',
  ' 3906 pass',
  ' 19 fail',
  'Ran 3925 tests across 270 files. [1043.00s]'
].join('\r\n');

describe('failedFiles', () => {
  it('groups each failed test under the file printed above it', () => {
    expect(failedFiles(RUN)).toEqual([
      {
        file: 'tests/integration/providers/previewFeature.test.ts',
        tests: ['preview and generated features > a generated write answers success']
      },
      {
        file: 'tests/integration/providers/postgresql/postgresqlMap.test.ts',
        tests: [
          'the lookups of a SQL result > pg15: each result column names its node',
          'the lookups of a SQL result > pg18: a table read two times',
          'a case with no time'
        ]
      }
    ]);
  });

  it('answers nothing for a run with no failure', () => {
    expect(failedFiles('tests/unit/a.test.ts:\n(pass) a [1ms]\n 1 pass\n 0 fail')).toEqual([]);
  });

  it('keeps a failure printed before any file line', () => {
    expect(failedFiles('(fail) a lone case [2ms]')).toEqual([
      { file: '(no file named)', tests: ['a lone case'] }
    ]);
  });

  it('does not take a source line that ends with a colon for a file', () => {
    expect(failedFiles('  if (x) {:\nsrc/sidecar/a.ts:\n(fail) b')).toEqual([
      { file: '(no file named)', tests: ['b'] }
    ]);
  });
});

describe('summaryOf', () => {
  it('reads the pass and fail counts', () => {
    expect(summaryOf(RUN)).toEqual({ pass: 3906, fail: 19 });
  });

  it('answers undefined for a run that printed no summary, such as one that was killed', () => {
    expect(summaryOf('tests/integration/a.test.ts:\n(pass) a')).toBeUndefined();
  });
});
