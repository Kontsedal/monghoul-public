import { signal } from '@kontsedal/olas-core';
import type { RedisBrowserBridge } from '@renderer/features/redis/browser/redisBrowser.bridge';
import { RedisFilterBar, RedisFindBar } from '@renderer/features/redis/browser/redisFilterBar';
import { KEY_TAKEN_TEXT } from '@renderer/features/redis/keyActions/redisBrowser.keyWrites';
import {
  forgetKeyNameCopy,
  noteKeyNameCopy
} from '@renderer/features/redis/keyActions/redisKeyClipboard';
import { RedisNewKeyForm } from '@renderer/features/redis/keyActions/redisNewKeyForm';
import { ENTRY_ID_TEXT, SCORE_TEXT } from '@shared/providers/redis/redisChangePlans';
import {
  EMPTY_NAME_TEXT,
  NEW_JSON_TEXT,
  redisPlanText,
  TTL_TEXT
} from '@shared/providers/redis/redisKeyPlans';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The key actions' views: New Key's band and the toolbar's New Key button. Set TTL, Remove TTL and
 * Rename are in the inspector's head, so their cases are in its test. The line after an action is
 * in the band's test.
 */

function keyWrites(over: Record<string, unknown> = {}) {
  return {
    busy: signal(false),
    outcome: signal<{ tone: string; text: string; key: string } | null>(null),
    setTtl: vi.fn(async () => null),
    persist: vi.fn(async () => {}),
    rename: vi.fn(async (): Promise<string | null> => null),
    remove: vi.fn(async () => {}),
    create: vi.fn(async (): Promise<string | null> => null),
    checkKeys: vi.fn(),
    ...over
  };
}
const bridge = (more: Record<string, unknown>) =>
  ({ edit: { busy: signal(false) }, ...more }) as unknown as RedisBrowserBridge;
const titleOf = (id: string) => screen.getByTestId(id).getAttribute('title');
/** The words under a field, by its `aria-describedby`. */
const errorUnder = (field: HTMLElement) =>
  document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent ?? null;

