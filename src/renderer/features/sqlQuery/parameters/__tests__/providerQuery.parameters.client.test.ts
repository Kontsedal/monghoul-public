import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import type { SqlOffsets } from '@renderer/editor/sql/sqlEditorState';
import {
  createProviderParameters,
  NUL_VALUE_TEXT,
  nameTooLongText,
  numberTooHighText,
  PARAMETER_REFUSED_TITLE,
  PARAMETER_SCAN_DEBOUNCE_MS
} from '@renderer/features/sqlQuery/parameters/providerQuery.parameters';
import type { RunTarget } from '@renderer/features/sqlQuery/providerQuery.runTarget';
import { SQL_PARAMETER_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlParameterTypesAnswer } from '@shared/providers/sql/sqlParameterTypes';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A draft's query parameters: the fields, the values, the run's missing ones. */

const request = (text: string, patch: Partial<SqlRequest> = {}): SqlRequest => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'sql',
  database: 'shop',
  schema: null,
  text,
  parameters: [],
  ...patch
});

function setup(
  first: SqlRequest | null,
  describe?: (text: string) => Promise<SqlParameterTypesAnswer>,
  shownTarget?: { connectionId: string | undefined; revision: number | undefined }
) {
  const local = signal<SqlRequest | null>(first);
  const target = signal(shownTarget ?? { connectionId: 'pg-1', revision: 1 });
  const offsets = signal<SqlOffsets | undefined>(undefined);
  const runTarget = signal<RunTarget>({ kind: 'whole' });
  const saved: SqlRequest[] = [];
  const focused: string[] = [];
  const toast = { warning: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn() };
  const host = defineController((ctx) =>
    createProviderParameters(ctx, {
      request: local,
      offsets,
      runTarget,
      change: (next) => {
        saved.push(next);
        local.set(next);
      },
      focusEditor: () => {
        focused.push('editor');
      },
      ...(describe ? { describe } : {}),
      ...(shownTarget ? { target } : {})
    })
  );
  const c = createTestController(host, { deps: { toast } as never, props: undefined as never });
  return { parameters: c.api, local, offsets, runTarget, saved, toast, c, focused, target };
}

