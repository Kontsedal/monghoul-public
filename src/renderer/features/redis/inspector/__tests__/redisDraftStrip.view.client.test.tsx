import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import type { RedisBrowserBridge } from '@renderer/features/redis/browser/redisBrowser.bridge';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { RedisDraftStrip, STALE_WORDS } from '@renderer/features/redis/inspector/redisDraftStrip';
import { RedisEditBar } from '@renderer/features/redis/inspector/redisEditBar';
import {
  CONFLICT_EDIT_TEXT,
  type RedisDraftStale,
  UNCHECKED_TEXT
} from '@renderer/features/redis/inspector/redisInspector.edit';
import { createRedisEditForm } from '@renderer/features/redis/inspector/redisInspector.editForm';
import { base64OfText } from '@renderer/features/redis/inspector/redisInspector.editRules';
import { KEEP_REFRESH_TEXT } from '@renderer/features/redis/inspector/redisInspector.recheck';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The key inspector's draft rows and edit bar: the count, the staged list, Apply's words, a stale
 * draft's words and buttons, and the bar's actions, form, Escape and refusal over the real edit
 * form. The outcome line is the band's.
 */

function edit(over: Record<string, unknown> = {}) {
  return {
    count: signal(2),
    lines: signal([
      {
        id: 'f:a',
        text: 'Set field a to "1"',
        change: 'Set field a to "1"',
        now: '',
        kind: 'change'
      },
      { id: 'f:b', text: 'Delete field b', change: 'Delete field b', now: '', kind: 'delete' }
    ]),
    stale: signal<RedisDraftStale | null>(null),
    canKeep: signal(false),
    busy: signal(false),
    outcome: signal<{ tone: string; text: string } | null>(null),
    lastPart: signal<string | null>(null),
    unchecked: signal(false),
    checking: signal(false),
    checkFailed: signal<string | null>(null),
    checkParts: vi.fn(async () => {}),
    keepMine: vi.fn(() => null),
    stage: vi.fn(() => null),
    unstage: vi.fn(),
    apply: vi.fn(async () => {}),
    copyDraft: vi.fn(),
    discard: vi.fn(),
    discardAndRefresh: vi.fn(),
    checkKeys: vi.fn(),
    ...over
  };
}

const bridge = (more: Record<string, unknown>) => more as unknown as RedisBrowserBridge;

