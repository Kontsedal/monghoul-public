import { createTestController } from '@kontsedal/olas-core/testing';
import { resetOperationsFeed } from '@renderer/data/operationsFeed';
import {
  type GenerateDataControllerProps,
  generateDataController
} from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.controller';
import { suggestByName } from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.sql';
import { publishTopModal } from '@renderer/workspace/modals/modalStack';
import {
  compoundParentNullText,
  defaultFieldsOf,
  GENERATE_TABLE_CHANGED_TEXT,
  generateTableOf,
  parentEmptyText,
  type SqlGenerateTable
} from '@shared/providers/sql/sqlGenerate';
import { parsePostgresqlType } from '@shared/providers/sql/sqlGenerateTypes';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The generate window on a SQL table: the seed tree comes from the columns, a refused column is off
 * and locked, a foreign key column picks a parent row, the preview shows rows keyed by column, a
 * problem keeps Generate off, and Start asks the review, shows MongoDB's confirm only for a reason
 * or write protection, and sends the token and the fingerprint. No MongoDB read runs.
 */

const LOCATOR = {
  version: 1 as const,
  providerId: 'postgresql' as const,
  kind: 'table' as const,
  database: 'shop',
  schema: 'public',
  name: 'orders'
};

const pg = parsePostgresqlType;

function tableOf(over: { emptyParent?: boolean } = {}): SqlGenerateTable {
  return generateTableOf(
    'postgresql',
    {
      columns: [
        {
          name: 'id',
          type: 'integer',
          nullable: false,
          hasDefault: true,
          inKey: true,
          refusal: null
        },
        {
          name: 'email',
          type: 'text',
          nullable: false,
          hasDefault: false,
          inKey: false,
          refusal: null
        },
        {
          name: 'owner',
          type: 'integer',
          nullable: false,
          hasDefault: false,
          inKey: false,
          refusal: null
        },
        {
          name: 'twice',
          type: 'integer',
          nullable: true,
          hasDefault: true,
          inKey: false,
          refusal: 'twice is a generated column.'
        }
      ],
      primaryKey: ['id'],
      fingerprint: 'fp1'
    },
    {
      types: { id: pg('integer'), email: pg('text'), owner: pg('integer'), twice: pg('integer') },
      uniqueKeys: [['id'], ['email']],
      foreignKeys: [
        {
          name: 'orders_owner_fkey',
          columns: ['owner'],
          parent: { schema: 'public', name: 'people' },
          parentColumns: ['id'],
          sample: over.emptyParent ? [] : [['1'], ['2']],
          refusal: null
        }
      ],
      checkCount: 1,
      maxima: { id: '9' }
    }
  );
}

