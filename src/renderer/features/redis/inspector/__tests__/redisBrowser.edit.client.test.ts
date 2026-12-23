import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createRedisBrowserEdit } from '@renderer/features/redis/inspector/redisBrowser.edit';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import {
  base64OfText,
  READ_ONLY_EDIT_TEXT,
  UNKNOWN_WRITE_EDIT_TEXT
} from '@renderer/features/redis/inspector/redisInspector.editRules';
import type { RedisInspectorWrite } from '@shared/providers/redis/redisInspector';
import type { SqlCell, TabularPayload } from '@shared/providers/tabular';
import { describe, expect, it, vi } from 'vitest';

/**
 * The key browser's draft wiring on the tab's routes: Apply and the key actions send the tab's
 * plan, and the review token after a write-protected refusal; a lost reply asks the review with
 * the refused operation; the key on view refuses edits by its read and by the tab's write; Copy,
 * Check them, Keep my changes and the bulk actions reach their routes and the inspector.
 */

const KEY = base64OfText('user:1');
const OTHER = base64OfText('user:2');

function tableOf(rows: SqlCell[][]): TabularPayload {
  return {
    kind: 'tabular',
    columns: ['field', 'value'].map((name, ordinal) => ({
      id: `c${ordinal}`,
      ordinal,
      name,
      typeName: 'bulk',
      format: 'redis-text',
      category: 'text' as const
    })),
    rows,
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete',
      continuation: null,
      rerunRequired: false
    }
  };
}

/** A whole read of a hash of two fields, `a` and `b`. */
function hashRead(
  key: string,
  values: { a: string; b: string } = { a: '1', b: '2' },
  write: RedisInspectorWrite = 'allowed'
): RedisInspectorState {
  return {
    base64: key,
    phase: 'done',
    goTo: false,
    answer: 'ok',
    type: 'hash',
    write,
    fact: { key, state: 'ok', type: 'hash', size: { command: 'HLEN', count: '2' } },
    value: {
      shape: 'table',
      table: tableOf([
        ['a', values.a],
        ['b', values.b]
      ])
    }
  } as RedisInspectorState;
}

const REVIEW = {
  token: 'tok-1',
  expiresAt: 0,
  text: 'HSET user:1 a 9',
  command: 'HSET',
  commands: 1,
  commandNames: ['HSET'],
  keyCount: 1,
  reasons: [],
  reasonLabels: [],
  writeProtected: true,
  checked: 'key' as const,
  connectionName: 'Sessions',
  database: '0'
};

const reviewRequired = () =>
  Object.assign(new Error('needs your confirmation'), {
    data: { reason: 'write-review-required' }
  });

/** An answer that never reached the window, as `isLostReply` reads it. */
const lostReply = () =>
  Object.assign(new Error('Failed to fetch'), {
    name: 'TRPCClientError',
    cause: new TypeError('Failed to fetch')
  });

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

