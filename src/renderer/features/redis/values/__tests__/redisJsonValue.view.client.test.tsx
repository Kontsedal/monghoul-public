import type { RedisBrowserBridge } from '@renderer/features/redis/browser/redisBrowser.bridge';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { RedisJsonValue } from '@renderer/features/redis/values/redisJsonValue';
import { RedisOtherValue } from '@renderer/features/redis/values/redisOtherValue';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * A JSON key and a key of another type in the inspector: a text with no tree opens on Raw with no
 * tab control and says when it is cut; the path field reads a path and Back reads the whole key;
 * another type says to read it with redis-cli and copies its info command with the key quoted.
 */

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number; estimateSize: (index: number) => number }) => ({
    getVirtualItems: () =>
      Array.from({ length: options.count }, (_, index) => ({
        index,
        key: index,
        size: options.estimateSize(index),
        start: index * 18
      })),
    getTotalSize: () => options.count * 18
  })
}));

afterEach(() => cleanup());

const ROWS = [[{ text: '{"a": 1, "b": [', escape: false }]];

function bridge(cut: boolean) {
  const readInspectorPath = vi.fn();
  const c = {
    inspectorJson: { document: null, rows: ROWS, cut },
    inspectorTab: 'tree',
    inspectorSmall: false,
    setInspectorTab: vi.fn(),
    readInspectorPath
  } as unknown as RedisBrowserBridge;
  return { c, readInspectorPath };
}

const state = (path?: string) =>
  ({
    base64: 'anNvbg==',
    phase: 'done',
    goTo: false,
    answer: 'ok',
    value: { shape: 'reply' },
    ...(path === undefined ? {} : { path })
  }) as unknown as RedisInspectorState;

describe('RedisJsonValue', () => {
  it('a cut text with no tree opens on Raw, with no tab control and the cut note', () => {
    render(<RedisJsonValue c={bridge(true).c} state={state()} />);
    expect(screen.queryByTestId('redis-value-tab-tree')).toBeNull();
    expect(screen.getAllByTestId('redis-value-line').map((line) => line.textContent)).toEqual([
      '{"a": 1, "b": ['
    ]);
    expect(
      screen.getByText('The JSON text is cut at 1 MiB. Read a path for the rest.')
    ).toBeTruthy();
  });

  it('the path field reads a path, and Back reads the whole key again', () => {
    const { c, readInspectorPath } = bridge(false);
    render(<RedisJsonValue c={c} state={state()} />);
    expect(
      screen.queryByText('The JSON text is cut at 1 MiB. Read a path for the rest.')
    ).toBeNull();
    expect(screen.queryByText('Back')).toBeNull();
    // An empty path reads nothing.
    fireEvent.click(screen.getByText('Read'));
    expect(readInspectorPath).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('JSON path'), { target: { value: ' $.b[0] ' } });
    fireEvent.click(screen.getByText('Read'));
    expect(readInspectorPath).toHaveBeenCalledWith('$.b[0]');
    cleanup();
    render(<RedisJsonValue c={c} state={state('$.b[0]')} />);
    expect((screen.getByLabelText('JSON path') as HTMLInputElement).value).toBe('$.b[0]');
    fireEvent.click(screen.getByText('Back'));
    expect(readInspectorPath).toHaveBeenLastCalledWith(null);
  });

  it('Edit Value comes before the path field, so it does not read as an edit at the path', () => {
    const edit = {
      buttons: <button type="button">Edit Value</button>,
      form: null,
      area: null,
      hint: null
    };
    render(<RedisJsonValue c={bridge(false).c} state={state()} edit={edit} />);
    const button = screen.getByRole('button', { name: 'Edit Value' });
    const path = screen.getByLabelText('JSON path');
    expect(button.compareDocumentPosition(path) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('RedisOtherValue', () => {
  it('names the console first, and copies or opens the info command with the key quoted', () => {
    const onCopy = vi.fn();
    const onOpen = vi.fn();
    // `bf:\x00 x`: a byte that is not printable and a space, so the key is quoted.
    const base64 = Buffer.from([0x62, 0x66, 0x3a, 0x00, 0x20, 0x78]).toString('base64');
    render(
      <RedisOtherValue
        base64={base64}
        infoCommand="BF.INFO"
        onCopy={onCopy}
        onOpenInConsole={onOpen}
      />
    );
    expect(
      screen.getByText(
        'Monghoul has no view for this type. Read it in the console or with redis-cli.'
      )
    ).toBeTruthy();
    expect(screen.getByTestId('redis-info-command').textContent).toBe('BF.INFO "bf:\\x00 x"');
    fireEvent.click(screen.getByText('Copy Command'));
    expect(onCopy).toHaveBeenCalledWith('BF.INFO "bf:\\x00 x"');
    expect(onOpen).not.toHaveBeenCalled();
    const open = screen.getByRole('button', { name: 'Open in Console' });
    expect(open.title).toBe('Open the command in a new console tab. It runs nothing.');
    // Copy Command comes first, then Open in Console, in the Tab order.
    expect(
      screen.getByText('Copy Command').compareDocumentPosition(open) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledWith('BF.INFO "bf:\\x00 x"');
  });

  it('a type with no known info command shows the sentence only', () => {
    render(
      <RedisOtherValue
        base64={btoa('k')}
        infoCommand={null}
        onCopy={vi.fn()}
        onOpenInConsole={vi.fn()}
      />
    );
    expect(screen.queryByTestId('redis-info-command')).toBeNull();
    expect(screen.queryByText('Copy Command')).toBeNull();
    expect(screen.queryByText('Open in Console')).toBeNull();
  });
});
