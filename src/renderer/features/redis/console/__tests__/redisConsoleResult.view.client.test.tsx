import { signal } from '@kontsedal/olas-core';
import {
  REDIS_NOT_SAVED_TEXT,
  REDIS_UNAVAILABLE_TEXT,
  type RedisOutcome
} from '@renderer/features/redis/console/redisConsole.result';
import {
  announcement,
  CONSOLE_NOT_RUN_TEXT,
  RedisConsoleResult
} from '@renderer/features/redis/console/redisConsoleResult';
import { CHECK_KEYS_TITLE } from '@renderer/workspace/providers/redis/openRedisCheck';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * A Redis console's result area: each outcome's state, the live region's words, the error panel
 * with its actions, the stop words and the notices with their tone. The reply view is a stand-in;
 * it has its own test.
 */

vi.mock('@renderer/features/redis/console/redisConsoleReadResult', async () => {
  const { createElement } = await import('react');
  return {
    RedisConsoleReadResult: ({ result }: { result: RedisResult }) =>
      createElement('div', { 'data-testid': 'read-result' }, result.command)
  };
});

const result = (patch: Partial<RedisResult> = {}): RedisResult => ({
  version: 1,
  providerId: 'redis',
  operationId: 'op-1',
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-11-01T12:00:00.000Z',
  executionTimeMs: 1,
  connectionTimeMs: 1,
  database: '0',
  command: 'GET',
  commandClass: 'read',
  completeness: { complete: true, reason: 'complete' },
  ...patch
});

const error = (code: string, message: string, prefix?: string) => ({
  code,
  message,
  retryable: false,
  ...(prefix ? { prefix } : {})
});

function consoleApi(
  outcome: RedisOutcome,
  patch: {
    phase?: string;
    refusedLine?: unknown;
    fullscreen?: string | null;
    previous?: boolean;
    canRunAgain?: boolean;
    checkText?: string | null;
  } = {}
) {
  const fullscreen = signal(patch.fullscreen ?? null);
  return {
    phase: signal(patch.phase ?? 'idle'),
    outcome: signal(outcome),
    startedAt: signal(undefined),
    refusedLine: signal(patch.refusedLine ?? null),
    previous: signal(patch.previous ?? false),
    // This window ran the shown command and it is current, unless the case says otherwise.
    canRunAgain: signal(patch.canRunAgain ?? !(patch.previous ?? false)),
    retry: vi.fn(),
    showInEditor: vi.fn(),
    checkText: signal(patch.checkText === undefined ? 'SET k v' : patch.checkText),
    checkKeys: vi.fn(),
    table: {
      grid: {
        fullscreen,
        setFullscreen: vi.fn((mode: string | null) => fullscreen.set(mode)),
        exitWindowFullscreen: vi.fn()
      }
    }
  };
}

const show = (api: ReturnType<typeof consoleApi>) =>
  render(<RedisConsoleResult api={api as never} title="db0 console" tabFullscreenTarget={null} />);