function setup(
  opts: {
    table?: SqlGenerateTable;
    reasons?: string[];
    writeProtected?: boolean;
    confirm?: boolean;
    describeFails?: string;
    operations?: () => unknown[];
  } = {}
) {
  const calls: { procedure: string; input: Record<string, unknown> }[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const confirm = { ask: vi.fn(async () => opts.confirm ?? true) };
  const table = opts.table ?? tableOf();
  const deps = {
    trpc: {
      sqlGenerate: {
        describe: {
          mutate: async (input: Record<string, unknown>) => {
            calls.push({ procedure: 'describe', input });
            if (opts.describeFails) throw new Error(opts.describeFails);
            return { table, fields: defaultFieldsOf(table), notes: [], maxRows: 100_000 };
          }
        },
        preview: {
          mutate: async (input: Record<string, unknown>) => {
            calls.push({ procedure: 'preview', input });
            return {
              columns: ['email', 'owner'],
              rows: [
                ['a@example.com', '1'],
                ['b@example.com', '2']
              ]
            };
          }
        },
        prepare: {
          mutate: async (input: Record<string, unknown>) => {
            calls.push({ procedure: 'prepare', input });
            return {
              token: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
              expiresAt: 0,
              text: 'INSERT INTO "public"."orders" (email, owner) VALUES (NULL, NULL)',
              command: 'INSERT',
              statementClass: 'dml',
              reasons: opts.reasons ?? [],
              reasonLabels: opts.reasons ?? [],
              writeProtected: opts.writeProtected ?? false,
              connectionName: 'Shop',
              database: 'shop',
              schema: 'public'
            };
          }
        },
        start: {
          mutate: async (input: Record<string, unknown>) => {
            calls.push({ procedure: 'start', input });
            return { count: input['count'] };
          }
        }
      },
      generate: {
        generatePreviewV2: {
          mutate: async () => {
            throw new Error('MongoDB preview on a SQL table');
          }
        }
      },
      connectionTree: {
        getDbSchemas: {
          query: async () => {
            throw new Error('MongoDB schema read on a SQL table');
          }
        }
      },
      providerProfiles: fakeProfileRoutes(() => [{ id: 'pg-1', name: 'Shop' }]),
      operations: {
        listOperations: { query: async () => opts.operations?.() ?? [] },
        cancelTask: { mutate: async () => {} }
      }
    },
    confirm,
    toast,
    clipboard: { writeText: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn() },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    queryClient: {} as never,
    events: {} as never,
    now: () => 0
  } as unknown as Record<string, unknown>;
  const props: GenerateDataControllerProps = {
    connectionId: 'pg-1',
    dbName: 'shop',
    collectionName: 'public.orders',
    modalId: 'm1',
    sql: { locator: LOCATOR }
  };
  const make = () => createTestController(generateDataController, { deps: deps as never, props });
  const c = make();
  return { c, make, calls, toast, confirm, deps };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the generate window on a SQL table', () => {
  it('seeds one field per column, locks a refused column and picks the key from the parent', async () => {
    const { c, calls } = setup();
    await settle();
    expect(calls.map((call) => call.procedure)).toEqual(['describe']);
    expect(c.api.fields.value.map((f) => [f.name, f.enabled])).toEqual([
      ['id', false],
      ['email', true],
      ['owner', true],
      ['twice', false]
    ]);
    const rows = c.api.sqlPart!.rows.value;
    expect(rows['sql:id']).toMatchObject({
      chips: ['Primary key', 'Default'],
      locked: null,
      source: 'sequence'
    });
    expect(rows['sql:email']).toMatchObject({ chips: ['Unique', 'Required'], nullLocked: true });
    expect(rows['sql:owner']).toMatchObject({
      chips: ['Foreign key to public.people', 'Required'],
      source: 'parent'
    });
    expect(rows['sql:owner']?.sources.map((s) => s.label)).toEqual([
      'Generator',
      'Count up',
      'Parent row'
    ]);
    expect(rows['sql:twice']?.locked).toBe('twice is a generated column.');
    expect(c.api.sqlProblem.value).toBeNull();
    expect(c.api.connectionName.value).toBe('Shop');
  });

  it('opens a text column on the Faker method its name suggests', () => {
    expect(suggestByName('email')).toEqual({ category: 'internet', method: 'email' });
    expect(suggestByName('note')).toBeUndefined();
  });

  it('shows the preview rows as objects keyed by column', async () => {
    vi.useFakeTimers();
    try {
      const { c, calls } = setup();
      await vi.advanceTimersByTimeAsync(0);
      // The preview reads the debounced tree once it sits still.
      void c.api.previewDocs.value;
      await vi.advanceTimersByTimeAsync(900);
      expect(calls.some((call) => call.procedure === 'preview')).toBe(true);
      expect(c.api.previewDocs.value).toEqual([
        { email: 'a@example.com', owner: '1' },
        { email: 'b@example.com', owner: '2' }
      ]);
      const sent = calls.find((call) => call.procedure === 'preview')?.input;
      expect(sent).toMatchObject({ count: 2, locator: LOCATOR });
      expect(((sent?.['fields'] ?? []) as { column: string }[]).map((f) => f.column)).toEqual([
        'id',
        'email',
        'owner',
        'twice'
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says why Generate is off: an empty parent of a NOT NULL key', async () => {
    const empty = tableOf({ emptyParent: true });
    const { c } = setup({ table: empty });
    await settle();
    const key = empty.foreignKeys[0];
    expect(c.api.sqlProblem.value).toBe(parentEmptyText(key as NonNullable<typeof key>));
  });

  it('a source change and a turned-off required column change the problem', async () => {
    const { c } = setup();
    await settle();
    c.api.updateField('sql:email', { enabled: false });
    expect(c.api.sqlProblem.value).toBe('Turn on email: it has no default and cannot be NULL.');
    c.api.updateField('sql:email', { enabled: true });
    c.api.sqlPart!.setSource('sql:email', 'sequence');
    expect(c.api.sqlPart!.rows.value['sql:email']?.source).toBe('sequence');
    expect(c.api.sqlProblem.value).toBe('Count up needs a number column. email is text.');
  });

  it('a jsonb column takes a sub-tree, sent inside its column field', async () => {
    const base = tableOf();
    const withDoc = {
      ...base,
      columns: [
        ...base.columns,
        {
          name: 'doc',
          type: 'jsonb',
          nullable: true,
          hasDefault: false,
          inKey: false,
          refusal: null,
          value: pg('jsonb'),
          unique: false,
          foreignKey: null,
          maximum: null
        }
      ]
    };
    const { c } = setup({ table: withDoc });
    await settle();
    c.api.addField('sql:doc');
    const doc = c.api.fields.value.find((f) => f.id === 'sql:doc');
    expect(doc?.children?.map((child) => child.name)).toEqual(['newField']);
    expect(c.api.sqlProblem.value).toBeNull();
    // The column rows stay the table's: the child is inside, not a column of its own.
    expect(c.api.fields.value.map((f) => f.name)).toEqual(['id', 'email', 'owner', 'twice', 'doc']);
  });

  it('a read the sidecar refuses shows its text', async () => {
    const { c } = setup({ describeFails: 'Generate Data writes into a table.' });
    await settle();
    expect(c.api.sqlPart!.loadError.value).toBe('Generate Data writes into a table.');
    expect(c.api.fields.value).toEqual([]);
  });

  it('Start sends the token and the fingerprint with no confirm on an open connection', async () => {
    const { c, calls, confirm } = setup();
    await settle();
    c.api.documentCount.set('1200');
    await c.api.handleGenerate();
    expect(confirm.ask).not.toHaveBeenCalled();
    const start = calls.find((call) => call.procedure === 'start')?.input;
    expect(start).toMatchObject({
      connectionId: 'pg-1',
      locator: LOCATOR,
      count: 1200,
      fingerprint: 'fp1',
      writeReviewToken: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f'
    });
    expect(typeof start?.['operationId']).toBe('string');
  });

  it('a write-protected connection asks the confirm; a no starts nothing', async () => {
    const { c, calls, confirm } = setup({ writeProtected: true, confirm: false });
    await settle();
    await c.api.handleGenerate();
    expect(confirm.ask).toHaveBeenCalledTimes(1);
    expect(calls.some((call) => call.procedure === 'start')).toBe(false);
  });

  it('Start is off while its review and confirm are open: a second click starts nothing', async () => {
    let answer: (yes: boolean) => void = () => {};
    const { c, calls, confirm } = setup({ reasons: ['other'] });
    confirm.ask.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        })
    );
    await settle();
    const first = c.api.handleGenerate();
    await settle();
    expect(c.api.sqlPart!.starting.value).toBe(true);
    await c.api.handleGenerate();
    answer(true);
    await first;
    expect(calls.filter((call) => call.procedure === 'prepare')).toHaveLength(1);
    expect(calls.filter((call) => call.procedure === 'start')).toHaveLength(1);
  });

  it('checks the count the user typed', async () => {
    const big = tableOf();
    const { c } = setup({
      table: {
        ...big,
        columns: big.columns.map((col) =>
          col.name === 'email' ? { ...col, value: pg('character varying(10)') } : col
        )
      }
    });
    await settle();
    // varchar(10) holds a letter and -tag-n for 500 rows, not for 5,000.
    c.api.documentCount.set('500');
    expect(c.api.sqlProblem.value).toBeNull();
    c.api.documentCount.set('5000');
    expect(c.api.sqlProblem.value).toContain('email is unique and holds 10 characters');
  });
});