const scan = () => vi.advanceTimersByTime(PARAMETER_SCAN_DEBOUNCE_MS + 1);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createProviderParameters', () => {
  it('lists each name once, in the order of first use, with its saved value or none', () => {
    const m = setup(
      request('SELECT $2::int, $1, $2', { parameters: [{ name: '2', typeOid: null, text: '7' }] })
    );
    scan();
    expect(m.parameters.fields.value).toEqual([
      {
        name: '2',
        label: '$2',
        dialect: 'postgresql',
        type: 'int',
        otherTypes: [],
        value: '7',
        nullable: true
      },
      {
        name: '1',
        label: '$1',
        dialect: 'postgresql',
        type: null,
        otherTypes: [],
        value: undefined,
        nullable: true
      }
    ]);
  });

  it('reads a list with no names by place', () => {
    const m = setup(
      request('SELECT $1, $2', {
        parameters: [
          { typeOid: null, text: 'a' },
          { typeOid: null, text: null }
        ]
      })
    );
    scan();
    expect(m.parameters.fields.value.map((field) => field.value)).toEqual(['a', null]);
  });

  it('ClickHouse: the name is the label, NULL fits a Nullable type, an overlong name takes none', () => {
    const long = 'n'.repeat(129);
    const m = setup(
      request(`SELECT {id:UInt64}, {s:Nullable(String)}, {${long}:String}`, {
        providerId: 'clickhouse'
      })
    );
    scan();
    const [id, s, overlong] = m.parameters.fields.value;
    expect([id?.label, id?.nullable, s?.nullable]).toEqual(['id', false, true]);
    expect(overlong?.refusal).toBe(nameTooLongText(128));
  });

  it('SQLite: the placeholder as written is the label, NULL fits, a value saves by its name', () => {
    const m = setup(
      request('SELECT ?, ?5, :id, ?1000', { providerId: 'sqlite', database: 'main', schema: null })
    );
    scan();
    const fields = m.parameters.fields.value;
    expect(fields.map((field) => [field.label, field.nullable, field.refusal])).toEqual([
      ['?1', true, undefined],
      ['?5', true, undefined],
      [':id', true, undefined],
      ['?1000', true, numberTooHighText(999)]
    ]);
    expect(m.parameters.setValue(':id', '7')).toBe(true);
    expect(m.saved.at(-1)?.parameters).toEqual([{ name: ':id', typeOid: null, text: '7' }]);
  });

  it('scans the first record at once, and waits after an edit', () => {
    const m = setup(null);
    m.local.set(request('SELECT $1'));
    expect(m.parameters.fields.value.map((field) => field.name)).toEqual(['1']);
    m.local.set(request('SELECT $1, $2'));
    expect(m.parameters.fields.value.map((field) => field.name)).toEqual(['1']);
    scan();
    expect(m.parameters.fields.value.map((field) => field.name)).toEqual(['1', '2']);
  });

  it('waits for the scan after an edit, so a large text is read once', () => {
    const m = setup(request('SELECT 1'));
    scan();
    m.local.set(request('SELECT $1'));
    expect(m.parameters.fields.value).toEqual([]);
    scan();
    expect(m.parameters.fields.value.map((field) => field.name)).toEqual(['1']);
  });

  it('saves a value as a named list, keeps NULL apart from nothing, and drops a name the text left', () => {
    const m = setup(
      request('SELECT $1, $2', {
        parameters: [
          { typeOid: null, text: 'a' },
          { typeOid: null, text: 'b' }
        ]
      })
    );
    expect(m.parameters.setValue('2', null)).toBe(true);
    expect(m.saved.at(-1)?.parameters).toEqual([
      { name: '1', typeOid: null, text: 'a' },
      { name: '2', typeOid: null, text: null }
    ]);
    m.local.set({ ...(m.local.peek() as SqlRequest), text: 'SELECT $2' });
    m.parameters.setValue('2', 'z');
    expect(m.saved.at(-1)?.parameters).toEqual([{ name: '2', typeOid: null, text: 'z' }]);
    m.parameters.unset('2');
    expect(m.saved.at(-1)?.parameters).toEqual([]);
  });

  it('refuses a value over the limit, says why, and saves nothing', () => {
    const m = setup(request('SELECT $1'));
    expect(m.parameters.setValue('1', 'x'.repeat(SQL_PARAMETER_BYTES + 1))).toBe(false);
    expect(m.saved).toEqual([]);
    expect(m.toast.warning).toHaveBeenCalledWith(PARAMETER_REFUSED_TITLE, {
      detail: 'A value takes at most 16 KiB.'
    });
  });

  it('$101 takes no value and does not stop the saves; a NUL is refused; neither is missing', () => {
    const m = setup(request('SELECT $1, $101'));
    scan();
    const [, high] = m.parameters.fields.value;
    expect(high?.refusal).toBe(numberTooHighText(100));
    expect(m.parameters.setValue('1', 'a')).toBe(true);
    expect(m.saved.at(-1)?.parameters).toEqual([{ name: '1', typeOid: null, text: 'a' }]);
    expect(m.parameters.missingFor()).toEqual([]);
    expect(m.parameters.setValue('1', 'a\u0000b')).toBe(false);
    expect(m.toast.warning).toHaveBeenLastCalledWith(PARAMETER_REFUSED_TITLE, {
      detail: NUL_VALUE_TEXT
    });
    // ClickHouse takes a NUL: the value goes escaped.
    const ch = setup(request('SELECT {s:String}', { providerId: 'clickhouse' }));
    expect(ch.parameters.setValue('s', 'a\u0000b')).toBe(true);
  });

  it('names what the run would send with no value: the whole text, a statement, a selection, a range', () => {
    const text = 'SELECT $1;\nSELECT $2, $3;';
    const m = setup(request(text, { parameters: [{ name: '2', typeOid: null, text: 'b' }] }));
    const labels = (range?: { startUtf16: number; endUtf16: number }) =>
      m.parameters.missingFor(range).map((field) => field.label);
    expect(labels()).toEqual(['$1', '$3']);
    const second = text.indexOf('SELECT $2');
    m.runTarget.set({ kind: 'statement', startUtf16: second, endUtf16: text.length - 1 });
    expect(labels()).toEqual(['$3']);
    m.runTarget.set({ kind: 'selection' });
    m.offsets.set({ selectionStart: 0, selectionEnd: second - 1, cursorOffset: 0 });
    expect(labels()).toEqual(['$1']);
    expect(labels({ startUtf16: second, endUtf16: second + 9 })).toEqual([]);
  });

  it('asks the strip to focus a field, a new ask each time', () => {
    const m = setup(request('SELECT $1'));
    m.parameters.requestFocus('1');
    const first = m.parameters.focusRequest.peek();
    m.parameters.requestFocus('1');
    expect(m.parameters.focusRequest.peek()?.name).toBe('1');
    expect(m.parameters.focusRequest.peek()?.at).not.toBe(first?.at);
  });
});