describe('the Redis console result area', () => {
  it('says what the console shows before a run, and for a result it cannot show', () => {
    const { unmount } = show(consoleApi({ kind: 'never' }));
    expect(screen.getByTestId('redis-console-never').textContent).toBe(CONSOLE_NOT_RUN_TEXT);
    unmount();
    const notSaved = show(consoleApi({ kind: 'notSaved', result: result({ rowsWithheld: true }) }));
    expect(screen.getByTestId('redis-console-not-saved').textContent).toBe(REDIS_NOT_SAVED_TEXT);
    expect(screen.getByTestId('result-announcement').textContent).toBe(REDIS_NOT_SAVED_TEXT);
    notSaved.unmount();
    show(consoleApi({ kind: 'unavailable', reason: 'version' }));
    expect(screen.getByText(REDIS_UNAVAILABLE_TEXT)).toBeTruthy();
  });

  it('shows the spinner while a run is on, with Stopping while a Stop is on the wire', () => {
    const { unmount } = show(
      consoleApi({ kind: 'success', result: result() }, { phase: 'running' })
    );
    expect(screen.getByTestId('result-running')).toBeTruthy();
    expect(screen.queryByTestId('read-result')).toBeNull();
    expect(screen.getByTestId('result-announcement').textContent).toBe('Running');
    unmount();
    show(consoleApi({ kind: 'never' }, { phase: 'stopping' }));
    expect(screen.getByText('Stopping…')).toBeTruthy();
    expect(screen.getByTestId('result-announcement').textContent).toBe('Stopping');
  });

  it('keeps the last reply while a write review is open, and says no Running', () => {
    show(consoleApi({ kind: 'success', result: result() }, { phase: 'reviewing' }));
    expect(screen.queryByTestId('result-running')).toBeNull();
    expect(screen.getByTestId('read-result')).toBeTruthy();
    expect(screen.getByTestId('result-announcement').textContent).not.toBe('Running');
  });

  it('shows a reply in the read view and says its count', () => {
    show(
      consoleApi({
        kind: 'success',
        result: result({ command: 'HGETALL', reply: { kind: 'map', entries: [] } })
      })
    );
    expect(screen.getByTestId('read-result').textContent).toBe('HGETALL');
    expect(screen.getByTestId('result-announcement').textContent).toBe('0 entries');
  });

  it('shows the stop words and the notices of a stop, with Run again', () => {
    const api = consoleApi({
      kind: 'cancelled',
      result: result({
        status: 'cancelled',
        cancellation: { reason: 'user', confirmation: 'client-disconnected' },
        notices: [{ code: 'may-finish', text: 'The server may have finished the command.' }]
      })
    });
    show(api);
    const words =
      'Command stopped. The server did not confirm the stop. Monghoul closed the connection.';
    expect(screen.getByTestId('redis-console-stopped').textContent).toBe(words);
    expect(screen.getByTestId('result-announcement').textContent).toBe(words);
    expect(screen.getByTestId('redis-notice-may-finish').textContent).toBe(
      'The server may have finished the command.'
    );
    fireEvent.click(screen.getByTestId('redis-stopped-run-again'));
    expect(api.retry).toHaveBeenCalledTimes(1);
  });

  it('a stop of an older text has no Run again', () => {
    show(
      consoleApi(
        {
          kind: 'cancelled',
          result: result({
            status: 'cancelled',
            cancellation: { reason: 'user', confirmation: 'server-confirmed' }
          })
        },
        { previous: true }
      )
    );
    expect(screen.getByTestId('redis-console-stopped')).toBeTruthy();
    expect(screen.queryByTestId('redis-stopped-run-again')).toBeNull();
  });

  it('a stop this window did not run has no Run again, which would run the command at the caret', () => {
    show(
      consoleApi(
        {
          kind: 'cancelled',
          result: result({
            status: 'cancelled',
            cancellation: { reason: 'user', confirmation: 'server-confirmed' }
          })
        },
        { canRunAgain: false }
      )
    );
    expect(screen.getByTestId('redis-console-stopped')).toBeTruthy();
    expect(screen.queryByTestId('redis-stopped-run-again')).toBeNull();
  });

  it("shows the server's error with its prefix, Copy and Retry, and Retry runs it again", () => {
    const outcome = {
      kind: 'error',
      result: result({ status: 'error' }),
      error: error('QUERY_FAILED', 'WRONGTYPE Operation against a key', 'WRONGTYPE')
    } as const;
    const api = consoleApi(outcome);
    show(api);
    const panel = screen.getByTestId('redis-console-error');
    // The console says "command".
    expect(panel.textContent).toContain('Command Error');
    expect(panel.textContent).toContain('WRONGTYPE Operation against a key');
    expect(screen.getByText('WRONGTYPE', { selector: 'code' })).toBeTruthy();
    expect(screen.getByText('Copy')).toBeTruthy();
    expect(screen.getByTestId('result-announcement').textContent).toBe('');
    // Retry is the panel's main action: a bordered button, not a ghost.
    expect(screen.getByTestId('redis-error-retry').className).toContain(
      'border-[var(--color-border-control)]'
    );
    fireEvent.click(screen.getByTestId('redis-error-retry'));
    expect(api.retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('redis-error-show')).toBeNull();
  });

  it('a write whose outcome is unknown says so, with Copy and no Retry', () => {
    show(
      consoleApi({
        kind: 'unknown',
        result: result({ status: 'unknown', commandClass: 'write' }),
        error: error('WRITE_OUTCOME_UNKNOWN', 'Check the keys before you run it again.')
      })
    );
    const panel = screen.getByTestId('redis-console-error');
    expect(panel.textContent).toContain('Write outcome unknown');
    expect(panel.textContent).toContain('Check the keys before you run it again.');
    // The SQL draft's look: no code pill, the warning icon, and the words as prose.
    expect(panel.querySelector('code')).toBeNull();
    expect(panel.querySelector('[data-tone="warning"]')).not.toBeNull();
    expect(screen.getByText('Check the keys before you run it again.').tagName).toBe('P');
    expect(screen.queryByTestId('redis-error-retry')).toBeNull();
  });

  it("reads out a committed write's answer as the server's count", () => {
    show(
      consoleApi({
        kind: 'success',
        result: result({
          command: 'HSET',
          commandClass: 'write',
          writeOutcome: 'committed',
          reply: { kind: 'integer', text: '0' }
        })
      })
    );
    expect(screen.getByTestId('result-announcement').textContent).toBe(
      'Committed. The server answered (integer) 0.'
    );
  });

  it('reads out a partly failed block, and a write with no kept reply', () => {
    const partly = show(
      consoleApi({
        kind: 'success',
        result: result({
          command: 'MULTI',
          commandClass: 'write',
          writeOutcome: 'committed',
          reply: { kind: 'array', items: [] },
          notices: [{ code: 'block-failed', text: 'x' }]
        })
      })
    );
    expect(screen.getByTestId('result-announcement').textContent).toBe(
      'Partly failed. At least one command in the block answered an error.'
    );
    partly.unmount();
    show(
      consoleApi({
        kind: 'success',
        result: result({
          command: 'INCR',
          commandClass: 'write',
          writeOutcome: 'committed',
          reply: undefined
        })
      })
    );
    expect(screen.getByTestId('result-announcement').textContent).toBe(
      'Committed. Monghoul did not keep the reply.'
    );
  });

  it('a write that was never sent says Not sent and offers Retry', () => {
    show(
      consoleApi({
        kind: 'notSent',
        result: result({ status: 'error', commandClass: 'write', writeOutcome: 'not-dispatched' }),
        error: error('CONNECTION_REFUSED', 'connect ECONNREFUSED')
      })
    );
    const panel = screen.getByTestId('redis-console-error');
    expect(panel.textContent).toContain('Not sent');
    expect(panel.textContent).toContain('Nothing was sent to the server.');
    expect(screen.getByTestId('redis-error-retry')).toBeTruthy();
  });

  it('offers no Retry of a write the server may have done, but does of a read', () => {
    for (const kind of ['timeout', 'interrupted', 'connectionLost'] as const) {
      const write = show(
        consoleApi({
          kind,
          result: result({ status: 'error', commandClass: 'write' }),
          error: error('QUERY_TIMEOUT', 'late')
        })
      );
      expect(screen.queryByTestId('redis-error-retry')).toBeNull();
      write.unmount();
      const read = show(
        consoleApi({
          kind,
          result: result({ status: 'error' }),
          error: error('QUERY_TIMEOUT', 'late')
        })
      );
      expect(screen.getByTestId('redis-error-retry')).toBeTruthy();
      read.unmount();
    }
    // A write the server refused with an error reply did nothing: Retry stays.
    show(
      consoleApi({
        kind: 'error',
        result: result({ status: 'error', commandClass: 'write' }),
        error: error('QUERY_FAILED', 'ERR no', 'ERR')
      })
    );
    expect(screen.getByTestId('redis-error-retry')).toBeTruthy();
  });

  it('a refused line offers Show in editor only while its place is known; no pill when interrupted', () => {
    const refused = {
      kind: 'refused',
      result: result({ status: 'error' }),
      error: error('STATEMENT_NOT_SUPPORTED', 'Line 2: This quote is not closed.')
    } as const;
    const known = consoleApi(refused, { refusedLine: { startUtf16: 6, endUtf16: 12 } });
    const { unmount } = show(known);
    expect(screen.getByText('NOT RUN', { selector: 'code' })).toBeTruthy();
    fireEvent.click(screen.getByTestId('redis-error-show'));
    expect(known.showInEditor).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('redis-error-retry')).toBeNull();
    unmount();
    const unknown = show(consoleApi(refused));
    expect(screen.queryByTestId('redis-error-show')).toBeNull();
    unknown.unmount();
    show(
      consoleApi({
        kind: 'interrupted',
        result: result({ status: 'error' }),
        // A message shaped as an error class still gets no pill: it is never parsed.
        error: error('QUERY_INTERRUPTED', 'ReplyError: the app closed while the command ran.')
      })
    );
    expect(screen.getByText('Command interrupted')).toBeTruthy();
    expect(document.querySelector('code')).toBeNull();
    expect(screen.getByText('ReplyError: the app closed while the command ran.')).toBeTruthy();
  });

  it('draws the notices above an error, a warning tone for those that ask for care', () => {
    show(
      consoleApi({
        kind: 'error',
        result: result({
          status: 'error',
          notices: [
            { code: 'count-cut', text: 'COUNT 100000 was cut to 5000' },
            { code: 'not-checked', text: 'The command was not checked.' }
          ]
        }),
        error: error('QUERY_FAILED', 'ERR no', 'ERR')
      })
    );
    const plain = screen.getByTestId('redis-notice-count-cut');
    const warning = screen.getByTestId('redis-notice-not-checked');
    expect(plain.textContent).toBe('COUNT 100000 was cut to 5000');
    const tone = (strip: HTMLElement) => strip.firstElementChild?.getAttribute('style');
    expect(tone(plain)).toContain('--color-foreground-secondary');
    expect(tone(warning)).toContain('--color-warning');
  });

  it('Escape leaves window fullscreen, and a fullscreen state keeps its exit band', () => {
    const api = consoleApi({ kind: 'never' }, { fullscreen: 'window' });
    show(api);
    expect(screen.getByTestId('result-fullscreen-btn')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'a' });
    expect(api.table.grid.exitWindowFullscreen).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(api.table.grid.exitWindowFullscreen).toHaveBeenCalledWith(false);
  });

  it('the live region words of each outcome', () => {
    expect(announcement('idle', { kind: 'never' })).toBe('');
    expect(
      announcement('idle', {
        kind: 'success',
        result: result({ reply: { kind: 'array', items: [{ kind: 'null' }] } })
      })
    ).toBe('1 item');
  });

  it('offers no Retry for a result of an older text', () => {
    show(
      consoleApi(
        {
          kind: 'error',
          result: result({ status: 'error' }),
          error: error('QUERY_FAILED', 'ERR no', 'ERR')
        },
        { previous: true }
      )
    );
    expect(screen.queryByTestId('redis-error-retry')).toBeNull();
  });
});