function setup(
  options: {
    state?: RedisInspectorState | null;
    /** The answer of `redisInspector.write`, or an error. */
    write?: RedisInspectorWrite | Error;
    stages?: boolean;
    /** The pending-edits owner's answer at its guard; none: no command owner. */
    guard?: boolean;
  } = {}
) {
  const state = signal<RedisInspectorState | null>(
    options.state === undefined ? hashRead(KEY) : options.state
  );
  const readCount = signal(1);
  const moreCount = signal(0);
  /** What the next refresh reads: the same read, unless a test sets another. */
  let nextRead: RedisInspectorState | null = null;
  const inspector = {
    state,
    readCount,
    moreCount,
    refresh: vi.fn(() => {
      readCount.set(readCount.peek() + 1);
      if (nextRead) state.set(nextRead);
    }),
    clear: vi.fn(() => state.set(null))
  };
  const applyPlan = vi.fn(
    async (_input: {
      tabId: string;
      plan: unknown;
      operationId: string;
      writeReviewToken?: string;
    }): Promise<{ state: string; message: string }> => ({
      state: 'committed',
      message: 'Done.'
    })
  );
  const prepareApply = vi.fn(
    async (_input: { tabId: string; plan: unknown; refusedOperationId?: string }) => REVIEW
  );
  const trpc = {
    redisTabs: {
      applyPlan: { mutate: applyPlan },
      prepareApply: { mutate: prepareApply },
      openConsole: { mutate: vi.fn(async (_input: unknown) => ({ tab: { id: 'console-1' } })) }
    },
    redisInspector: {
      write: {
        query: vi.fn(async () => {
          const write = options.write ?? 'allowed';
          if (write instanceof Error) throw write;
          return write;
        })
      },
      checkParts: {
        mutate: vi.fn(
          async (_input: { connectionId: string; database: number; plan: unknown }) => ({
            state: 'same' as const
          })
        )
      }
    },
    redisBulk: {
      prepare: {
        mutate: vi.fn(async (input: { action: { kind: string; keys: string[] } }) => ({
          token: 'bulk-token',
          expiresAt: 0,
          kind: input.action.kind,
          keys: input.action.keys.length,
          counted: 'all',
          sample: input.action.keys,
          reasons: ['bulk-delete'],
          reasonLabels: ['UNLINK of each selected key'],
          writeProtected: false,
          connectionName: 'Sessions',
          database: '0'
        }))
      },
      run: {
        mutate: vi.fn(async (input: { action: { kind: string; keys: string[] } }) => ({
          kind: input.action.kind,
          done: input.action.keys.length,
          gone: 0,
          failed: 0,
          reached: input.action.keys.length,
          ended: 'complete',
          failedKeys: []
        }))
      }
    },
    operations: { cancelTask: { mutate: vi.fn(async () => undefined) } }
  };
  const toast = { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const clipboard = { writeText: vi.fn(async (_text: string) => {}) };
  const confirm = { ask: vi.fn(async (_options: { message: string }) => true) };
  const register = vi.fn(
    (_tabId: string, _owner: { count(): number; busy(): boolean; discard(): void }): (() => void) =>
      () => {}
  );
  const guard = vi.fn(async (_tabId: string, _ui: unknown, _action: string) => options.guard);
  const ask = vi.fn(async (_tabId: string, _ui: unknown, _action: string) => true);
  const commands =
    options.guard === undefined
      ? {}
      : { commands: { pendingEdits: () => ({ register, guard, ask }) } };
  const list = { add: vi.fn(), remove: vi.fn(), move: vi.fn() };
  const bulkList = {
    selected: vi.fn((): readonly string[] => [KEY, OTHER]),
    pattern: vi.fn(() => ({ pattern: 'user:*', type: '' })),
    scanned: vi.fn(() => ({ pattern: 'user:*', type: '' })),
    removeKeys: vi.fn(),
    refreshFacts: vi.fn(),
    rescan: vi.fn()
  };
  const stages = signal(options.stages ?? true);
  const host = defineController((ctx) =>
    createRedisBrowserEdit(ctx, {
      tabId: 'tab-1',
      connectionId: 'rd1',
      database: 3,
      inspector: inspector as never,
      stages,
      withPassword: (read) => read(),
      inspect: vi.fn(async () => true),
      open: vi.fn(),
      cursorTo: vi.fn(),
      list,
      bulkList
    })
  );
  const c = createTestController(host, {
    deps: {
      trpc,
      toast,
      clipboard,
      confirm,
      modals: { openRegistry: vi.fn() },
      ...commands
    } as never,
    props: undefined as never
  });
  return {
    api: c.api,
    dispose: () => c.dispose(),
    inspector,
    trpc,
    toast,
    clipboard,
    confirm,
    register,
    guard,
    list,
    bulkList,
    setNextRead: (read: RedisInspectorState) => {
      nextRead = read;
    }
  };
}

/** The value grid's cell editor, which the key browser always makes. */
function cellEditOf(m: ReturnType<typeof setup>) {
  const cell = m.api.inspectorTable.edit;
  if (!cell) throw new Error('the key browser made no cell editor');
  return cell;
}

/** Stages field `a` from `1` to `9` through the value grid's cell editor. */
function stageA(m: ReturnType<typeof setup>, to = '9') {
  const cell = cellEditOf(m);
  expect(cell.start(0, 'c1')).toBeNull();
  cell.setText(to);
  expect(cell.save()).toBe(true);
}

describe("the key browser's Apply", () => {
  it('sends the tab and the plan, then the review token after a write-protected refusal', async () => {
    const m = setup();
    stageA(m);
    m.trpc.redisTabs.applyPlan.mutate.mockRejectedValueOnce(reviewRequired());
    await m.api.edit.apply();
    const calls = m.trpc.redisTabs.applyPlan.mutate.mock.calls.map(([input]) => input);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ tabId: 'tab-1', plan: { key: KEY } });
    expect(calls[0]).not.toHaveProperty('writeReviewToken');
    expect(m.trpc.redisTabs.prepareApply.mutate).toHaveBeenCalledWith({
      tabId: 'tab-1',
      plan: calls[0]?.plan
    });
    expect(m.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('write-protected') })
    );
    expect(calls[1]).toMatchObject({ tabId: 'tab-1', writeReviewToken: 'tok-1' });
    // Each send names its operation, so a lost reply can be asked about.
    expect(calls[1]?.operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(m.api.edit.count.peek()).toBe(0);
    expect(m.api.edit.outcome.peek()?.text).toBe('1 change applied.');
    expect(m.inspector.refresh).toHaveBeenCalledTimes(1);
    m.dispose();
  });

  it('a lost reply asks the review with the operation of the lost call', async () => {
    const m = setup();
    stageA(m);
    m.trpc.redisTabs.applyPlan.mutate.mockRejectedValueOnce(lostReply());
    m.trpc.redisTabs.prepareApply.mutate.mockResolvedValueOnce({
      ...REVIEW,
      firstCallRefused: true
    } as typeof REVIEW);
    await m.api.edit.apply();
    const first = m.trpc.redisTabs.applyPlan.mutate.mock.calls[0]?.[0];
    expect(m.trpc.redisTabs.prepareApply.mutate).toHaveBeenCalledWith({
      tabId: 'tab-1',
      plan: first?.plan,
      refusedOperationId: first?.operationId
    });
    // The refused call wrote nothing, so the confirm's token sends it once more.
    expect(m.trpc.redisTabs.applyPlan.mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ writeReviewToken: 'tok-1' })
    );
    expect(m.api.edit.outcome.peek()?.tone).toBe('success');
    m.dispose();
  });

  it('a conflict shows the new values, and Keep my changes rebases on the read on view', async () => {
    const m = setup();
    stageA(m);
    m.trpc.redisTabs.applyPlan.mutate.mockResolvedValueOnce({
      state: 'conflict',
      message: 'Another client changed this key. Nothing was written.'
    });
    // The read after the conflict shows another client's value of `a`.
    m.setNextRead(hashRead(KEY, { a: '5', b: '2' }));
    await m.api.edit.apply();
    expect(m.api.edit.stale.peek()).toBe('conflict');
    expect(m.api.edit.lines.peek().map((line) => line.text)).toEqual([
      'Set field "a" to "9" (now "5")'
    ]);
    expect(m.api.edit.canKeep.peek()).toBe(true);
    expect(m.api.edit.keepMine()).toBeNull();
    expect(m.api.edit.stale.peek()).toBeNull();
    expect([...(m.api.edit.draft.peek()?.changes.values() ?? [])]).toEqual([
      {
        kind: 'hash-set',
        field: base64OfText('a'),
        before: base64OfText('5'),
        after: base64OfText('9')
      }
    ]);
    expect(m.api.edit.outcome.peek()?.text).toBe(
      'Your changes now apply to the new values. Apply writes over 1 value another client changed.'
    );
    m.dispose();
  });

  it('Keep my changes waits while the key on view is not read', async () => {
    const m = setup();
    stageA(m);
    m.trpc.redisTabs.applyPlan.mutate.mockResolvedValueOnce({
      state: 'conflict',
      message: 'Another client changed this key.'
    });
    m.setNextRead({ ...hashRead(KEY), phase: 'reading' } as RedisInspectorState);
    await m.api.edit.apply();
    expect(m.api.edit.stale.peek()).toBe('conflict');
    expect(m.api.edit.canKeep.peek()).toBe(false);
    m.dispose();
  });

  it('Check them reads the staged parts on the browse connection and makes the draft usable', async () => {
    const m = setup();
    stageA(m);
    m.api.edit.noteRefresh({ recheck: true });
    m.api.edit.noteRead(false, true);
    expect(m.api.edit.unchecked.peek()).toBe(true);
    await m.api.edit.checkParts();
    expect(m.trpc.redisInspector.checkParts.mutate).toHaveBeenCalledWith({
      connectionId: 'rd1',
      database: 3,
      plan: expect.objectContaining({ key: KEY })
    });
    expect(m.api.edit.stale.peek()).toBeNull();
    expect(m.api.edit.count.peek()).toBe(1);
    m.dispose();
  });

  it("removing the last fields says that Apply deletes the key, from the read's size", () => {
    const m = setup();
    m.api.rowEdit.open('delete', 0);
    expect(m.api.edit.lastPart.peek()).toBeNull();
    m.api.rowEdit.open('delete', 1);
    expect(m.api.edit.lastPart.peek()).toMatch(/deletes the key/);
    m.dispose();
  });

  it('an unknown outcome opens the read draft of the key in a new console', async () => {
    const m = setup();
    stageA(m);
    m.trpc.redisTabs.applyPlan.mutate.mockResolvedValueOnce({
      state: 'unknown',
      message: 'The server did not reply.'
    });
    await m.api.edit.apply();
    expect(m.api.edit.stale.peek()).toBe('unknown');
    m.api.edit.checkKeys();
    await settle();
    expect(m.trpc.redisTabs.openConsole.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: 'rd1',
        database: 3,
        title: 'Check user:1',
        text: expect.stringContaining('user:1')
      })
    );
    m.dispose();
  });
});

