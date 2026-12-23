/**
 * Controller tests for the snippets modal. The confirm dialog is `deps.confirm` and the code
 * formatter is `deps.formatter`.
 *
 * The splitter comes from the bridge; `isLoading` and the snippet list are the olas
 * `snippets.getAll` read, fed here via `snippetsQuery.setData`, and every write invalidates that
 * query.
 *
 * Autosave timing: the write fires `AUTOSAVE_DEBOUNCE_MS` after the form settles, so an autosave
 * assertion needs `advanceTimersByTimeAsync(900)`.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { snippetsQuery } from '@renderer/data/queries/snippets';
import { snippetsModalController } from '@renderer/features/modals/query/snippetsModal/snippetsModal.controller';
import type { Snippet } from '@renderer/features/modals/query/snippetsModal/snippetsModal.types';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

const SNIPPETS = [
  {
    id: 's1',
    name: 'Find All',
    description: 'Find all',
    code: 'db.find()',
    order: 0,
    isDefaultQuery: true
  },
  {
    id: 's2',
    name: 'Insert',
    description: 'Insert one',
    code: 'db.insert()',
    order: 1,
    isDefaultQuery: false
  },
  {
    id: 's3',
    name: 'Update',
    description: 'Update',
    code: 'db.update()',
    order: 2,
    isDefaultQuery: false
  }
] as unknown as Snippet[];

type Call = { procedure: string; input: unknown };

function makeDeps(opts?: {
  confirmed?: boolean;
  /** Default is identity; a rejecting one stands in for unparseable code. */
  format?: (code: string) => Promise<string>;
  fail?: unknown;
}) {
  const calls: Call[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const confirm = { ask: vi.fn(async (_options: unknown) => opts?.confirmed ?? true) };
  const formatter = {
    format: vi.fn(async (code: string) => (opts?.format ? await opts.format(code) : code))
  };

  const record = (procedure: string, result?: unknown) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input });
      if (opts?.fail !== undefined) throw opts.fail;
      return result ?? { success: true };
    }
  });

  const deps = {
    trpc: {
      snippets: {
        // The olas `createQuery(ctx, snippetsQuery)` fetcher fires at construction; it resolves to the
        // module holder `make` sets (then `setData` patches for the synchronous read below).
        getAll: { query: vi.fn(async () => snippetsHolder) },
        add: record('add', {
          id: 's4',
          name: 'New Snippet',
          description: '',
          code: "db.collection('{{collectionName}}').find({})",
          order: 3,
          isDefaultQuery: false
        }),
        update: record('update'),
        remove: record('remove'),
        reorder: record('reorder'),
        resetToDefaults: record('resetToDefaults')
      }
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    confirm,
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog: {} as never,
    formatter,
    log,
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, calls, toast, confirm, formatter };
}

/** Read by the olas fetcher; `make` sets it so a construction (or invalidate) refetch agrees. */
let snippetsHolder: Snippet[] = SNIPPETS;
/** The write path's `snippetsQuery.invalidate()`. */
let invalidateSnippets: MockInstance;

beforeEach(() => {
  snippetsHolder = SNIPPETS;
  invalidateSnippets = vi
    .spyOn(snippetsQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
});

afterEach(() => {
  invalidateSnippets.mockRestore();
});

function make(deps: Record<string, unknown>, snippets: Snippet[] = SNIPPETS) {
  snippetsHolder = snippets;
  const c = createTestController(snippetsModalController, {
    deps: deps as never,
    props: {}
  });
  // The olas `snippets.getAll` read, patched for synchronous reads (the fetcher agrees).
  snippetsQuery.setData(() => snippets);
  return c;
}

const procedures = (calls: Call[]) => calls.map((call) => call.procedure);

describe('snippetsModalController — selection', () => {
  it('starts with nothing selected and an empty form', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.selectedId.value).toBe(null);
    expect(c.api.selectedSnippet.value).toBe(null);
    expect(c.api.editForm.value).toEqual({ name: '', description: '', code: '' });
    c.dispose();
  });

  it('selecting fills the form from the snippet', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    c.api.handleSelect('s2');

    expect(c.api.selectedId.value).toBe('s2');
    expect(c.api.selectedSnippet.value?.name).toBe('Insert');
    expect(c.api.editForm.value).toEqual({
      name: 'Insert',
      description: 'Insert one',
      code: 'db.insert()'
    });
    c.dispose();
  });

  it('ignores an id that is not in the list', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('nope');
    expect(c.api.selectedId.value).toBe(null);
    c.dispose();
  });

  it('pretty-prints the selected code for display, without saving it', async () => {
    const { deps, calls, formatter } = makeDeps({ format: async () => 'db.find();\n' });
    const c = make(deps);

    c.api.handleSelect('s1');
    await Promise.resolve();
    await Promise.resolve();

    expect(formatter.format).toHaveBeenCalledWith('db.find()');
    expect(c.api.editForm.value.code).toBe('db.find();\n');
    expect(calls).toEqual([]);
    c.dispose();
  });

  it('drops a late format result if the user has already typed', async () => {
    let release: (value: string) => void = () => {};
    const { deps } = makeDeps({ format: () => new Promise<string>((r) => (release = r)) });
    const c = make(deps);

    c.api.handleSelect('s1');
    c.api.handleUpdateEditForm('code', 'db.findOne()');
    release('db.find();\n');
    await Promise.resolve();
    await Promise.resolve();

    expect(c.api.editForm.value.code).toBe('db.findOne()');
    c.dispose();
  });
});