interface FakeRoute {
  mutate: (input: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>;
}

const routeOf = (deps: Record<string, unknown>, name: 'prepare' | 'start'): FakeRoute =>
  (deps['trpc'] as { sqlGenerate: Record<string, FakeRoute> }).sqlGenerate[name] as FakeRoute;

/** A route of the fake sidecar whose answer waits for `release`; it records the abort signal. */
function holdRoute(deps: Record<string, unknown>, name: 'prepare' | 'start') {
  const route = routeOf(deps, name);
  const original = route.mutate;
  const held: { release: () => void; fail: (error: Error) => void; signal?: AbortSignal } = {
    release: () => {},
    fail: () => {}
  };
  route.mutate = async (input: unknown, options?: { signal?: AbortSignal }) => {
    if (options?.signal) held.signal = options.signal;
    await new Promise<void>((resolve, reject) => {
      held.release = resolve;
      held.fail = reject;
    });
    return original(input);
  };
  return held;
}

/** A table whose nullable `region` and `num` form a compound foreign key, and `owner` a single one. */
function keysTable(): SqlGenerateTable {
  const nullable = (name: string, type: string) => ({
    name,
    type,
    nullable: true,
    hasDefault: false,
    inKey: false,
    refusal: null
  });
  return generateTableOf(
    'postgresql',
    {
      columns: [
        nullable('region', 'text'),
        nullable('num', 'integer'),
        nullable('owner', 'integer')
      ],
      primaryKey: [],
      fingerprint: 'fp1'
    },
    {
      types: { region: pg('text'), num: pg('integer'), owner: pg('integer') },
      uniqueKeys: [],
      foreignKeys: [
        {
          name: 'fk_pair',
          columns: ['region', 'num'],
          parent: { schema: 'public', name: 'places' },
          parentColumns: ['region', 'n'],
          sample: [['eu', '1']],
          refusal: null
        },
        {
          name: 'fk_owner',
          columns: ['owner'],
          parent: { schema: 'public', name: 'people' },
          parentColumns: ['id'],
          sample: [['1']],
          refusal: null
        }
      ],
      checkCount: 0,
      maxima: {}
    }
  );
}

describe('the generate window on a SQL table, the review and its locks', () => {
  it('a window closed while the review runs aborts it and starts nothing', async () => {
    const { c, calls, deps, toast } = setup();
    await settle();
    const held = holdRoute(deps, 'prepare');
    const pending = c.api.handleGenerate();
    await settle();
    expect(c.api.sqlPart!.starting.value).toBe(true);
    const signalBefore = held.signal?.aborted;
    c.dispose();
    held.release();
    await pending;
    expect(calls.filter((call) => call.procedure === 'start')).toHaveLength(0);
    expect(toast.error).not.toHaveBeenCalled();
    // The close aborted the review in flight.
    expect(signalBefore).toBe(false);
    expect(held.signal?.aborted).toBe(true);
  });

  it('a review that fails after the close shows no toast', async () => {
    const { c, deps, toast } = setup();
    await settle();
    const held = holdRoute(deps, 'prepare');
    const pending = c.api.handleGenerate();
    await settle();
    c.dispose();
    held.fail(new Error('This operation was aborted'));
    await pending;
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a window closed while the confirm is open starts nothing on a yes', async () => {
    let answer: (yes: boolean) => void = () => {};
    const { c, calls, confirm } = setup({ writeProtected: true });
    confirm.ask.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        })
    );
    await settle();
    const pending = c.api.handleGenerate();
    await settle();
    expect(confirm.ask).toHaveBeenCalledTimes(1);
    c.dispose();
    answer(true);
    await pending;
    expect(calls.filter((call) => call.procedure === 'start')).toHaveLength(0);
  });

  it('the fields, the sources and the problem do not change while the review runs', async () => {
    const { c, calls, deps } = setup();
    await settle();
    c.api.updateField('sql:email', { valueConfig: { mode: 'literal', literalValue: 'before' } });
    const held = holdRoute(deps, 'prepare');
    const pending = c.api.handleGenerate();
    await settle();
    const lockedDuringReview = c.api.inputsLocked?.value;
    c.api.updateField('sql:email', {
      enabled: false,
      valueConfig: { mode: 'literal', literalValue: 'after' }
    });
    c.api.sqlPart!.setSource('sql:owner', 'sequence');
    c.api.deleteField('sql:email');
    c.api.addField('sql:email');
    expect(c.api.sqlProblem.value).toBeNull();
    expect(c.api.sqlPart!.rows.value['sql:owner']?.source).toBe('parent');
    held.release();
    await pending;
    const sent = calls.find((call) => call.procedure === 'start')?.input;
    const fields = sent?.['fields'] as { column: string; source: string; node: unknown }[];
    expect(fields.find((f) => f.column === 'email')?.node).toMatchObject({
      enabled: true,
      valueConfig: { literalValue: 'before' }
    });
    expect(fields.find((f) => f.column === 'owner')?.source).toBe('parent');
    expect(lockedDuringReview).toBe(true);
    // The review is over; the run goes on, so the inputs stay locked as in MongoDB's window.
    expect(c.api.sqlPart!.starting.value).toBe(false);
    expect(c.api.isGenerating.value).toBe(true);
    expect(c.api.inputsLocked.value).toBe(true);
  });

  it('a review that refuses unlocks the fields again', async () => {
    const { c, deps } = setup();
    await settle();
    const held = holdRoute(deps, 'prepare');
    const pending = c.api.handleGenerate();
    await settle();
    expect(c.api.inputsLocked.value).toBe(true);
    held.fail(new Error('No.'));
    await pending;
    expect(c.api.inputsLocked.value).toBe(false);
    c.api.updateField('sql:email', { enabled: false });
    expect(c.api.sqlProblem.value).toContain('Turn on email');
  });

  it('a source change alone asks a new preview with the new source', async () => {
    vi.useFakeTimers();
    try {
      const { c, calls } = setup();
      await vi.advanceTimersByTimeAsync(0);
      void c.api.previewDocs.value;
      await vi.advanceTimersByTimeAsync(900);
      const previews = () => calls.filter((call) => call.procedure === 'preview');
      expect(previews()).toHaveLength(1);
      c.api.sqlPart!.setSource('sql:owner', 'sequence');
      void c.api.previewDocs.value;
      await vi.advanceTimersByTimeAsync(900);
      expect(previews()).toHaveLength(2);
      const fields = previews()[1]?.input['fields'] as { column: string; source: string }[];
      expect(fields.find((f) => f.column === 'owner')?.source).toBe('sequence');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a start refused because the table changed clears the preview and keeps Generate off', async () => {
    vi.useFakeTimers();
    try {
      const { c, calls, deps } = setup();
      await vi.advanceTimersByTimeAsync(0);
      void c.api.previewDocs.value;
      await vi.advanceTimersByTimeAsync(900);
      expect(c.api.previewDocs.value).toHaveLength(2);
      routeOf(deps, 'start').mutate = async () => {
        throw new Error(GENERATE_TABLE_CHANGED_TEXT);
      };
      await c.api.handleGenerate();
      expect(c.api.previewDocs.value).toEqual([]);
      expect(c.api.sqlProblem.value).toBe(GENERATE_TABLE_CHANGED_TEXT);
      // The review takes the fingerprint too, so it refuses before the confirm.
      expect(calls.find((call) => call.procedure === 'prepare')?.input).toMatchObject({
        fingerprint: 'fp1'
      });
      // An edit does not bring back a preview of the old table.
      c.api.updateField('sql:email', { valueConfig: { mode: 'literal', literalValue: 'x' } });
      void c.api.previewDocs.value;
      await vi.advanceTimersByTimeAsync(900);
      expect(c.api.previewDocs.value).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a review refused because the table changed keeps Generate off too', async () => {
    const { c, calls, deps } = setup();
    await settle();
    routeOf(deps, 'prepare').mutate = async () => {
      throw new Error(GENERATE_TABLE_CHANGED_TEXT);
    };
    await c.api.handleGenerate();
    expect(calls.some((call) => call.procedure === 'start')).toBe(false);
    expect(c.api.sqlProblem.value).toBe(GENERATE_TABLE_CHANGED_TEXT);
  });

  it('Parent row on a compound key locks the null rate at 0 and says why', async () => {
    const { c } = setup({ table: keysTable() });
    await settle();
    const rows = () => c.api.sqlPart!.rows.value;
    expect(rows()['sql:num']).toMatchObject({ source: 'parent', nullLocked: true });
    expect(rows()['sql:num']?.nullLockReason).toBe(compoundParentNullText('fk_pair'));
    // A single-column key takes a null rate.
    expect(rows()['sql:owner']).toMatchObject({
      source: 'parent',
      nullLocked: false,
      nullLockReason: null
    });
    // The generator's own values take a null rate; back to Parent row sets it to 0.
    c.api.sqlPart!.setSource('sql:num', 'value');
    expect(rows()['sql:num']).toMatchObject({ nullLocked: false, nullLockReason: null });
    c.api.updateField('sql:num', { nullProbability: 30 });
    c.api.sqlPart!.setSource('sql:num', 'parent');
    expect(c.api.fields.value.find((f) => f.id === 'sql:num')?.nullProbability).toBe(0);
    expect(c.api.sqlProblem.value).toBeNull();
  });
});