describe("the key on view and the tab's write", () => {
  it('refuses an edit by the tab write the read said', () => {
    const readOnly = setup({ state: hashRead(KEY, undefined, 'read-only') });
    expect(readOnly.api.refusal.peek()).toBe(READ_ONLY_EDIT_TEXT);
    expect(cellEditOf(readOnly).start(0, 'c1')).toBe(READ_ONLY_EDIT_TEXT);
    // The draft takes no change of a key it may not write.
    expect(
      readOnly.api.edit.stage({
        kind: 'hash-set',
        field: base64OfText('a'),
        before: base64OfText('1'),
        after: base64OfText('9')
      })
    ).toBe('Wait until the key is read.');
    readOnly.dispose();
    const unknown = setup({ state: hashRead(KEY, undefined, 'unknown') });
    expect(unknown.api.refusal.peek()).toBe(UNKNOWN_WRITE_EDIT_TEXT);
    unknown.dispose();
    const allowed = setup();
    expect(allowed.api.refusal.peek()).toBeNull();
    allowed.dispose();
  });

  it('New Key may write when the route says so; a failed read leaves it off', async () => {
    const allowed = setup({ write: 'allowed' });
    await settle();
    expect(allowed.api.write.peek()).toBe('allowed');
    allowed.dispose();
    const failed = setup({ write: new Error('no route') });
    await settle();
    expect(failed.api.write.peek()).toBe('unknown');
    expect(failed.trpc.redisInspector.write.query).toHaveBeenCalledWith({ connectionId: 'rd1' });
    failed.dispose();
  });
});