describe('the draft strip', () => {
  it('tags each line Added, Changed or Deleted before its words, and ends it with Undo', () => {
    const e = edit({
      lines: signal([
        { id: 'f:a', text: 'Add field a', change: 'Add field a', now: '', kind: 'add' },
        { id: 'f:b', text: 'Set field b', change: 'Set field b', now: '', kind: 'change' },
        { id: 'f:c', text: 'Delete field c', change: 'Delete field c', now: '', kind: 'delete' }
      ])
    });
    render(<RedisDraftStrip c={bridge({ edit: e })} />);
    const rows = screen.getAllByText('Undo').map((one) => one.parentElement as HTMLElement);
    expect(rows.map((row) => row.textContent)).toEqual([
      'AddedAdd field aUndo',
      'ChangedSet field bUndo',
      'DeletedDelete field cUndo'
    ]);
    expect(screen.queryByText('Remove')).toBeNull();
  });

  it('counts the changes, lists them with Undo, and applies them', () => {
    const e = edit();
    render(<RedisDraftStrip c={bridge({ edit: e })} />);
    // Copy draft is for a stale draft only, as the SQL strip's.
    expect(screen.queryByText('Copy draft')).toBeNull();
    expect(screen.getByTestId('redis-draft-count').textContent).toBe('2 pending changes');
    // The count is in the warning colour, as the SQL strip's.
    expect(screen.getByTestId('redis-draft-count').style.color).toBe('var(--color-warning)');
    expect(screen.getByTestId('redis-draft-count').className).toContain('font-semibold');
    expect(screen.getByTestId('redis-draft-apply').textContent).toBe('Apply 2 changes');
    fireEvent.click(screen.getByLabelText('Undo: Delete field b'));
    expect(e.unstage).toHaveBeenCalledWith('f:b');
    fireEvent.click(screen.getByTestId('redis-draft-apply'));
    expect(e.apply).toHaveBeenCalledTimes(1);
  });

  it("keeps a line's value now whole and cuts only the change before it", () => {
    const long = `Set field "description" to "${'x'.repeat(90)}"`;
    const e = edit({
      count: signal(1),
      lines: signal([
        {
          id: 'f:d',
          text: `${long} (now "theirs")`,
          change: long,
          now: ' (now "theirs")',
          kind: 'change'
        }
      ])
    });
    render(<RedisDraftStrip c={bridge({ edit: e })} />);
    const now = screen.getByText('(now "theirs")', { exact: false, selector: 'span' });
    // The value now does not shrink; only the change before it is cut, and the title has both.
    expect(now.className).toContain('shrink-0');
    expect(now.className).not.toContain('truncate');
    expect(screen.getByText(long).className).toContain('truncate');
    expect(now.parentElement?.getAttribute('title')).toBe(`${long} (now "theirs")`);
  });

  it('a stale draft says why and offers Copy draft and Discard and Refresh, not Apply', () => {
    const e = edit({ stale: signal('changed') });
    render(<RedisDraftStrip c={bridge({ edit: e })} />);
    expect(screen.getByRole('alert').textContent).toBe(STALE_WORDS.changed);
    fireEvent.click(screen.getByText('Copy draft'));
    expect(e.copyDraft).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('redis-draft-apply')).toBeNull();
    fireEvent.click(screen.getByText('Discard and Refresh'));
    expect(e.discardAndRefresh).toHaveBeenCalledTimes(1);
  });

  it('a Refresh that did not show a part says so and offers Check them; a failure says why', () => {
    const e = edit({ stale: signal('refreshed'), unchecked: signal(true) });
    const { unmount } = render(<RedisDraftStrip c={bridge({ edit: e })} />);
    expect(screen.getByTestId('redis-draft-stale').textContent).toBe(UNCHECKED_TEXT);
    fireEvent.click(screen.getByTestId('redis-draft-check-parts'));
    expect(e.checkParts).toHaveBeenCalledTimes(1);
    unmount();
    const failed = edit({
      stale: signal('refreshed'),
      unchecked: signal(true),
      checkFailed: signal('The check failed: timeout')
    });
    render(<RedisDraftStrip c={bridge({ edit: failed })} />);
    expect(screen.getByTestId('redis-draft-check-failed').textContent).toBe(
      'The check failed: timeout'
    );
    expect(screen.getByTestId('redis-draft-check-parts')).not.toBeDisabled();
  });

  it('after a conflict, once the read is done, Keep my changes keeps the draft', () => {
    const e = edit({ stale: signal('conflict') });
    const reading = render(
      <RedisDraftStrip c={bridge({ edit: e, inspector: { phase: 'reading' } })} />
    );
    expect(screen.queryByTestId('redis-draft-keep')).toBeNull();
    // While the read runs, no line says to refresh: the read is coming.
    expect(screen.queryByText(KEEP_REFRESH_TEXT)).toBeNull();
    reading.unmount();
    const ready = edit({ stale: signal('conflict'), canKeep: signal(true) });
    render(
      <RedisDraftStrip c={bridge({ edit: ready, inspector: { phase: 'done', answer: 'ok' } })} />
    );
    const keep = screen.getByTestId('redis-draft-keep');
    expect(keep.getAttribute('title')).toBe(
      'Use the new values as the starting point. Nothing is written until you click Apply.'
    );
    fireEvent.click(keep);
    expect(ready.keepMine).toHaveBeenCalledTimes(1);
  });

  it('a read after the conflict that failed or stopped says to refresh, with no Keep my changes', () => {
    const e = edit({ stale: signal('conflict') });
    render(<RedisDraftStrip c={bridge({ edit: e, inspector: { phase: 'done', answer: 'ok' } })} />);
    expect(screen.queryByTestId('redis-draft-keep')).toBeNull();
    expect(screen.getByTestId('redis-draft-stale').textContent).toBe(KEEP_REFRESH_TEXT);
  });

  it("draws nothing with no change pending: the outcome line is the band's", () => {
    const { container } = render(
      <RedisDraftStrip
        c={bridge({
          edit: edit({
            count: signal(0),
            lines: signal([]),
            outcome: signal({ tone: 'success', text: '2 changes applied.' })
          })
        })}
      />
    );
    expect(container.textContent).toBe('');
    expect(screen.queryByTestId('redis-draft-outcome')).toBeNull();
  });

  it('a draft that removes the last part says Redis deletes the key; a stale one does not', () => {
    const words = 'Apply removes the last field, so Redis deletes the key.';
    const { unmount } = render(
      <RedisDraftStrip c={bridge({ edit: edit({ lastPart: signal(words) }) })} />
    );
    expect(screen.getByTestId('redis-draft-last-part').textContent).toBe(words);
    unmount();
    render(
      <RedisDraftStrip
        c={bridge({ edit: edit({ lastPart: signal(words), stale: signal('conflict') }) })}
      />
    );
    expect(screen.queryByTestId('redis-draft-last-part')).toBeNull();
  });

  it('the rows have no border box of their own; the list closes the band with its line', () => {
    render(<RedisDraftStrip c={bridge({ edit: edit() })} />);
    const strip = screen.getByTestId('redis-draft-strip');
    expect(strip.className).not.toMatch(/\b(rounded|border)\b/);
    expect(screen.getByRole('list', { name: 'Staged changes' }).className).toMatch(/\bborder-b\b/);
  });

  it('a gone and a refreshed draft say why in short words; a conflict has no second line', () => {
    const gone = render(<RedisDraftStrip c={bridge({ edit: edit({ stale: signal('gone') }) })} />);
    expect(screen.getByRole('alert').textContent).toBe(
      'The changes cannot be applied. Copy them or discard them.'
    );
    gone.unmount();
    const refreshed = render(
      <RedisDraftStrip c={bridge({ edit: edit({ stale: signal('refreshed') }) })} />
    );
    expect(screen.getByRole('alert').textContent).toBe(
      'The key was read again after you staged these changes. Copy them or discard them.'
    );
    refreshed.unmount();
    const e = edit({ stale: signal('conflict') });
    render(<RedisDraftStrip c={bridge({ edit: e })} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Copy draft')).toBeTruthy();
    // The Apply read the key again after the conflict: Discard reads nothing more.
    expect(screen.queryByText('Discard and Refresh')).toBeNull();
    fireEvent.click(screen.getByText('Discard'));
    expect(e.discard).toHaveBeenCalledTimes(1);
    expect(e.discardAndRefresh).not.toHaveBeenCalled();
  });
});

