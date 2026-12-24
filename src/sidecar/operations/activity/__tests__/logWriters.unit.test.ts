import { describe, expect, it } from 'bun:test';
import {
  baseName,
  transferFacts,
  withoutFolders
} from '@sidecar/operations/activity/transferFacts';
import { readSources, sampleSource } from '@tests/helpers/sourceCode';

/**
 * Every writer through the log owner: only the owner's repository inserts or updates a log row or a
 * step, and a transfer row keeps the file's base name, never its folder.
 */

/**
 * An insert or an update of `operation_logs` or `operation_log_steps`: by Drizzle, with or without
 * the `schema.` prefix, or by SQL in any insert, replace or update form, with a schema name, a
 * quote or an interpolated table.
 */
const LOG_WRITE =
  /\b(insert|update)\(\s*(schema\.)?(operationLogs|operationLogSteps)\b|\b(INSERT(\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(\s+OR\s+\w+)?)\s+((\w+\.)?["'`[]?(operation_logs|operation_log_steps)\b|\$\{\s*(schema\.)?(operationLogs|operationLogSteps)\s*\})/i;

describe('the one log writer', () => {
  it('only the activity repository inserts or updates a log row or a step', () => {
    // Comments do not count; a string does, because raw SQL names the table in one.
    const writers = readSources('src')
      .filter((file) => LOG_WRITE.test(file.code))
      .map((file) => file.name)
      .sort();
    // A migration stage runs before startup builds the owner, inside the stage's transaction.
    // Each writer is named here, so a new one still fails the check.
    expect(writers).toEqual([
      'src/sidecar/operations/activity/activityRepository.ts',
      'src/sidecar/platform/storage/stages/legacyLogRedaction.ts'
    ]);
  });

  it('the check sees a Drizzle write and a SQL write', () => {
    expect(LOG_WRITE.test('tx.insert(schema.operationLogs).values(row)')).toBe(true);
    expect(LOG_WRITE.test('db.update(schema.operationLogSteps)')).toBe(true);
    expect(LOG_WRITE.test("sqlite.exec('UPDATE operation_logs SET status = 1')")).toBe(true);
    expect(LOG_WRITE.test('INSERT INTO operation_log_steps (operation_id) VALUES (?)')).toBe(true);
    expect(LOG_WRITE.test('tx.insert(operationLogs).values(row)')).toBe(true);
    expect(LOG_WRITE.test('INSERT OR REPLACE INTO operation_logs (id) VALUES (?)')).toBe(true);
    expect(LOG_WRITE.test('insert or ignore into operation_log_steps (sequence)')).toBe(true);
    expect(LOG_WRITE.test('REPLACE INTO operation_logs (id) VALUES (?)')).toBe(true);
    expect(LOG_WRITE.test('UPDATE OR IGNORE operation_logs SET status = 1')).toBe(true);
    expect(LOG_WRITE.test('UPDATE "operation_logs" SET status = 1')).toBe(true);
    expect(LOG_WRITE.test('UPDATE main.operation_logs SET status = 1')).toBe(true);
    expect(LOG_WRITE.test('sql`UPDATE ${schema.operationLogs} SET status = 1`')).toBe(true);
    expect(LOG_WRITE.test('INSERT INTO ${operationLogSteps} VALUES (1)')).toBe(true);
    expect(LOG_WRITE.test('db.select().from(schema.operationLogs)')).toBe(false);
    expect(LOG_WRITE.test('DELETE FROM operation_logs WHERE id = ?')).toBe(false);
    // A write named in a comment is not a writer.
    const commented = sampleSource(
      'src/sidecar/x.ts',
      '// tx.insert(schema.operationLogs)\nexport {};'
    );
    expect(LOG_WRITE.test(commented.code)).toBe(false);
  });
});

describe('withoutFolders', () => {
  it('keeps the base name of a Windows, UNC, POSIX or home path in a message, never its folder', () => {
    expect(
      withoutFolders(
        "ENOENT: no such file or directory, open 'C:\\Users\\me\\My Docs\\orders.json'"
      )
    ).toBe("ENOENT: no such file or directory, open 'orders.json'");
    expect(withoutFolders('copy \\\\server\\share\\dump\\a.json')).toBe('copy a.json');
    expect(withoutFolders('two C:\\a\\b.json and D:/c/d.csv')).toBe('two b.json and d.csv');
    expect(withoutFolders('EACCES: open "/Users/me/exports/a b.json"')).toBe(
      'EACCES: open "a b.json"'
    );
    expect(withoutFolders('open /home/me/x/y.csv failed')).toBe('open y.csv failed');
    expect(withoutFolders('at ~/Downloads/f.json')).toBe('at f.json');
  });

  it('leaves a URI path and a regular expression as they are', () => {
    expect(withoutFolders('mongodb://host:27017/db/coll timed out')).toBe(
      'mongodb://host:27017/db/coll timed out'
    );
    expect(withoutFolders('Regular expression is invalid: /foo/bar/')).toBe(
      'Regular expression is invalid: /foo/bar/'
    );
  });
});

describe('transferFacts', () => {
  it('keeps the base name of a file or folder, with either separator, never the folder', () => {
    expect(baseName('C:\\Users\\me\\exports\\orders.csv')).toBe('orders.csv');
    expect(baseName('/home/me/exports/orders.json')).toBe('orders.json');
    expect(baseName('/home/me/dump/')).toBe('dump');
    expect(baseName('orders.csv')).toBe('orders.csv');
    expect(baseName(undefined)).toBeUndefined();
    expect(
      transferFacts({ format: 'csv', path: 'C:\\Users\\me\\orders.csv', collections: 2 })
    ).toEqual({ format: 'csv', fileName: 'orders.csv', collections: '2' });
    expect(transferFacts({ failed: 0, duplicates: 3 })).toEqual({
      failed: '0',
      duplicates: '3'
    });
  });
});