describe('Copy draft', () => {
  it('copies the plan as commands and says so', async () => {
    const m = setup();
    stageA(m);
    m.api.edit.copyDraft();
    await settle();
    expect(m.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining('HSET'));
    expect(m.toast.success).toHaveBeenCalledWith('Copied to clipboard');
    m.dispose();
  });

  it('says when the clipboard refused the copy', async () => {
    const m = setup();
    stageA(m);
    m.clipboard.writeText.mockRejectedValueOnce(new Error('denied'));
    m.api.edit.copyDraft();
    await settle();
    expect(m.toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');
    expect(m.toast.success).not.toHaveBeenCalled();
    m.dispose();
  });
});

describe('the pending-edits guard', () => {
  it('registers the draft with the window and asks it before an action', async () => {
    const m = setup({ guard: false });
    stageA(m);
    const owner = m.register.mock.calls[0]?.[1];
    expect(m.register.mock.calls[0]?.[0]).toBe('tab-1');
    expect(owner?.count()).toBe(1);
    expect(owner?.busy()).toBe(false);
    expect(await m.api.guard('Closing the tab')).toBe(false);
    expect(m.guard).toHaveBeenCalledWith('tab-1', expect.anything(), 'Closing the tab');
    owner?.discard();
    expect(m.api.edit.count.peek()).toBe(0);
    m.dispose();
  });

  it('with no command owner, nothing is guarded', async () => {
    const m = setup();
    expect(await m.api.guard('Closing the tab')).toBe(true);
    m.dispose();
  });
});

describe("the key actions on the tab's route", () => {
  it('Persist on a write-protected profile confirms, then sends the review token', async () => {
    const m = setup();
    m.trpc.redisTabs.applyPlan.mutate.mockRejectedValueOnce(reviewRequired());
    expect(await m.api.keyWrites.persist()).toBe(true);
    expect(m.trpc.redisTabs.prepareApply.mutate).toHaveBeenCalledWith({
      tabId: 'tab-1',
      plan: { key: KEY, expect: 'hash', type: 'persist' }
    });
    expect(m.trpc.redisTabs.applyPlan.mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabId: 'tab-1', writeReviewToken: 'tok-1' })
    );
    // The key on view reads again after its own action.
    expect(m.inspector.refresh).toHaveBeenCalledTimes(1);
    m.dispose();
  });

  it('a key action on a key that is no longer on view reads nothing again', async () => {
    const m = setup();
    let answer: (value: { state: string; message: string }) => void = () => {};
    m.trpc.redisTabs.applyPlan.mutate.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    const done = m.api.keyWrites.persist();
    await settle();
    m.inspector.state.set(hashRead(OTHER));
    answer({ state: 'committed', message: 'The TTL was removed.' });
    expect(await done).toBe(true);
    expect(m.inspector.refresh).not.toHaveBeenCalled();
    expect(m.inspector.state.peek()?.base64).toBe(OTHER);
    m.dispose();
  });

  it('a failed key action says so in a toast', async () => {
    const m = setup();
    m.trpc.redisTabs.applyPlan.mutate.mockRejectedValueOnce(new Error('connection reset'));
    expect(await m.api.keyWrites.persist()).toBe(false);
    expect(m.toast.error).toHaveBeenCalledWith(
      'Failed to remove the TTL',
      expect.objectContaining({ detail: expect.stringContaining('connection reset') })
    );
    m.dispose();
  });

  it('New Key adds the key to the list and opens it', async () => {
    const m = setup();
    const key = base64OfText('fresh');
    expect(await m.api.keyWrites.create(key, { kind: 'string', value: base64OfText('v') })).toBe(
      null
    );
    expect(m.list.add).toHaveBeenCalledWith(key, 'string');
    expect(m.toast.success).toHaveBeenCalledWith('Done.');
    m.dispose();
  });

  it('a key whose read failed and whose type is unknown takes no key action', async () => {
    const m = setup({
      state: { base64: KEY, phase: 'done', goTo: false, error: 'network down' }
    });
    expect(await m.api.keyWrites.setTtl('60')).toBe('Wait until the key is read.');
    expect(m.trpc.redisTabs.applyPlan.mutate).not.toHaveBeenCalled();
    m.dispose();
  });
});