const hash = {
  base64: base64OfText('k'),
  phase: 'done',
  goTo: false,
  answer: 'ok',
  type: 'hash'
} as RedisInspectorState;

/**
 * The bar over the real edit form: the toolbar buttons and the row menu open its form. The rows of
 * the table are `a` and `b`.
 */
function editBridge(
  e: ReturnType<typeof edit>,
  {
    state = hash,
    rows = [
      ['a', '1'],
      ['b', '2']
    ],
    names = ['field', 'value'],
    refusal = null
  }: {
    state?: RedisInspectorState;
    rows?: string[][];
    names?: string[];
    refusal?: string | null;
  } = {}
) {
  const payload = signal({
    columns: names.map((name, ordinal) => ({ id: `c${ordinal}`, ordinal, name })),
    rows
  } as never);
  const selection = signal<{ kind: 'rows'; rows: ReadonlySet<number> } | null>(null);
  // The row buttons of the toolbar act on the one row of this set.
  const selected = signal(new Set<number>());
  const def = defineController((ctx) =>
    createRedisEditForm(ctx, {
      state: signal(state),
      payload,
      resultKey: signal(`${state.base64}:${state.type}`),
      selection,
      refusal: signal(refusal),
      draftBusy: e.busy,
      stale: e.stale,
      keyBusy: signal(false),
      stage: e.stage
    })
  );
  const form = createTestController(def, { deps: {} as never, props: undefined as never });
  const c = bridge({
    edit: e,
    inspector: state,
    inspectorTable: { payload, grid: { selection, rowSelection: { selected } } },
    editRefusal: refusal,
    rowEdit: form.api
  });
  return { c, selection, selected, form: form.api };
}