describe('snippetsModalController — autosave', () => {
  it('saves the edited snippet once the form settles', async () => {
    vi.useFakeTimers();
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s1');

    c.api.handleUpdateEditForm('name', 'Changed');
    expect(calls).toEqual([]);

    await vi.advanceTimersByTimeAsync(900);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      procedure: 'update',
      input: { id: 's1', name: 'Changed', description: 'Find all', code: 'db.find()' }
    });
    expect(invalidateSnippets).toHaveBeenCalled();
    c.dispose();
    vi.useRealTimers();
  });

  it('coalesces a burst of keystrokes into one write', async () => {
    vi.useFakeTimers();
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s1');

    c.api.handleUpdateEditForm('name', 'C');
    await vi.advanceTimersByTimeAsync(300);
    c.api.handleUpdateEditForm('name', 'Ch');
    await vi.advanceTimersByTimeAsync(300);
    c.api.handleUpdateEditForm('name', 'Cha');
    await vi.advanceTimersByTimeAsync(900);

    expect(procedures(calls)).toEqual(['update']);
    expect((calls[0]!.input as { name: string }).name).toBe('Cha');
    c.dispose();
    vi.useRealTimers();
  });

  it('does not save when nothing was typed', async () => {
    vi.useFakeTimers();
    const { deps, calls } = makeDeps();
    const c = make(deps);

    c.api.handleSelect('s1');
    await vi.advanceTimersByTimeAsync(900);

    expect(calls).toEqual([]);
    c.dispose();
    vi.useRealTimers();
  });

  it('parks the edit while the name or the code is blank', async () => {
    vi.useFakeTimers();
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s1');

    c.api.handleUpdateEditForm('name', '   ');
    await vi.advanceTimersByTimeAsync(900);
    expect(calls).toEqual([]);

    c.api.handleUpdateEditForm('name', 'Named again');
    await vi.advanceTimersByTimeAsync(900);
    expect(procedures(calls)).toEqual(['update']);
    c.dispose();
    vi.useRealTimers();
  });

  it('formats before saving and shows what was stored', async () => {
    vi.useFakeTimers();
    const { deps, calls } = makeDeps({ format: async (code) => `${code};` });
    const c = make(deps);
    c.api.handleSelect('s1');

    c.api.handleUpdateEditForm('code', 'db.find({a:1})');
    await vi.advanceTimersByTimeAsync(900);

    expect((calls[0]!.input as { code: string }).code).toBe('db.find({a:1});');
    expect(c.api.editForm.value.code).toBe('db.find({a:1});');
    c.dispose();
    vi.useRealTimers();
  });

  it('saves what the user typed when it cannot be formatted', async () => {
    vi.useFakeTimers();
    const { deps, calls } = makeDeps({
      format: async () => {
        throw new SyntaxError('Unexpected token');
      }
    });
    const c = make(deps);
    c.api.handleSelect('s1');

    c.api.handleUpdateEditForm('code', 'db.find({');
    await vi.advanceTimersByTimeAsync(900);

    expect((calls[0]!.input as { code: string }).code).toBe('db.find({');
    c.dispose();
    vi.useRealTimers();
  });

  it('a formatted write-back does not trigger a second save', async () => {
    vi.useFakeTimers();
    const { deps, calls } = makeDeps({ format: async (code) => `${code};` });
    const c = make(deps);
    c.api.handleSelect('s1');

    c.api.handleUpdateEditForm('code', 'db.find()');
    await vi.advanceTimersByTimeAsync(900);
    await vi.advanceTimersByTimeAsync(2000);

    expect(procedures(calls)).toEqual(['update']);
    c.dispose();
    vi.useRealTimers();
  });

  it('selecting another snippet cancels a pending save', async () => {
    vi.useFakeTimers();
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s1');
    c.api.handleUpdateEditForm('name', 'Half-typed');

    await vi.advanceTimersByTimeAsync(300);
    c.api.handleSelect('s2');
    await vi.advanceTimersByTimeAsync(900);

    expect(calls).toEqual([]);
    expect(c.api.editForm.value.name).toBe('Insert');
    c.dispose();
    vi.useRealTimers();
  });
});