describe("New Key's band", () => {
  it('creates a string with its TTL and closes; a taken name keeps the band with its words', async () => {
    const k = keyWrites();
    const onClose = vi.fn();
    const { unmount } = render(<RedisNewKeyForm c={bridge({ keyWrites: k })} onClose={onClose} />);
    const [key, value, ttl] = screen.getAllByRole('textbox');
    fireEvent.change(key as HTMLElement, { target: { value: 'session:1' } });
    fireEvent.change(value as HTMLElement, { target: { value: 'v' } });
    fireEvent.change(ttl as HTMLElement, { target: { value: '60' } });
    fireEvent.click(screen.getByText('Create'));
    await waitFor(() =>
      expect(k.create).toHaveBeenCalledWith(
        btoa('session:1'),
        { kind: 'string', value: btoa('v') },
        '60'
      )
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    unmount();
    const taken = keyWrites({ create: vi.fn(async () => KEY_TAKEN_TEXT) });
    const kept = vi.fn();
    render(<RedisNewKeyForm c={bridge({ keyWrites: taken })} onClose={kept} />);
    fireEvent.change(screen.getAllByRole('textbox')[0] as HTMLElement, { target: { value: 'k' } });
    fireEvent.click(screen.getByText('Create'));
    const name = screen.getByRole('textbox', { name: 'Key' });
    await waitFor(() => expect(errorUnder(name)).toBe(KEY_TAKEN_TEXT));
    expect(kept).not.toHaveBeenCalled();
  });

  it('a key text with a bad escape and a TTL that is no whole number are refused before the route', () => {
    const k = keyWrites();
    render(<RedisNewKeyForm c={bridge({ keyWrites: k })} onClose={vi.fn()} />);
    const [key, , ttl] = screen.getAllByRole('textbox');
    fireEvent.change(key as HTMLElement, { target: { value: 'a\\q' } });
    fireEvent.click(screen.getByText('Create'));
    expect(errorUnder(key as HTMLElement)).toBe('Write a byte as \\xNN, a backslash as \\\\.');
    fireEvent.change(key as HTMLElement, { target: { value: 'a' } });
    fireEvent.change(ttl as HTMLElement, { target: { value: 'soon' } });
    fireEvent.click(screen.getByText('Create'));
    expect(errorUnder(ttl as HTMLElement)).toBe(TTL_TEXT);
    expect(errorUnder(key as HTMLElement)).toBeNull();
    expect(k.create).not.toHaveBeenCalled();
  });
});

describe("New Key's heading, presets and preview", () => {
  it('has an h2 heading with the database, and the TTL presets', async () => {
    const k = keyWrites();
    render(<RedisNewKeyForm c={bridge({ keyWrites: k, database: 4 })} onClose={vi.fn()} />);
    const heading = screen.getByRole('heading', { name: 'New key in db4' });
    expect(heading.tagName).toBe('H2');
    const presets = screen.getByRole('group', { name: 'Common TTLs' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Key' }), { target: { value: 'k' } });
    fireEvent.click(within(presets).getByRole('button', { name: '7 days' }));
    fireEvent.click(screen.getByText('Create'));
    await waitFor(() => expect(k.create).toHaveBeenCalled());
    // 7 days is 604800 seconds.
    expect(k.create).toHaveBeenCalledWith(btoa('k'), { kind: 'string', value: btoa('') }, '604800');
  });

  it('shows the create plan once the key name is valid, and no preview before', () => {
    render(
      <RedisNewKeyForm c={bridge({ keyWrites: keyWrites(), database: 0 })} onClose={vi.fn()} />
    );
    expect(screen.queryByTestId('redis-new-key-preview')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Key' }), {
      target: { value: 'session:1' }
    });
    const expected = redisPlanText({
      key: btoa('session:1'),
      expect: 'string',
      type: 'create',
      content: { kind: 'string', value: btoa('') }
    });
    expect(screen.getByTestId('redis-new-key-preview').textContent).toBe(`Create sends${expected}`);
    fireEvent.change(screen.getByRole('textbox', { name: 'Key' }), { target: { value: '' } });
    expect(screen.queryByTestId('redis-new-key-preview')).toBeNull();
  });
});

describe("the toolbar's New Key", () => {
  it('opens the band; it is off with its words on a read-only connection', () => {
    const base = {
      database: 0,
      pattern: '*',
      typeFilter: '',
      scanning: false,
      listMode: 'list',
      separator: ':',
      setPattern: vi.fn(),
      setTypeFilter: vi.fn(),
      startScan: vi.fn(),
      stop: vi.fn(),
      exportKeys: vi.fn(),
      setListMode: vi.fn(),
      setSeparator: vi.fn()
    };
    const onNewKey = vi.fn();
    const { unmount } = render(
      <RedisFilterBar c={bridge({ ...base, write: 'allowed' })} onNewKey={onNewKey} />
    );
    fireEvent.click(screen.getByTestId('redis-new-key-button'));
    expect(onNewKey).toHaveBeenCalledTimes(1);
    unmount();
    render(<RedisFilterBar c={bridge({ ...base, write: 'read-only' })} onNewKey={onNewKey} />);
    expect(titleOf('redis-new-key-button')).toBe('This connection is read-only.');
    expect((screen.getByTestId('redis-new-key-button') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("New Key's empty name and server answer", () => {
  it("New key's empty name is refused; after a server answer Create stays on", async () => {
    const k = keyWrites({ create: vi.fn(async () => KEY_TAKEN_TEXT) });
    render(<RedisNewKeyForm c={bridge({ keyWrites: k, database: 0 })} onClose={vi.fn()} />);
    expect(screen.getByText('New key in db0')).toBeTruthy();
    fireEvent.click(screen.getByText('Create'));
    const name = screen.getByRole('textbox', { name: 'Key' });
    expect(errorUnder(name)).toBe(EMPTY_NAME_TEXT);
    fireEvent.change(name, { target: { value: 'k' } });
    fireEvent.click(screen.getByText('Create'));
    await waitFor(() => expect(errorUnder(name)).toBe(KEY_TAKEN_TEXT));
    expect((screen.getByText('Create') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("New Key's refusals and Escape", () => {
  /** Picks a type in the band's Type select. */
  const pickType = (label: string) => {
    fireEvent.click(screen.getByRole('combobox', { name: 'Type' }));
    fireEvent.click(screen.getByRole('option', { name: label }));
  };

  it("each refusal shows under its own field, which takes the focus; the route's words at the end", async () => {
    const k = keyWrites({ create: vi.fn(async () => 'NOPERM this user has no permissions') });
    render(<RedisNewKeyForm c={bridge({ keyWrites: k, database: 0 })} onClose={vi.fn()} />);
    const name = screen.getByRole('textbox', { name: 'Key' });
    fireEvent.change(name, { target: { value: 'k' } });
    pickType('JSON');
    const json = screen.getByRole('textbox', { name: 'JSON' });
    fireEvent.change(json, { target: { value: '{' } });
    fireEvent.click(screen.getByText('Create'));
    expect(errorUnder(json)).toBe(NEW_JSON_TEXT);
    await waitFor(() => expect(document.activeElement).toBe(json));
    expect(screen.queryByRole('alert')).toBeNull();
    pickType('Sorted set');
    fireEvent.change(screen.getByRole('textbox', { name: 'Score' }), { target: { value: 'x' } });
    fireEvent.click(screen.getByText('Create'));
    expect(errorUnder(screen.getByRole('textbox', { name: 'Score' }))).toBe(SCORE_TEXT);
    pickType('Stream');
    fireEvent.change(screen.getByRole('textbox', { name: 'Entry ID' }), {
      target: { value: '0-0' }
    });
    fireEvent.click(screen.getByText('Create'));
    expect(errorUnder(screen.getByRole('textbox', { name: 'Entry ID' }))).toBe(ENTRY_ID_TEXT);
    pickType('String');
    fireEvent.click(screen.getByText('Create'));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('NOPERM this user has no permissions')
    );
    expect(errorUnder(name)).toBeNull();
  });

  it('Escape on the Type and the unit selects closes the band; a close gives the focus to New Key', () => {
    const onClose = vi.fn();
    const { unmount } = render(
      <div data-testid="redis-key-browser">
        <button type="button" data-testid="redis-new-key-button">
          New Key
        </button>
        <RedisNewKeyForm c={bridge({ keyWrites: keyWrites(), database: 0 })} onClose={onClose} />
      </div>
    );
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Type' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByTestId('redis-new-key-button'));
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'TTL (optional) unit' }), {
      key: 'Escape'
    });
    expect(onClose).toHaveBeenCalledTimes(2);
    // Escape on an open list closes the list only.
    const unit = screen.getByRole('combobox', { name: 'TTL (optional) unit' });
    fireEvent.click(unit);
    fireEvent.keyDown(unit, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByText('Cancel'));
    expect(onClose).toHaveBeenCalledTimes(3);
    unmount();
  });
});

describe('a paste of a Copy Name writes the display form, any other as typed', () => {
  const paste = (field: HTMLElement, text: string) =>
    fireEvent.paste(field, { clipboardData: { getData: () => text } });
  afterEach(() => forgetKeyNameCopy());

  it("New Key's Key: a Copy Name's raw backslash and line break become escapes for the same bytes", async () => {
    const k = keyWrites();
    render(<RedisNewKeyForm c={bridge({ keyWrites: k, database: 0 })} onClose={vi.fn()} />);
    const key = screen.getByRole('textbox', { name: 'Key' }) as HTMLInputElement;
    // Copy Name wrote the key's raw text, with its bytes.
    noteKeyNameCopy('a\\b\nc', btoa('a\\b\nc'));
    paste(key, 'a\\b\nc');
    expect(key.value).toBe('a\\\\b\\nc');
    fireEvent.change(screen.getAllByRole('textbox')[1] as HTMLElement, { target: { value: 'v' } });
    fireEvent.click(screen.getByText('Create'));
    await waitFor(() =>
      expect(k.create).toHaveBeenCalledWith(
        btoa('a\\b\nc'),
        { kind: 'string', value: btoa('v') },
        undefined
      )
    );
  });

  it('Go to key: a Copy Name goes in at the caret; a field copy and an outside text paste as typed', () => {
    const goToKey = vi.fn();
    render(
      <RedisFindBar
        c={bridge({
          profileName: 'Sessions',
          database: 0,
          readOnly: false,
          goToError: null,
          filterText: '',
          setFilter: vi.fn(),
          goToKey
        })}
      />
    );
    const field = screen.getByTestId('redis-goto-input') as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'pre:' } });
    field.setSelectionRange(4, 4);
    noteKeyNameCopy('x\\y', btoa('x\\y'));
    paste(field, 'x\\y');
    expect(field.value).toBe('pre:x\\\\y');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(goToKey).toHaveBeenCalledWith('pre:x\\\\y');
    // A text from another app with a backslash, such as `a\x00` typed there: the browser's own
    // paste, read as typed (one NUL byte).
    expect(paste(field, 'a\\x00')).toBe(true);
    // The field's own text, copied and pasted back: the copy forgets the Copy Name, so the
    // display form `a\x00` stays one NUL byte and does not turn into `a\\x00`.
    fireEvent.change(field, { target: { value: 'a\\x00' } });
    noteKeyNameCopy('a\\x00', btoa('a\\x00'));
    fireEvent.copy(field);
    expect(paste(field, 'a\\x00')).toBe(true);
    expect(field.value).toBe('a\\x00');
  });
});