describe('the edit bar', () => {
  it('Add Field opens its form and stages', () => {
    const e = edit({ count: signal(0) });
    render(<RedisEditBar c={editBridge(e).c} />);
    fireEvent.click(screen.getByTestId('redis-edit-add'));
    // An add starts empty, so its form is a row under the toolbar.
    expect(screen.getByTestId('redis-edit-form').getAttribute('data-layout')).toBe('row');
    // Only a stream entry's form adds a field and value pair.
    expect(screen.queryByTestId('redis-edit-add-pair')).toBeNull();
    const [field] = screen.getAllByRole('textbox');
    fireEvent.change(field as HTMLElement, { target: { value: 'c' } });
    fireEvent.click(screen.getByText('Stage'));
    expect(e.stage).toHaveBeenCalledWith({
      kind: 'hash-set',
      field: base64OfText('c'),
      before: null,
      after: base64OfText('')
    });
    expect(screen.queryByTestId('redis-edit-form')).toBeNull();
  });

  it("a row's actions are in the toolbar after the value buttons, and act on the one selected row", () => {
    const e = edit({ count: signal(0) });
    const { c, selected } = editBridge(e);
    render(<RedisEditBar c={c} />);
    const ids = [...screen.getByTestId('redis-edit-bar').querySelectorAll('button')].map((one) =>
      one.getAttribute('data-testid')
    );
    expect(ids).toEqual(['redis-edit-add', 'redis-edit-edit', 'redis-edit-delete']);
    // With no row, or with several, the row actions are off and say why.
    const remove = screen.getByTestId('redis-edit-delete');
    expect(remove).toHaveAttribute('aria-disabled', 'true');
    expect(remove.getAttribute('title')).toBe('Select one row first.');
    fireEvent.click(remove);
    expect(e.stage).not.toHaveBeenCalled();
    act(() => selected.set(new Set([0, 1])));
    expect(screen.getByTestId('redis-edit-edit')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('redis-edit-delete').getAttribute('title')).toBe(
      'Select one row first.'
    );
    // The value button stays on.
    expect(screen.getByTestId('redis-edit-add')).not.toHaveAttribute('aria-disabled');
    // One selected row: Delete Field stages that row.
    act(() => selected.set(new Set([1])));
    const on = screen.getByTestId('redis-edit-delete');
    expect(on).not.toHaveAttribute('aria-disabled');
    fireEvent.click(on);
    expect(e.stage).toHaveBeenCalledWith({
      kind: 'hash-delete',
      field: base64OfText('b'),
      before: base64OfText('2')
    });
  });

  it('Escape closes the form; a refused value shows its words and stages nothing', () => {
    const e = edit({ count: signal(0) });
    render(<RedisEditBar c={editBridge(e).c} />);
    fireEvent.click(screen.getByTestId('redis-edit-add'));
    fireEvent.click(screen.getByText('Stage'));
    expect(screen.getByRole('alert').textContent).toBe('A field needs a name.');
    expect(e.stage).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getAllByRole('textbox')[0] as HTMLElement, { key: 'Escape' });
    expect(screen.queryByTestId('redis-edit-form')).toBeNull();
  });

  it('a stale draft turns every action off; a key with a refusal shows no bar', () => {
    const e = edit({ stale: signal('conflict') });
    const { unmount } = render(<RedisEditBar c={editBridge(e).c} />);
    const add = screen.getByTestId('redis-edit-add');
    // After a conflict the reason names Keep my changes.
    expect(add.getAttribute('title')).toBe(CONFLICT_EDIT_TEXT);
    expect(CONFLICT_EDIT_TEXT).toBe('Use Keep my changes, or copy or discard the changes first.');
    // The off button keeps its focus, and its reason is its description.
    expect(add).not.toBeDisabled();
    expect(add).toHaveAttribute('aria-disabled', 'true');
    expect(add).toHaveAccessibleDescription(CONFLICT_EDIT_TEXT);
    add.focus();
    expect(document.activeElement).toBe(add);
    fireEvent.click(add);
    expect(screen.queryByTestId('redis-edit-form')).toBeNull();
    unmount();
    const none = render(
      <RedisEditBar c={editBridge(e, { refusal: 'This connection is read-only.' }).c} />
    );
    expect(none.container.textContent).toBe('');
  });

  it("a row's one-line form is a row under the toolbar, and Enter stages it", () => {
    const e = edit({ count: signal(0) });
    const zset = { ...hash, type: 'zset' } as RedisInspectorState;
    const { c, form } = editBridge(e, {
      state: zset,
      names: ['member', 'score'],
      rows: [['m', '1']]
    });
    render(<RedisEditBar c={c} />);
    // The menu's Edit Score opens the form of its row.
    act(() => form.open('edit', 0));
    const shown = screen.getByTestId('redis-edit-form');
    expect(shown.getAttribute('data-layout')).toBe('row');
    const field = screen.getByLabelText('Score of m');
    fireEvent.change(field, { target: { value: '2' } });
    fireEvent.submit(shown);
    expect(e.stage).toHaveBeenCalledWith({
      kind: 'zset-set',
      member: base64OfText('m'),
      before: '1',
      after: '2'
    });
    expect(screen.queryByTestId('redis-edit-form')).toBeNull();
  });

  it("Add Entry's Add Field adds a field and a value, and the new field takes the focus", () => {
    const e = edit({ count: signal(0) });
    const stream = { ...hash, type: 'stream' } as RedisInspectorState;
    render(<RedisEditBar c={editBridge(e, { state: stream, names: ['id', 'f'], rows: [] }).c} />);
    fireEvent.click(screen.getByTestId('redis-edit-add'));
    fireEvent.change(screen.getByLabelText('Field'), { target: { value: 'temp' } });
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: '21' } });
    fireEvent.click(screen.getByTestId('redis-edit-add-pair'));
    const second = screen.getByLabelText('Field 2');
    expect(document.activeElement).toBe(second);
    // With a second pair the first is numbered too, and each pair has a line of its own.
    expect(screen.queryByLabelText('Field')).toBeNull();
    const first = screen.getByLabelText('Field 1');
    const line = (input: HTMLElement) => input.closest('div.flex-wrap') as HTMLElement;
    expect(line(first).contains(screen.getByLabelText('Value 1'))).toBe(true);
    expect(line(first).contains(second)).toBe(false);
    expect(line(first).contains(screen.getByLabelText('Entry ID'))).toBe(false);
    expect(line(second).contains(screen.getByLabelText('Value 2'))).toBe(true);
    fireEvent.change(second, { target: { value: 'unit' } });
    fireEvent.change(screen.getByLabelText('Value 2'), { target: { value: 'C' } });
    fireEvent.click(screen.getByText('Stage'));
    expect(e.stage).toHaveBeenCalledWith({
      kind: 'stream-add',
      id: '*',
      fields: [
        [base64OfText('temp'), base64OfText('21')],
        [base64OfText('unit'), base64OfText('C')]
      ]
    });
  });

  it('a delete from the menu that the draft refuses says why under the toolbar', () => {
    const e = edit({
      count: signal(0),
      stage: vi.fn(() => 'Apply or discard the changes of the other key first.')
    });
    const { c, form } = editBridge(e);
    render(<RedisEditBar c={c} />);
    act(() => form.open('delete', 0));
    expect(screen.getByRole('alert').textContent).toBe(
      'Apply or discard the changes of the other key first.'
    );
    expect(screen.queryByTestId('redis-edit-form')).toBeNull();
  });
});