describe('snippetsModalController — list operations', () => {
  it('adds a snippet and selects it', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.handleAdd();

    expect(calls[0]).toEqual({
      procedure: 'add',
      input: {
        name: 'New Snippet',
        description: '',
        code: "db.collection('{{collectionName}}').find({})"
      }
    });
    expect(c.api.selectedId.value).toBe('s4');
    expect(c.api.editForm.value.name).toBe('New Snippet');
    expect(invalidateSnippets).toHaveBeenCalled();
    c.dispose();
  });

  it('removes a snippet, clearing the editor when it was the selected one', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s2');

    await c.api.handleRemove('s2');

    expect(calls[0]).toEqual({ procedure: 'remove', input: 's2' });
    expect(c.api.selectedId.value).toBe(null);
    expect(c.api.editForm.value).toEqual({ name: '', description: '', code: '' });
    c.dispose();
  });

  it('removing another snippet leaves the editor alone', async () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s1');

    await c.api.handleRemove('s3');

    expect(c.api.selectedId.value).toBe('s1');
    expect(c.api.editForm.value.name).toBe('Find All');
    c.dispose();
  });

  it('removing the selected snippet cancels its pending save', async () => {
    vi.useFakeTimers();
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s1');
    c.api.handleUpdateEditForm('name', 'Doomed');

    await c.api.handleRemove('s1');
    await vi.advanceTimersByTimeAsync(900);

    expect(procedures(calls)).toEqual(['remove']);
    c.dispose();
    vi.useRealTimers();
  });

  it('marks a snippet as the default query', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.handleSetDefault('s2');

    expect(calls[0]).toEqual({ procedure: 'update', input: { id: 's2', isDefaultQuery: true } });
    c.dispose();
  });

  it('reorders by moving the dragged id to the drop position', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.handleDragEnd('s3', 's1');

    expect(calls[0]).toEqual({ procedure: 'reorder', input: { ids: ['s3', 's1', 's2'] } });
    c.dispose();
  });

  it('ignores a drop on itself, or on an id that is not listed', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.handleDragEnd('s1', 's1');
    await c.api.handleDragEnd('s1', 'ghost');

    expect(calls).toEqual([]);
    c.dispose();
  });
});

describe('snippetsModalController — restore defaults', () => {
  it('asks first, then resets, clears the editor and says so', async () => {
    const { deps, calls, toast, confirm } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s1');

    await c.api.handleResetToDefaults();

    expect(confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Restore Default Snippets', variant: 'danger' })
    );
    expect(procedures(calls)).toEqual(['resetToDefaults']);
    expect(c.api.selectedId.value).toBe(null);
    expect(c.api.editForm.value).toEqual({ name: '', description: '', code: '' });
    expect(toast.success).toHaveBeenCalledWith('Snippets restored to defaults');
    expect(invalidateSnippets).toHaveBeenCalled();
    c.dispose();
  });

  it('does nothing when the user declines', async () => {
    const { deps, calls, toast } = makeDeps({ confirmed: false });
    const c = make(deps);
    c.api.handleSelect('s1');

    await c.api.handleResetToDefaults();

    expect(calls).toEqual([]);
    expect(c.api.selectedId.value).toBe('s1');
    expect(toast.success).not.toHaveBeenCalled();
    c.dispose();
  });

  it('cancels a pending save before resetting', async () => {
    vi.useFakeTimers();
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s1');
    c.api.handleUpdateEditForm('name', 'About to be wiped');

    await c.api.handleResetToDefaults();
    await vi.advanceTimersByTimeAsync(900);

    expect(procedures(calls)).toEqual(['resetToDefaults']);
    c.dispose();
    vi.useRealTimers();
  });
});

/**
 * Every write must surface its rejection: a failed autosave, add, remove, reorder or restore
 * must not leave the modal looking successful with only a log line behind it. The autosave is
 * the worst case, since the user keeps typing and believes the work is saved.
 */
