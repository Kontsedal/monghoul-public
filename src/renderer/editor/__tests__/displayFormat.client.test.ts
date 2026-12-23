/**
 * The layout of stored code in the Logs and AI activity windows (`displayFormat.ts`): the language
 * and the format by engine, the editor's own Format for each, code that does not format shown as
 * stored, and a known result answered at once.
 */
import {
  clearDisplayFormats,
  codeLookOf,
  DISPLAY_FORMAT_MAX,
  formatForDisplay,
  formattedNow
} from '@renderer/editor/displayFormat';
import { beforeEach, describe, expect, it } from 'vitest';

beforeEach(() => clearDisplayFormats());

describe('codeLookOf', () => {
  it('gives each engine its language and its format', () => {
    expect(codeLookOf('postgresql')).toEqual({ language: 'sql', format: 'postgresql' });
    expect(codeLookOf('clickhouse')).toEqual({ language: 'sql', format: 'clickhouse' });
    expect(codeLookOf('sqlite')).toEqual({ language: 'sql', format: 'sqlite' });
    // A Redis command is plain text and keeps its line.
    expect(codeLookOf('redis')).toEqual({ language: 'plaintext', format: undefined });
    expect(codeLookOf('mongodb')).toEqual({ language: 'javascript', format: 'javascript' });
    // A row from before the engines names none: it is MongoDB's.
    expect(codeLookOf(null)).toEqual({ language: 'javascript', format: 'javascript' });
  });
});

describe('formatForDisplay', () => {
  it('lays a one-line MongoDB query out as the editor does', async () => {
    const stored =
      'db.orders.find({status:"paid",total:{$gt:100}}).sort({createdAt:-1}).limit(20).toArray()';
    const text = await formatForDisplay(stored, 'javascript');
    expect(text).toBe(
      [
        'db.orders',
        "  .find({ status: 'paid', total: { $gt: 100 } })",
        '  .sort({ createdAt: -1 })',
        '  .limit(20)',
        '  .toArray();'
      ].join('\n')
    );
  });

  it('lays a one-line SQL statement out in its dialect, and keeps every token', async () => {
    const stored = 'select id, name from users where age > $1 and city = $2 order by name limit 10';
    const text = await formatForDisplay(stored, 'postgresql');
    expect(text.split('\n').length).toBeGreaterThan(3);
    expect(text.replace(/\s+/g, ' ')).toBe(stored);
    // ClickHouse keeps its own parameter.
    const clickhouse = await formatForDisplay(
      'select count() from events where day = {day:Date}',
      'clickhouse'
    );
    expect(clickhouse).toContain('{day:Date}');
  });

  it('shows code that does not format as it was stored', async () => {
    // A cut prefix is no program.
    const prefix = 'db.orders.aggregate([{ $match: { status: "pa';
    expect(await formatForDisplay(prefix, 'javascript')).toBe(prefix);
    expect(await formatForDisplay('   ', 'javascript')).toBe('   ');
    const long = `db.a.find({ note: "${'x'.repeat(DISPLAY_FORMAT_MAX)}" })`;
    expect(await formatForDisplay(long, 'javascript')).toBe(long);
  });

  it('answers a text it formatted before at once, by its format', async () => {
    const stored = 'select 1';
    expect(formattedNow(stored, 'postgresql')).toBeUndefined();
    const both = [formatForDisplay(stored, 'postgresql'), formatForDisplay(stored, 'postgresql')];
    // Two asks of one text share one run.
    expect(both[0]).toBe(both[1]);
    const text = await both[0];
    expect(formattedNow(stored, 'postgresql')).toBe(text);
    // Another format of the same text is another result.
    expect(formattedNow(stored, 'sqlite')).toBeUndefined();
  });
});

describe('formatForDisplay with a width', () => {
  it('breaks MongoDB code at the width of a narrow pane, and keeps it apart from the wide result', async () => {
    const stored = "db.orders.updateMany({ status: 'stale' }, { $set: { archived: true } })";
    const wide = await formatForDisplay(stored, 'javascript');
    const narrow = await formatForDisplay(stored, 'javascript', 48);
    expect(wide.split('\n')).toHaveLength(1);
    expect(narrow.split('\n').length).toBeGreaterThan(1);
    expect(Math.max(...narrow.split('\n').map((line) => line.length))).toBeLessThanOrEqual(48);
    expect(formattedNow(stored, 'javascript')).toBe(wide);
    expect(formattedNow(stored, 'javascript', 48)).toBe(narrow);
  });
});