describe('leave', () => {
  it('puts the focus back in the SQL editor', () => {
    const { parameters, focused, c } = setup(null);
    parameters.leave();
    expect(focused).toEqual(['editor']);
    c.dispose();
  });
});

describe('describe', () => {
  const INTEGER = { type: 'integer', base: 'integer', category: 'N' };
  const TARGET = { connectionId: 'pg-1', revision: 1, database: 'shop', schema: null };
  const answer = (
    text: string,
    target: SqlParameterTypesAnswer['target'] = TARGET
  ): SqlParameterTypesAnswer => ({
    state: 'described',
    types: text.includes('$1') ? { '1': INTEGER } : {},
    unknown: text.includes('$2') ? { '2': 'could not determine data type of parameter $2' } : {},
    target
  });

  it("gives each field the server's type or its reason, and saves nothing", async () => {
    const asked: string[] = [];
    // An assistant's positional value: the describe keeps it as it is.
    const m = setup(
      request('SELECT $1, $2', { parameters: [{ typeOid: null, text: '42' }] }),
      async (text) => {
        asked.push(text);
        return answer(text);
      }
    );
    scan();
    await m.parameters.describe();
    expect(asked).toEqual(['SELECT $1, $2']);
    const [first, second] = m.parameters.fields.value;
    expect(first).toMatchObject({ name: '1', value: '42', described: INTEGER });
    expect(first?.unknownType).toBeUndefined();
    expect(second).toMatchObject({
      name: '2',
      unknownType: 'could not determine data type of parameter $2'
    });
    expect(m.saved).toEqual([]);
    expect(m.local.peek()?.parameters).toEqual([{ typeOid: null, text: '42' }]);
  });

  it('an answer holds for its text, database and schema only', async () => {
    const m = setup(request('SELECT $1'), async (text) => answer(text));
    scan();
    await m.parameters.describe();
    expect(m.parameters.fields.value[0]?.described).toEqual(INTEGER);
    m.local.set(request('SELECT $1 + 1'));
    scan();
    expect(m.parameters.fields.value[0]?.described).toBeUndefined();
    m.local.set(request('SELECT $1'));
    scan();
    expect(m.parameters.fields.value[0]?.described).toEqual(INTEGER);
    m.local.set(request('SELECT $1', { schema: 'other' }));
    expect(m.parameters.fields.value[0]?.described).toBeUndefined();
  });

  it('asks once while a describe is in flight; a failure leaves the text types', async () => {
    let release: (value: SqlParameterTypesAnswer) => void = () => {};
    let calls = 0;
    const m = setup(request('SELECT $1::int'), () => {
      calls += 1;
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    scan();
    const first = m.parameters.describe();
    void m.parameters.describe();
    expect(calls).toBe(1);
    release(answer('SELECT $1'));
    await first;
    const failing = setup(request('SELECT $1::int'), async () => {
      throw new Error('sidecar away');
    });
    scan();
    await failing.parameters.describe();
    expect(failing.parameters.fields.value[0]).toMatchObject({ type: 'int' });
    expect(failing.parameters.fields.value[0]?.described).toBeUndefined();
  });

  it('asks nothing for ClickHouse, for a text with no $n, or with no route', async () => {
    const asked: string[] = [];
    const ask = async (text: string) => {
      asked.push(text);
      return answer(text);
    };
    await setup(
      request('SELECT {a:UInt8}', { providerId: 'clickhouse' }),
      ask
    ).parameters.describe();
    await setup(request("SELECT '$1'"), ask).parameters.describe();
    await setup(request('SELECT $1')).parameters.describe();
    expect(asked).toEqual([]);
  });
});

describe('describe: the target and the text', () => {
  const BOOLEAN = { type: 'boolean', base: 'boolean', category: 'B' };
  const answerFor = (
    target: Partial<SqlParameterTypesAnswer['target']> = {}
  ): SqlParameterTypesAnswer => ({
    state: 'described',
    types: { '1': BOOLEAN },
    unknown: {},
    target: { connectionId: 'pg-1', revision: 1, database: 'shop', schema: null, ...target }
  });
  const shown = { connectionId: 'pg-1', revision: 1 };

  it('an edit of the text drops the types at once, before the scan', async () => {
    const m = setup(request('SELECT $1::boolean'), async () => answerFor(), shown);
    scan();
    await m.parameters.describe();
    expect(m.parameters.fields.value[0]?.described).toEqual(BOOLEAN);
    m.local.set(request('SELECT $1::date'));
    expect(m.parameters.fields.value[0]?.described).toBeUndefined();
  });

  it("refuses an answer for another schema, database or connection than the draft's", async () => {
    for (const target of [{ schema: 'sales' }, { database: 'other' }, { connectionId: 'pg-2' }]) {
      const m = setup(request('SELECT $1'), async () => answerFor(target), shown);
      scan();
      await m.parameters.describe();
      expect(m.parameters.fields.value[0]?.described, JSON.stringify(target)).toBeUndefined();
    }
  });

  it('refuses an answer of an older revision; a later move or revision drops the types', async () => {
    const old = setup(request('SELECT $1'), async () => answerFor({ revision: 0 }), shown);
    scan();
    await old.parameters.describe();
    expect(old.parameters.fields.value[0]?.described).toBeUndefined();
    const m = setup(request('SELECT $1'), async () => answerFor(), shown);
    scan();
    await m.parameters.describe();
    expect(m.parameters.fields.value[0]?.described).toEqual(BOOLEAN);
    m.target.set({ connectionId: 'pg-1', revision: 2 });
    expect(m.parameters.fields.value[0]?.described).toBeUndefined();
    m.target.set({ connectionId: 'pg-1', revision: 1 });
    expect(m.parameters.fields.value[0]?.described).toEqual(BOOLEAN);
    m.target.set({ connectionId: 'pg-2', revision: 1 });
    expect(m.parameters.fields.value[0]?.described).toBeUndefined();
  });

  it('an answer that comes after the schema changed is not taken', async () => {
    let release: (value: SqlParameterTypesAnswer) => void = () => {};
    const m = setup(
      request('SELECT $1'),
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      shown
    );
    scan();
    const asked = m.parameters.describe();
    m.local.set(request('SELECT $1', { schema: 'sales' }));
    release(answerFor());
    await asked;
    m.local.set(request('SELECT $1'));
    expect(m.parameters.fields.value[0]?.described).toBeUndefined();
  });
});