describe('snippetsModalController — a failed write says so', () => {
  it('toasts the reason, and does not pretend the list changed', async () => {
    const { deps, toast } = makeDeps({ fail: new Error('db is locked') });
    const c = make(deps);

    await c.api.handleSetDefault('s2');

    expect(toast.error).toHaveBeenCalledWith('Failed to set the default query', {
      detail: 'db is locked'
    });
    expect(invalidateSnippets).not.toHaveBeenCalled();
    c.dispose();
  });

  it('names the write that failed, not just "something failed"', async () => {
    const { deps, toast } = makeDeps({ fail: new Error('db is locked') });
    const c = make(deps);

    await c.api.handleAdd();
    await c.api.handleRemove('s1');
    await c.api.handleDragEnd('s1', 's2');

    expect(toast.error.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      'Failed to add snippet',
      'Failed to delete snippet',
      'Failed to reorder snippets'
    ]);
    c.dispose();
  });

  it('a failed add leaves the selection alone', async () => {
    const { deps } = makeDeps({ fail: new Error('db is locked') });
    const c = make(deps);
    c.api.handleSelect('s1');

    await c.api.handleAdd();

    expect(c.api.selectedId.value).toBe('s1');
    c.dispose();
  });

  /**
   * The sidecar refuses to delete the default-query snippet. Clearing the editor pane up front is
   * right for a delete that lands, but a REFUSED one must not look like it worked: the pane would
   * go blank, the row stay in the list, and nothing say why.
   */
  it('puts the selection back when the delete is refused', async () => {
    const { deps, toast } = makeDeps({
      fail: new Error('Cannot remove the default query snippet')
    });
    const c = make(deps);
    c.api.handleSelect('s1');
    const form = c.api.editForm.value;

    await c.api.handleRemove('s1');

    expect(c.api.selectedId.value).toBe('s1');
    expect(c.api.editForm.value).toEqual(form);
    expect(toast.error).toHaveBeenCalledWith('Failed to delete snippet', {
      detail: 'Cannot remove the default query snippet'
    });
    c.dispose();
  });

  it('leaves the pane cleared when the delete lands', async () => {
    const { deps, toast } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s1');

    await c.api.handleRemove('s1');

    expect(c.api.selectedId.value).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
    c.dispose();
  });
});

/**
 * The saved-query credential warning. `shared/query/queryRedaction.ts` redacts the operation log and
 * leaves a snippet alone on purpose, because one that comes back holding `[redacted]` is broken
 * rather than safe.
 *
 * ONCE per snippet is the whole design here, and it is why this lives beside the autosave cases:
 * the save is debounced and fires while the user is still typing, so a warning on every save
 * that holds a credential would toast the same snippet over and over.
 */
describe('snippetsModalController — a snippet that holds a credential', () => {
  const CREDENTIAL = "db.createUser({ user: 'svc', pwd: 'hunter2' })";

  it('warns once the snippet is saved, naming what was kept', async () => {
    vi.useFakeTimers();
    const { deps, toast } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s1');

    c.api.handleUpdateEditForm('code', CREDENTIAL);
    await vi.advanceTimersByTimeAsync(900);

    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(String(toast.warning.mock.calls[0]?.[0])).toContain('saved exactly as you wrote it');
    c.dispose();
    vi.useRealTimers();
  });

  it('says it once, however many times the same snippet is saved', async () => {
    vi.useFakeTimers();
    const { deps, toast, calls } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s1');

    c.api.handleUpdateEditForm('code', CREDENTIAL);
    await vi.advanceTimersByTimeAsync(900);
    c.api.handleUpdateEditForm('name', 'Still has it');
    await vi.advanceTimersByTimeAsync(900);
    c.api.handleUpdateEditForm('name', 'And again');
    await vi.advanceTimersByTimeAsync(900);

    // Three saves, one warning.
    expect(procedures(calls)).toEqual(['update', 'update', 'update']);
    expect(toast.warning).toHaveBeenCalledTimes(1);
    c.dispose();
    vi.useRealTimers();
  });

  it('warns about a second snippet on its own account', async () => {
    vi.useFakeTimers();
    const { deps, toast } = makeDeps();
    const c = make(deps);

    c.api.handleSelect('s1');
    c.api.handleUpdateEditForm('code', CREDENTIAL);
    await vi.advanceTimersByTimeAsync(900);

    c.api.handleSelect('s2');
    c.api.handleUpdateEditForm('code', CREDENTIAL);
    await vi.advanceTimersByTimeAsync(900);

    expect(toast.warning).toHaveBeenCalledTimes(2);
    c.dispose();
    vi.useRealTimers();
  });

  it('says nothing about an ordinary snippet, and saves it just the same', async () => {
    vi.useFakeTimers();
    const { deps, toast, calls } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s1');

    c.api.handleUpdateEditForm('code', "db.orders.find({ status: 'paid' })");
    await vi.advanceTimersByTimeAsync(900);

    expect(procedures(calls)).toEqual(['update']);
    expect(toast.warning).not.toHaveBeenCalled();
    c.dispose();
    vi.useRealTimers();
  });

  /** The text is stored as typed. A warning is not a redaction. */
  it('stores the credential unchanged', async () => {
    vi.useFakeTimers();
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.handleSelect('s1');

    c.api.handleUpdateEditForm('code', CREDENTIAL);
    await vi.advanceTimersByTimeAsync(900);

    expect((calls[0]!.input as { code: string }).code).toBe(CREDENTIAL);
    c.dispose();
    vi.useRealTimers();
  });
});