describe('Check keys', () => {
  it('a write that may have run offers Check keys; a Previous result has it off with its words', () => {
    const unknown = {
      kind: 'unknown',
      result: result({ status: 'unknown', commandClass: 'write' }),
      error: error('WRITE_OUTCOME_UNKNOWN', 'Check the keys before you run it again.')
    } as const;
    const api = consoleApi(unknown);
    const { unmount } = show(api);
    // The button says it opens a tab, with the icon Open in Tab uses.
    const on = screen.getByTestId('redis-error-check');
    expect(on.getAttribute('title')).toBe(CHECK_KEYS_TITLE);
    expect(on.querySelector('svg')).not.toBeNull();
    fireEvent.click(screen.getByTestId('redis-error-check'));
    expect(api.checkKeys).toHaveBeenCalledTimes(1);
    unmount();
    show(consoleApi(unknown, { checkText: null }));
    const off = screen.getByTestId('redis-error-check') as HTMLButtonElement;
    expect(off.disabled).toBe(true);
    expect(off.getAttribute('title')).toBe('The text changed since this command ran.');
  });

  it('a read that failed offers no Check keys', () => {
    show(
      consoleApi({
        kind: 'error',
        result: result({ status: 'error', commandClass: 'read' }),
        error: error('QUERY_FAILED', 'WRONGTYPE Operation against a key')
      })
    );
    expect(screen.queryByTestId('redis-error-check')).toBeNull();
  });
});
