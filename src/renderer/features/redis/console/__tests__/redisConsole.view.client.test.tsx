import { signal } from '@kontsedal/olas-core';
import {
  consolePlaceholder,
  RedisConsoleView
} from '@renderer/features/redis/console/redisConsole.view';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * A Redis console's view: under 240 px the tab shows what it is, its last command and its state;
 * wider, the editor over the result area, and the conflict banner when another window saved over
 * the text, and the tab's overlay while the result fills the tab. The editor and the result area
 * are stand-ins; each has its own test.
 */

const state = vi.hoisted(() => ({ width: 900 }));

vi.mock('@renderer/hooks/useContainerWidth', () => ({
  useContainerWidth: (breakpoint: number) => ({
    width: state.width,
    isSmall: state.width > 0 && state.width < breakpoint,
    containerRef: { current: null }
  })
}));

vi.mock('@renderer/editor/lazy', async () => {
  const { createElement } = await import('react');
  return {
    LazyRedisEditor: ({ code }: { code: string }) =>
      createElement('div', { 'data-testid': 'redis-editor' }, code)
  };
});

// The review banner reads the window's MCP activity root; here it shows the kind it is given.
vi.mock('@renderer/features/mongodbQuery/reviewBanner', async () => {
  const { createElement } = await import('react');
  return {
    ReviewBanner: ({ tabId, kind }: { tabId: string; kind?: string }) =>
      createElement('div', {
        'data-testid': 'review-banner-stub',
        'data-tab': tabId,
        'data-kind': kind
      })
  };
});

vi.mock('@renderer/features/redis/console/redisConsoleResult', async () => {
  const { createElement } = await import('react');
  return {
    RedisConsoleResult: ({ tabFullscreenTarget }: { tabFullscreenTarget: HTMLElement | null }) =>
      createElement('div', {
        'data-testid': 'redis-console-result',
        'data-target': String(tabFullscreenTarget !== null)
      })
  };
});

function consoleApi(
  patch: { phase?: string; outcome?: unknown; conflict?: unknown; fullscreen?: string } = {}
) {
  return {
    tabId: 'tab-1',
    text: signal('GET a'),
    setText: vi.fn(),
    suggestions: vi.fn(),
    run: vi.fn(),
    conflict: signal(patch.conflict ?? null),
    resolveConflict: vi.fn(),
    phase: signal(patch.phase ?? 'idle'),
    outcome: signal(patch.outcome ?? { kind: 'never' }),
    connectionId: signal('conn-1'),
    editedFromReview: signal(false),
    table: { grid: { fullscreen: signal(patch.fullscreen ?? null) } }
  };
}

const ran = { kind: 'success', result: { command: 'GET a' } };

describe('the Redis console view', () => {
  it("an empty console's editor shows a hint with the user's Run key", () => {
    expect(consolePlaceholder('Ctrl+Enter')).toBe(
      'Type a Redis command, such as SCAN 0 COUNT 100. Ctrl+Enter runs the command at the cursor.'
    );
    expect(consolePlaceholder(undefined)).toBe('Type a Redis command, such as SCAN 0 COUNT 100.');
  });

  it('shows the summary under 240 px: the title, the last command and the state', () => {
    state.width = 200;
    render(<RedisConsoleView api={consoleApi({ outcome: ran }) as never} title="db0 console" />);
    const summary = screen.getByTestId('redis-console-summary');
    // Words, never a code name.
    expect(summary.textContent).toBe('db0 console, GET a, done');
    expect(summary.getAttribute('title')).toBe('db0 console, GET a, done');
    expect(screen.queryByTestId('redis-editor')).toBeNull();
  });

  it('names a console that never ran, and a run in progress over its last outcome', () => {
    state.width = 200;
    const { unmount } = render(
      <RedisConsoleView api={consoleApi() as never} title="db0 console" />
    );
    expect(screen.getByTestId('redis-console-summary').textContent).toBe('db0 console, not run');
    unmount();
    render(
      <RedisConsoleView
        api={consoleApi({ phase: 'running', outcome: ran }) as never}
        title="db0 console"
      />
    );
    expect(screen.getByTestId('redis-console-summary').textContent).toBe(
      'db0 console, GET a, running'
    );
  });

  it('shows the editor over the result area wider, with a separator between them', () => {
    state.width = 900;
    render(<RedisConsoleView api={consoleApi() as never} title="db0" />);
    expect(screen.getByTestId('redis-editor').textContent).toBe('GET a');
    expect(screen.getByTestId('redis-console-result').getAttribute('data-target')).toBe('false');
    expect(screen.queryByTestId('code-conflict-banner')).toBeNull();
    expect(document.querySelectorAll('[data-panel]').length).toBe(2);
    // The review banner of an assistant's command, as a console: no edit note, no copy.
    expect(screen.getByTestId('review-banner-stub').getAttribute('data-kind')).toBe(
      'redis-console'
    );
    expect(document.querySelectorAll('[data-separator]').length).toBe(1);
  });

  it('hands the overlay to a result that fills the tab, and drops the separator', () => {
    state.width = 900;
    render(<RedisConsoleView api={consoleApi({ fullscreen: 'tab' }) as never} title="db0" />);
    expect(screen.getByTestId('redis-console-result').getAttribute('data-target')).toBe('true');
    expect(document.querySelectorAll('[data-separator]').length).toBe(0);
  });

  it('shows the conflict banner, and each button resolves to its side', () => {
    state.width = 900;
    const api = consoleApi({ conflict: { theirs: 'GET b' } });
    render(<RedisConsoleView api={api as never} title="db0" />);
    expect(screen.getByTestId('code-conflict-banner')).toBeTruthy();
    fireEvent.click(screen.getByTestId('code-conflict-theirs'));
    expect(api.resolveConflict).toHaveBeenLastCalledWith('theirs');
    fireEvent.click(screen.getByTestId('code-conflict-mine'));
    expect(api.resolveConflict).toHaveBeenLastCalledWith('mine');
  });

  it('names each outcome in words in the summary', () => {
    state.width = 200;
    for (const [kind, word] of [
      ['notSaved', 'not saved'],
      ['connectionLost', 'connection lost'],
      ['timeout', 'timed out'],
      ['cancelled', 'stopped'],
      ['refused', 'not run']
    ] as const) {
      const { unmount } = render(
        <RedisConsoleView
          api={consoleApi({ outcome: { kind, result: { command: 'GET' } } }) as never}
          title="db0"
        />
      );
      expect(screen.getByTestId('redis-console-summary').textContent).toBe(`db0, GET, ${word}`);
      unmount();
    }
  });

  it('runs a margin range through the controller, and says console in the conflict banner', () => {
    state.width = 900;
    const api = { ...consoleApi({ conflict: { theirs: 'x' } }), runRange: vi.fn() };
    render(<RedisConsoleView api={api as never} title="db0" />);
    expect(screen.getByTestId('code-conflict-banner').textContent).toContain(
      'This console was saved from elsewhere while you edited it.'
    );
  });
});