describe('the draft strip: stale outcomes and row forms', () => {
  it("an unknown outcome is stale; the band's outcome row says why", () => {
    render(<RedisDraftStrip c={bridge({ edit: edit({ stale: signal('unknown') }) })} />);
    expect(STALE_WORDS.unknown).toBeUndefined();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('redis-draft-apply')).toBeNull();
    expect(screen.getByTestId('redis-draft-check')).toBeTruthy();
  });

  it('the form of a row closes when another row is selected; an add form stays', () => {
    const { c, selection, form } = editBridge(edit({ count: signal(0) }));
    selection.set({ kind: 'rows', rows: new Set([0]) });
    render(<RedisEditBar c={c} />);
    // Edit Value of row a, as its menu opens it.
    act(() => form.open('edit', 0));
    expect(screen.getByLabelText('Value of a')).toBeTruthy();
    act(() => selection.set({ kind: 'rows', rows: new Set([1]) }));
    expect(screen.queryByTestId('redis-edit-form')).toBeNull();
    fireEvent.click(screen.getByTestId('redis-edit-add'));
    act(() => selection.set({ kind: 'rows', rows: new Set([0]) }));
    expect(screen.getByTestId('redis-edit-form')).toBeTruthy();
  });
});

describe('Check keys', () => {
  it('an unknown outcome offers Check keys; another stale state does not', () => {
    const e = edit({ stale: signal('unknown') });
    const { unmount } = render(<RedisDraftStrip c={bridge({ edit: e })} />);
    fireEvent.click(screen.getByTestId('redis-draft-check'));
    expect(e.checkKeys).toHaveBeenCalledTimes(1);
    unmount();
    render(<RedisDraftStrip c={bridge({ edit: edit({ stale: signal('conflict') }) })} />);
    expect(screen.queryByTestId('redis-draft-check')).toBeNull();
  });
});
