import { signal } from '@kontsedal/olas-core';
import type { RedisBrowserBridge } from '@renderer/features/redis/browser/redisBrowser.bridge';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { RedisInspectorHead } from '@renderer/features/redis/inspector/redisInspectorHead';
import {
  KEY_BUSY_TEXT,
  NO_TTL_TEXT
} from '@renderer/features/redis/keyActions/redisBrowser.keyWrites';
import {
  forgetKeyNameCopy,
  noteKeyNameCopy
} from '@renderer/features/redis/keyActions/redisKeyClipboard';
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';
import { EMPTY_NAME_TEXT, TTL_TEXT } from '@shared/providers/redis/redisKeyPlans';
import { redisPinId } from '@shared/providers/redis/redisNavigation';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The inspector's head: the key's name, the icon buttons and what they call, Refresh that turns
 * into Stop while a read runs, Pin and its reason, the `...` menu with Copy Name as Base64, Rename
 * and Delete, and the fact line in its order. Set TTL opens from the TTL in place of the fact
 * line, and Rename turns the name into a field (the key actions bar's cases).
 */

afterEach(() => cleanup());

const KEY = btoa('session:42');
const FACT: RedisKeyFact = {
  key: KEY,
  state: 'ok',
  type: 'hash',
  pttl: '-1',
  encoding: 'listpack',
  size: { command: 'HLEN', count: '6' },
  memory: '960'
};

function bridge(
  inspector: Partial<RedisInspectorState> = {},
  {
    pinned = false,
    busy = false,
    rename = null,
    persisted = true
  }: { pinned?: boolean; busy?: boolean; rename?: string | null; persisted?: boolean } = {}
) {
  const state = {
    base64: KEY,
    phase: 'done',
    goTo: false,
    answer: 'ok',
    write: 'allowed',
    fact: FACT,
    readAt: 1,
    ...inspector
  } as RedisInspectorState;
  const c = {
    inspector: state,
    database: 0,
    separator: ':',
    connectionId: 'rd1',
    write: 'allowed',
    pinIds: new Set(
      pinned
        ? [
            redisPinId('rd1', {
              version: 1,
              providerId: 'redis',
              kind: 'key',
              database: 0,
              key: { base64: state.base64 }
            })
          ]
        : []
    ),
    refreshInspector: vi.fn(),
    stopInspector: vi.fn(),
    keyActions: { copyName: vi.fn(), copyBase64: vi.fn(), togglePin: vi.fn() },
    edit: { busy: signal(false) },
    keyWrites: {
      busy: signal(busy),
      remove: vi.fn(async () => {}),
      setTtl: vi.fn(async (): Promise<string | null> => null),
      persist: vi.fn(async () => persisted),
      rename: vi.fn(async (): Promise<string | null> => rename)
    }
  } as unknown as RedisBrowserBridge;
  return { c, state };
}

const head = (c: RedisBrowserBridge, state: RedisInspectorState) =>
  render(<RedisInspectorHead c={c} state={state} isActive />);
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
/** Opens the `...` menu with a pointer click. */
const openMenu = () => fireEvent.click(button('More actions'), { detail: 1 });

describe('RedisInspectorHead', () => {
  it('the icons call the bridge with the key on view', () => {
    const { c, state } = bridge();
    head(c, state);
    fireEvent.click(button('Refresh'));
    expect(c.refreshInspector).toHaveBeenCalledOnce();
    fireEvent.click(button('Copy Name'));
    expect(c.keyActions.copyName).toHaveBeenCalledWith(KEY);
    fireEvent.click(button('Pin'));
    expect(c.keyActions.togglePin).toHaveBeenCalledWith(KEY);
    expect(button('Pin').getAttribute('aria-pressed')).toBe('false');
  });

  it('Refresh turns into Stop while a read runs, and into Stop loading during Load more', () => {
    const reading = bridge({ phase: 'reading' });
    const { unmount } = head(reading.c, reading.state);
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    fireEvent.click(button('Stop'));
    expect(reading.c.stopInspector).toHaveBeenCalledOnce();
    expect(reading.c.refreshInspector).not.toHaveBeenCalled();
    unmount();
    const more = bridge({ phase: 'more' });
    head(more.c, more.state);
    expect(button('Stop loading').dataset['testid']).toBe('redis-inspector-refresh');
  });

  it('Pin is off with its reason on a gone key that is not pinned, and pressed when pinned', () => {
    const gone = bridge({ answer: 'gone', fact: { key: KEY, state: 'gone' } });
    const { unmount } = head(gone.c, gone.state);
    expect(button('Pin').disabled).toBe(true);
    expect(button('Pin').title).toBe('This key no longer exists.');
    unmount();
    const pinned = bridge({ answer: 'gone', fact: { key: KEY, state: 'gone' } }, { pinned: true });
    head(pinned.c, pinned.state);
    // A toggle keeps its name: `aria-pressed` says it is on, and the title what a click does.
    expect(screen.queryByRole('button', { name: 'Unpin' })).toBeNull();
    expect(button('Pin').disabled).toBe(false);
    expect(button('Pin').getAttribute('aria-pressed')).toBe('true');
    expect(button('Pin').title).toBe('Unpin');
    fireEvent.click(button('Pin'));
    expect(pinned.c.keyActions.togglePin).toHaveBeenCalledWith(KEY);
  });

  it('the menu copies the name as Base64 and deletes the key, Delete last in its own section', () => {
    const { c, state } = bridge();
    head(c, state);
    expect(button('More actions').getAttribute('aria-expanded')).toBe('false');
    openMenu();
    expect(button('More actions').getAttribute('aria-expanded')).toBe('true');
    const rows = screen.getAllByRole('menuitem').map((row) => row.getAttribute('aria-label'));
    expect(rows).toEqual(['Copy Name as Base64', 'Set TTL…', 'Rename…', 'Delete…']);
    expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual([
      'copy',
      'key',
      'danger'
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy Name as Base64' }));
    expect(c.keyActions.copyBase64).toHaveBeenCalledWith(KEY);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    expect(c.keyWrites.remove).toHaveBeenCalledOnce();
  });

  it('Delete is off with the words of the lock while another change runs', () => {
    const { c, state } = bridge({}, { busy: true });
    head(c, state);
    openMenu();
    const remove = screen.getByRole('menuitem', { name: 'Delete…' });
    expect(remove.getAttribute('aria-disabled')).toBe('true');
    // Rename and Delete each show it, in words of their own.
    expect(screen.getByTestId('menu-reason-rename').textContent).toBe(
      `Rename is off. ${KEY_BUSY_TEXT}`
    );
    expect(screen.getByTestId('menu-reason-delete').textContent).toBe(
      `Delete is off. ${KEY_BUSY_TEXT}`
    );
    fireEvent.click(remove);
    expect(c.keyWrites.remove).not.toHaveBeenCalled();
  });

  it('the TTL and Rename are off with the words of the lock while another change runs', () => {
    const { c, state } = bridge({}, { busy: true });
    head(c, state);
    // A TTL that cannot be set is plain text with the reason, not a dimmed button.
    const ttl = screen.getByTestId('redis-fact-ttl');
    expect(ttl.tagName).toBe('SPAN');
    expect(ttl.title).toBe(KEY_BUSY_TEXT);
    openMenu();
    expect(screen.getByRole('menuitem', { name: 'Rename…' }).getAttribute('aria-disabled')).toBe(
      'true'
    );
  });

  it('a gone key has Rename off with the words of its state', () => {
    const { c, state } = bridge({ answer: 'gone', fact: { key: KEY, state: 'gone' } });
    head(c, state);
    openMenu();
    const rename = screen.getByRole('menuitem', { name: 'Rename…' });
    expect(rename.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(rename);
    expect(screen.queryByTestId('redis-rename-form')).toBeNull();
  });

  it('the fact line shows the chips in order, with no Type, and leaves out a missing one', () => {
    const full = bridge();
    const { unmount } = head(full.c, full.state);
    const line = screen.getByTestId('redis-fact-line');
    expect([...line.children].map((part) => part.textContent)).toEqual([
      'TTL:Set TTL,No TTL',
      'Size:6 fields',
      // The memory says what it is, so two byte counts never stand side by side.
      'Memory:960 bytes in memory',
      'Encoding:listpack'
    ]);
    // The line is not read out as the TTL ticks.
    expect(screen.getByTestId('redis-ttl').closest('[aria-live]')).toBe(line);
    expect(line.getAttribute('aria-live')).toBe('off');
    unmount();
    const { memory: _memory, encoding: _encoding, ...short } = FACT;
    const part = bridge({ fact: short });
    head(part.c, part.state);
    expect(
      [...screen.getByTestId('redis-fact-line').children].map((one) => one.textContent)
    ).toEqual(['TTL:Set TTL,No TTL', 'Size:6 fields']);
  });

  it('no fact line while the key is read, or under an error answer', () => {
    const reading = bridge({ phase: 'reading' });
    const { unmount } = head(reading.c, reading.state);
    expect(screen.queryByTestId('redis-fact-line')).toBeNull();
    unmount();
    const error = bridge({ answer: 'error', words: 'ERR no' });
    head(error.c, error.state);
    expect(screen.queryByTestId('redis-fact-line')).toBeNull();
  });

  it('a binary key takes the binary colour, with its full name in the title', () => {
    const binary = btoa('\xff\x00key');
    const { c, state } = bridge({ base64: binary, fact: { ...FACT, key: binary } });
    head(c, state);
    const name = screen.getByTestId('redis-inspector-name');
    expect(name.style.color).toBe('var(--color-mongo-type-binary)');
    expect(name.title).toBe('\\xff\\x00key');
    expect(name.textContent).toBe(name.title);
  });

  it('holds at a narrow width: the name shrinks and wraps, the icons keep their size', () => {
    const { c, state } = bridge({ base64: btoa('k'.repeat(400)) });
    head(c, state);
    const name = screen.getByTestId('redis-inspector-name');
    // happy-dom computes no layout, so the classes that make the row hold are what is checked.
    expect(name.className).toMatch(/\bmin-w-0\b/);
    expect(name.className).toMatch(/\bbreak-all\b/);
    expect(name.className).toMatch(/\bline-clamp-2\b/);
    expect(button('Refresh').parentElement?.className).toMatch(/\bshrink-0\b/);
    expect(screen.getByTestId('redis-inspector-head').className).toMatch(/\bmin-w-0\b/);
  });
});

describe('Set TTL in place of the fact line', () => {
  const WITH_TTL = { ...FACT, pttl: '5000' };
  const amount = () => screen.getAllByRole('textbox')[0] as HTMLInputElement;
  /** Enter in the field submits the form. */
  const enter = () => fireEvent.submit(screen.getByTestId('redis-ttl-form'));

  it('a click on the TTL opens the form; a TTL that is no whole number or over ten years stays in it', () => {
    const { c, state } = bridge({ fact: WITH_TTL });
    head(c, state);
    const ttl = screen.getByTestId('redis-fact-ttl');
    expect(ttl.title).toBe('Set TTL');
    fireEvent.click(ttl);
    expect(screen.queryByTestId('redis-fact-line')).toBeNull();
    expect(screen.getByTestId('redis-ttl-form')).toBeTruthy();
    for (const text of ['1.5', '400000000']) {
      fireEvent.change(amount(), { target: { value: text } });
      enter();
      expect(screen.getByRole('alert').textContent).toBe(TTL_TEXT);
    }
    expect(c.keyWrites.setTtl).not.toHaveBeenCalled();
    // A new value clears the words.
    fireEvent.change(amount(), { target: { value: '9' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Set TTL sends the seconds and closes; Escape closes; Cancel closes', async () => {
    const { c, state } = bridge({ fact: WITH_TTL });
    head(c, state);
    fireEvent.click(screen.getByTestId('redis-fact-ttl'));
    fireEvent.change(amount(), { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set TTL' }));
    await waitFor(() => expect(c.keyWrites.setTtl).toHaveBeenCalledWith('90'));
    await waitFor(() => expect(screen.queryByTestId('redis-ttl-form')).toBeNull());
    expect(screen.getByTestId('redis-fact-line')).toBeTruthy();
    fireEvent.click(screen.getByTestId('redis-fact-ttl'));
    fireEvent.keyDown(amount(), { key: 'Escape' });
    expect(screen.queryByTestId('redis-ttl-form')).toBeNull();
    fireEvent.click(screen.getByTestId('redis-fact-ttl'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('redis-ttl-form')).toBeNull();
  });

  it('a preset fills the amount and the unit, and Set TTL sends its seconds', async () => {
    const { c, state } = bridge({ fact: WITH_TTL });
    head(c, state);
    fireEvent.click(screen.getByTestId('redis-fact-ttl'));
    expect(screen.getByText('The time starts when you click Set TTL.')).toBeTruthy();
    const presets = within(screen.getByRole('group', { name: 'Common TTLs' }));
    expect(presets.getAllByRole('button').map((one) => one.textContent)).toEqual([
      '5 min',
      '1 hour',
      '1 day',
      '7 days'
    ]);
    fireEvent.click(presets.getByRole('button', { name: '1 hour' }));
    expect(amount().value).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'Set TTL' }));
    await waitFor(() => expect(c.keyWrites.setTtl).toHaveBeenCalledWith('3600'));
  });

  it('a read-only key and a changed key say why the TTL is off; a key too large to read takes it', () => {
    const titleFor = (over: Partial<RedisInspectorState>, read = true) => {
      const { c, state } = bridge({ fact: WITH_TTL, ...over });
      // A key not read whole carries no `write`: the tab's stands in.
      const { write: _write, ...unread } = state;
      const shown = read ? state : unread;
      const { unmount } = render(
        <RedisInspectorHead c={{ ...c, inspector: shown }} state={shown} isActive />
      );
      const ttl = screen.getByTestId('redis-fact-ttl');
      const words = ttl.tagName === 'SPAN' ? ttl.title : null;
      unmount();
      return words;
    };
    expect(titleFor({ write: 'read-only' })).toBe('This connection is read-only.');
    expect(titleFor({ answer: 'too-large' }, false)).toBeNull();
    expect(titleFor({ answer: 'changed', was: 'string' }, false)).toBe(
      'Refresh first. This key changed type.'
    );
  });

  it('Remove TTL is off with its words on a key with no TTL, and removes a TTL', async () => {
    const none = bridge();
    const { unmount } = head(none.c, none.state);
    fireEvent.click(screen.getByTestId('redis-fact-ttl'));
    const off = screen.getByTestId('redis-ttl-remove') as HTMLButtonElement;
    expect(off.disabled).toBe(true);
    expect(off.title).toBe(NO_TTL_TEXT);
    unmount();
    const { c, state } = bridge({ fact: WITH_TTL });
    head(c, state);
    fireEvent.click(screen.getByTestId('redis-fact-ttl'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove TTL' }));
    await waitFor(() => expect(c.keyWrites.persist).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByTestId('redis-ttl-form')).toBeNull());
  });

  it('Escape and Cancel give the focus back to the TTL', () => {
    const { c, state } = bridge({ fact: WITH_TTL });
    head(c, state);
    fireEvent.click(screen.getByTestId('redis-fact-ttl'));
    fireEvent.keyDown(amount(), { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByTestId('redis-fact-ttl'));
    fireEvent.click(screen.getByTestId('redis-fact-ttl'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(screen.getByTestId('redis-fact-ttl'));
  });

  it('the form shows the TTL as read', () => {
    const { c, state } = bridge({ fact: { ...FACT, pttl: '1790000' }, readAt: Date.now() });
    head(c, state);
    fireEvent.click(screen.getByTestId('redis-fact-ttl'));
    expect(screen.getByTestId('redis-ttl-now').textContent).toMatch(/^Now: Expires in 29m \d+s/);
  });

  it('Remove TTL keeps the form when the write did not run', async () => {
    const { c, state } = bridge({ fact: WITH_TTL }, { persisted: false });
    head(c, state);
    fireEvent.click(screen.getByTestId('redis-fact-ttl'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove TTL' }));
    await waitFor(() => expect(c.keyWrites.persist).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(screen.getByTestId('redis-ttl-form')).toBeTruthy();
  });

  it("the TTL button's name is Set TTL with the TTL words", () => {
    const { c, state } = bridge({ fact: { ...FACT, pttl: '1790000' }, readAt: Date.now() });
    head(c, state);
    const ttl = screen.getByTestId('redis-fact-ttl');
    expect(screen.getByRole('button', { name: /^Set TTL, Expires in 29m \d+s$/ })).toBe(ttl);
    expect(ttl.title).toBe('Set TTL');
  });

  it('the form keeps its values while a read runs and ends, and closes when another key comes into view', () => {
    const { c, state } = bridge({ fact: WITH_TTL });
    const { rerender } = head(c, state);
    fireEvent.click(screen.getByTestId('redis-fact-ttl'));
    fireEvent.change(amount(), { target: { value: '90' } });
    const again = (over: Partial<RedisInspectorState>) =>
      rerender(<RedisInspectorHead c={c} state={{ ...state, ...over }} isActive />);
    again({ phase: 'reading' });
    again({ phase: 'done', readAt: 2 });
    expect(amount().value).toBe('90');
    again({ base64: btoa('other'), fact: { ...WITH_TTL, key: btoa('other') } });
    expect(screen.queryByTestId('redis-ttl-form')).toBeNull();
    // A return to the key does not bring the old form back.
    again({});
    expect(screen.queryByTestId('redis-ttl-form')).toBeNull();
  });
});

describe('Rename in place of the name', () => {
  const openRename = () => {
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename…' }));
  };
  const field = () => screen.getByRole('textbox', { name: 'New name' }) as HTMLInputElement;
  const submit = () => fireEvent.submit(screen.getByTestId('redis-rename-form'));
  // The head's Rename icon has the same name, so the form's button is looked up in the form.
  const formRename = () =>
    within(screen.getByTestId('redis-rename-form')).getByRole('button', {
      name: 'Rename'
    }) as HTMLButtonElement;

  it('starts from the name; the same name and an empty name are refused; Escape closes', () => {
    const { c, state } = bridge();
    head(c, state);
    openRename();
    expect(screen.queryByTestId('redis-inspector-name')).toBeNull();
    expect(field().value).toBe('session:42');
    // The name is unchanged: Rename is off, and says why in its title and its description.
    const rename = formRename();
    expect(rename.disabled).toBe(true);
    expect(rename.title).toBe('The new name is the same as the old one.');
    expect(rename).toHaveAccessibleDescription('The new name is the same as the old one.');
    // A submit that gets through anyway is still refused.
    submit();
    expect(screen.getByRole('alert').textContent).toBe('The new name is the same as the old one.');
    expect(c.keyWrites.rename).not.toHaveBeenCalled();
    fireEvent.change(field(), { target: { value: 'session:43' } });
    expect(formRename().disabled).toBe(false);
    expect(formRename().hasAttribute('title')).toBe(false);
    fireEvent.change(field(), { target: { value: '' } });
    submit();
    expect(screen.getByRole('alert').textContent).toBe(EMPTY_NAME_TEXT);
    expect(c.keyWrites.rename).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(screen.queryByTestId('redis-rename-form')).toBeNull();
    expect(screen.getByTestId('redis-inspector-name').textContent).toBe('session:42');
  });

  it("sends the new name's bytes, and the server's words stay in the form", async () => {
    const { c, state } = bridge({}, { rename: 'A key with the new name exists.' });
    head(c, state);
    openRename();
    fireEvent.change(field(), { target: { value: 'n\\x00' } });
    fireEvent.click(formRename());
    await waitFor(() => expect(c.keyWrites.rename).toHaveBeenCalledWith(btoa('n\x00')));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('A key with the new name exists.')
    );
    expect(field().value).toBe('n\\x00');
  });

  it('a pasted Copy Name with a backslash renames to those bytes', async () => {
    const { c, state } = bridge();
    head(c, state);
    openRename();
    field().setSelectionRange(0, field().value.length);
    noteKeyNameCopy('a\\b', btoa('a\\b'));
    fireEvent.paste(field(), { clipboardData: { getData: () => 'a\\b' } });
    forgetKeyNameCopy();
    expect(field().value).toBe('a\\\\b');
    fireEvent.click(formRename());
    await waitFor(() => expect(c.keyWrites.rename).toHaveBeenCalledWith(btoa('a\\b')));
  });

  it('Escape and Cancel give the focus back to More actions', () => {
    const { c, state } = bridge();
    head(c, state);
    openRename();
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(document.activeElement).toBe(button('More actions'));
    openRename();
    fireEvent.click(button('Cancel'));
    expect(document.activeElement).toBe(button('More actions'));
  });
});

describe('the Rename icon button and the head of the name', () => {
  it('opens the rename form', () => {
    const { c, state } = bridge();
    head(c, state);
    fireEvent.click(screen.getByTestId('redis-inspector-rename'));
    expect(screen.getByTestId('redis-rename-form')).toBeTruthy();
    expect(screen.queryByTestId('redis-inspector-name')).toBeNull();
  });

  it('says why it is off while another change runs, and opens nothing', () => {
    const { c, state } = bridge({}, { busy: true });
    head(c, state);
    const rename = screen.getByTestId('redis-inspector-rename');
    expect(rename.title).toBe(`Rename is off. ${KEY_BUSY_TEXT}`);
    fireEvent.click(rename);
    expect(screen.queryByTestId('redis-rename-form')).toBeNull();
  });

  it('is aria-disabled while another change runs, and not otherwise', () => {
    const off = bridge({}, { busy: true });
    const { unmount } = head(off.c, off.state);
    expect(screen.getByTestId('redis-inspector-rename').getAttribute('aria-disabled')).toBe('true');
    unmount();
    const on = bridge();
    head(on.c, on.state);
    expect(screen.getByTestId('redis-inspector-rename').hasAttribute('aria-disabled')).toBe(false);
  });

  it('shows the type badge, and the name as an h2 with the prefix dim', () => {
    const { c, state } = bridge();
    head(c, state);
    const name = screen.getByTestId('redis-inspector-name');
    expect(name.tagName).toBe('H2');
    expect(name.textContent).toBe('session:42');
    expect(name.querySelector('span')?.textContent).toBe('session:');
    expect(screen.getByTitle('hash')).toBeTruthy();
  });

  it('draws no dim part when the separator is empty', () => {
    const { c, state } = bridge();
    (c as unknown as { separator: string }).separator = '';
    head(c, state);
    expect(screen.getByTestId('redis-inspector-name').querySelector('span')).toBeNull();
  });
});

describe('Set TTL in the menu, and a form the key list asks for', () => {
  it('the menu opens the TTL form; the TTL has no underline, which read as a tooltip', () => {
    const { c, state } = bridge({ fact: { ...FACT, pttl: '5000' } });
    head(c, state);
    expect(screen.getByTestId('redis-fact-ttl').className).not.toContain('underline');
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Set TTL…' }));
    expect(screen.getByTestId('redis-ttl-form')).toBeTruthy();
  });

  it("the key list's request opens its form once; Escape gives the focus back to the list", () => {
    const { c, state } = bridge();
    const takeForm = vi.fn();
    const asked = {
      ...c,
      keyForm: { kind: 'rename', key: KEY, seq: 1 },
      keyRequests: { request: vi.fn(), takeForm }
    } as unknown as RedisBrowserBridge;
    render(
      <div data-testid="redis-key-browser">
        <div role="tree" tabIndex={0} aria-label="Keys" />
        <RedisInspectorHead c={asked} state={state} isActive />
      </div>
    );
    expect(screen.getByTestId('redis-rename-form')).toBeTruthy();
    expect(takeForm).toHaveBeenCalledOnce();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'New name' }), { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByRole('tree'));
    // A request for another key opens nothing here.
    cleanup();
    const other = { ...asked, keyForm: { kind: 'ttl', key: btoa('other'), seq: 2 } };
    render(<RedisInspectorHead c={other as RedisBrowserBridge} state={state} isActive />);
    expect(screen.queryByTestId('redis-ttl-form')).toBeNull();
  });
});

describe('the read-only key menu', () => {
  it('Set TTL, Rename and Delete each show their reason', () => {
    const { c, state } = bridge({ write: 'read-only' });
    head(c, { ...state });
    openMenu();
    for (const id of ['ttl', 'rename', 'delete']) {
      expect(screen.getByTestId(`menu-reason-${id}`).textContent).toMatch(
        /is off\. This connection is read-only\.$/
      );
    }
  });
});