/** The sidecar's row of a running run. */
const runningRow = (id: string, kind: string) => ({
  id,
  kind,
  title: kind,
  progress: 40,
  progressDescription: 'Working',
  status: 'running',
  createdAt: new Date(0).toISOString(),
  cancellable: true
});

/**
 * A cover disposes the window's controller and the uncover builds a new one for the same stack
 * entry. The window built again keeps the count, the fields and the sources, follows the run, and
 * never starts a second one.
 */
describe('a cover and an uncover of the generate window on a SQL table', () => {
  afterEach(() => {
    publishTopModal(null);
    resetOperationsFeed();
  });

  it('keeps the count and the sources, and follows the run', async () => {
    let running: string | null = null;
    const { c, make, calls } = setup({
      operations: () => (running === null ? [] : [runningRow(running, 'generate')])
    });
    c.dispose();
    const entry = { id: 'm1', props: { connectionId: 'pg-1', sql: { locator: LOCATOR } } };
    publishTopModal(entry);
    const first = make();
    await settle();
    first.api.documentCount.set('7');
    first.api.sqlPart!.setSource('sql:owner', 'value');
    first.api.updateField('sql:email', { enabled: true });
    await first.api.handleGenerate();
    const start = calls.find((call) => call.procedure === 'start')?.input;
    running = String(start?.['operationId']);
    expect(first.api.isGenerating.value).toBe(true);

    publishTopModal({ id: 'logs', props: {} });
    first.dispose();
    publishTopModal(entry);
    const second = make();
    await settle();
    expect(second.api.documentCount.value).toBe('7');
    expect(second.api.sqlPart!.rows.value['sql:owner']?.source).toBe('value');
    expect(second.api.isGenerating.value).toBe(true);
    expect(second.api.inputsLocked.value).toBe(true);
    await second.api.handleGenerate();
    expect(calls.filter((call) => call.procedure === 'start')).toHaveLength(1);
    second.dispose();
  });

  /**
   * A cover while Start waits for the sidecar's answer: the sidecar does not hold the operation
   * yet, so the window built again waits for the answer, not for the list.
   */
  function pendingStart() {
    let running: string | null = null;
    const made = setup({
      operations: () => (running === null ? [] : [runningRow(running, 'generate')])
    });
    made.c.dispose();
    let answer!: { accept: () => void; refuse: (error: Error) => void };
    (made.deps as any).trpc.sqlGenerate.start.mutate = (input: Record<string, unknown>) => {
      made.calls.push({ procedure: 'start', input });
      return new Promise((resolve, reject) => {
        answer = {
          accept: () => {
            running = String(input['operationId']);
            resolve({ count: input['count'] });
          },
          refuse: reject
        };
      });
    };
    const entry = { id: 'm1', props: { connectionId: 'pg-1', sql: { locator: LOCATOR } } };
    publishTopModal(entry);
    const first = made.make();
    return { ...made, first, entry, answer: () => answer };
  }

  it('a cover before the start is answered follows the run once the sidecar holds it', async () => {
    const { first, make, entry, answer, deps } = pendingStart();
    await settle();
    const pending = first.api.handleGenerate();
    await settle();
    expect(first.api.isGenerating.value).toBe(true);

    publishTopModal({ id: 'logs', props: {} });
    first.dispose();
    publishTopModal(entry);
    const second = make();
    await settle();
    expect(second.api.isGenerating.value).toBe(true);
    expect((deps as any).modals.close).not.toHaveBeenCalled();

    answer().accept();
    await pending;
    await settle();
    expect(second.api.isGenerating.value).toBe(true);
    expect((deps as any).modals.close).not.toHaveBeenCalled();
    second.dispose();
  });

  it('a cover before a refused start shows the form again and says why', async () => {
    const { first, make, entry, answer, deps, toast } = pendingStart();
    await settle();
    const pending = first.api.handleGenerate();
    await settle();

    publishTopModal({ id: 'logs', props: {} });
    first.dispose();
    publishTopModal(entry);
    const second = make();
    await settle();
    answer().refuse(new Error('The table changed.'));
    await pending;
    await settle();
    expect(second.api.isGenerating.value).toBe(false);
    expect((deps as any).modals.close).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Generation failed', {
      detail: 'The table changed.'
    });
    second.dispose();
  });

  it('a cover before a start refused because the table changed shows the note', async () => {
    const { first, make, entry, answer } = pendingStart();
    await settle();
    const pending = first.api.handleGenerate();
    await settle();

    publishTopModal({ id: 'logs', props: {} });
    first.dispose();
    publishTopModal(entry);
    const second = make();
    await settle();
    expect(second.api.sqlProblem.value).toBeNull();
    answer().refuse(new Error(GENERATE_TABLE_CHANGED_TEXT));
    await pending;
    await settle();
    expect(second.api.isGenerating.value).toBe(false);
    // The form built again says why Generate stays off, as the window that was not covered does.
    expect(second.api.sqlProblem.value).toBe(GENERATE_TABLE_CHANGED_TEXT);
    second.dispose();
  });
});