describe("the bulk actions on the tab's write", () => {
  it('refuse by the tab write, in its words', async () => {
    const readOnly = setup({ write: 'read-only' });
    await settle();
    await readOnly.api.bulk.deleteSelected();
    expect(readOnly.toast.error).toHaveBeenCalledWith(READ_ONLY_EDIT_TEXT);
    readOnly.dispose();
    const unknown = setup({ write: new Error('no route') });
    await settle();
    await unknown.api.bulk.deleteSelected();
    expect(unknown.toast.error).toHaveBeenCalledWith(UNKNOWN_WRITE_EDIT_TEXT);
    expect(unknown.trpc.redisBulk.prepare.mutate).not.toHaveBeenCalled();
    unknown.dispose();
  });

  it('a delete reviews and runs on the tab, then takes the keys out and clears the inspector', async () => {
    const m = setup();
    await settle();
    await m.api.bulk.deleteSelected();
    const prepared = m.trpc.redisBulk.prepare.mutate.mock.calls[0]?.[0] as unknown as {
      tabId: string;
      action: unknown;
      operationId: string;
    };
    expect(prepared).toMatchObject({
      tabId: 'tab-1',
      action: { kind: 'delete', keys: [KEY, OTHER] }
    });
    expect(m.trpc.redisBulk.run.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ tabId: 'tab-1', writeReviewToken: 'bulk-token' })
    );
    expect(m.bulkList.removeKeys).toHaveBeenCalledWith([KEY, OTHER]);
    // The key on view went, and it held no draft.
    expect(m.inspector.clear).toHaveBeenCalledTimes(1);
    expect(m.inspector.state.peek()).toBeNull();
    m.dispose();
  });

  it('a delete of the key on view keeps its draft and reads it again, so the draft turns stale', async () => {
    const m = setup();
    await settle();
    stageA(m);
    await m.api.bulk.deleteSelected();
    expect(m.inspector.clear).not.toHaveBeenCalled();
    expect(m.inspector.refresh).toHaveBeenCalledTimes(1);
    expect(m.api.edit.count.peek()).toBe(1);
    m.dispose();
  });

  it('a delete of other keys leaves the inspector as it is', async () => {
    const m = setup();
    await settle();
    m.bulkList.selected.mockReturnValue([OTHER]);
    await m.api.bulk.deleteSelected();
    expect(m.bulkList.removeKeys).toHaveBeenCalledWith([OTHER]);
    expect(m.inspector.clear).not.toHaveBeenCalled();
    expect(m.inspector.state.peek()?.base64).toBe(KEY);
    m.dispose();
  });

  it("Set TTL forgets the keys' facts and reads the inspector's key again", async () => {
    const m = setup();
    await settle();
    expect(await m.api.bulk.setTtlSelected('60', 'seconds')).toBeNull();
    expect(m.bulkList.refreshFacts).toHaveBeenCalledWith([KEY, OTHER]);
    expect(m.inspector.refresh).toHaveBeenCalledTimes(1);
    m.bulkList.selected.mockReturnValue([OTHER]);
    expect(await m.api.bulk.setTtlSelected('60', 'seconds')).toBeNull();
    expect(m.bulkList.refreshFacts).toHaveBeenLastCalledWith([OTHER]);
    expect(m.inspector.refresh).toHaveBeenCalledTimes(1);
    m.dispose();
  });

  it('a pattern run that ends whole scans again; Stop cancels a run on the tab', async () => {
    const m = setup();
    await settle();
    m.trpc.redisBulk.prepare.mutate.mockResolvedValueOnce({
      token: 'bulk-token',
      expiresAt: 0,
      kind: 'pattern',
      keys: 3,
      counted: 'all',
      sample: [KEY],
      reasons: ['bulk-delete'],
      reasonLabels: [],
      writeProtected: false,
      connectionName: 'Sessions',
      database: '0'
    });
    m.trpc.redisBulk.run.mutate.mockResolvedValueOnce({
      kind: 'pattern',
      done: 3,
      gone: 0,
      failed: 0,
      reached: 3,
      ended: 'complete',
      failedKeys: []
    });
    await m.api.bulk.deletePattern();
    expect(m.bulkList.rescan).toHaveBeenCalledTimes(1);
    // A run Stop ends: its operation is cancelled.
    let finish: (value: unknown) => void = () => {};
    m.trpc.redisBulk.run.mutate.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }) as never
    );
    const run = m.api.bulk.deleteSelected();
    await settle();
    const sent = m.trpc.redisBulk.run.mutate.mock.calls.at(-1)?.[0] as unknown as
      | { operationId: string }
      | undefined;
    const operationId = sent?.operationId;
    expect(operationId).toMatch(/^[0-9a-f-]{36}$/);
    m.api.bulk.stop();
    expect(m.trpc.operations.cancelTask.mutate).toHaveBeenCalledWith({ operationId });
    finish({
      kind: 'delete',
      done: 0,
      gone: 0,
      failed: 0,
      reached: 0,
      ended: 'stopped',
      failedKeys: []
    });
    await run;
    m.dispose();
  });
});

describe('Stage edits off', () => {
  it('an edit in a cell writes at once on the tab', async () => {
    const m = setup({ stages: false });
    expect(cellEditOf(m).commit?.peek()).toBe('Save');
    stageA(m);
    await settle();
    expect(m.trpc.redisTabs.applyPlan.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ tabId: 'tab-1', plan: expect.objectContaining({ key: KEY }) })
    );
    expect(m.api.edit.count.peek()).toBe(0);
    m.dispose();
  });

  it('a delete asks first, and a no writes nothing', async () => {
    const m = setup({ stages: false });
    m.confirm.ask.mockResolvedValueOnce(false);
    m.api.rowEdit.open('delete', 0);
    await settle();
    expect(m.confirm.ask).toHaveBeenCalledTimes(1);
    expect(m.trpc.redisTabs.applyPlan.mutate).not.toHaveBeenCalled();
    expect(m.api.edit.count.peek()).toBe(0);
    m.dispose();
  });
});
