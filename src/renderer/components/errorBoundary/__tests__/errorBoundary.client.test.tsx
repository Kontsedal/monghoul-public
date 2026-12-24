import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// componentDidCatch routes through the tRPC-backed renderer logger; stub it.
vi.mock('@renderer/utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));

/**
 * The diagnostics module, faked at the module seam: talking to the sidecar and the save dialog is
 * `platform/diagnostics.ts`'s own job, and it has its own tests (`platform/__tests__/diagnostics.client.test.ts`). What
 * matters here is which of its three outcomes the crash screen reports.
 */
const collected: { error?: Error | null; componentStack?: string | null }[] = [];
const downloads: unknown[][] = [];
const emails: (string | undefined)[] = [];
const diagnostics = {
  collect: async (_opts?: unknown) => ({ app: 'Monghoul' }) as never,
  download: async (): Promise<'saved' | 'cancelled'> => 'saved'
};
vi.mock('@renderer/platform/diagnostics', () => ({
  collectDiagnostics: (opts?: { error?: Error | null; componentStack?: string | null }) => {
    collected.push(opts ?? {});
    return diagnostics.collect(opts);
  },
  downloadDiagnostics: (_bundle: unknown, prefix?: string) => {
    downloads.push([prefix]);
    return diagnostics.download();
  },
  openReportEmail: (description?: string) => {
    emails.push(description);
  }
}));

import {
  ErrorBoundary,
  InlineError,
  SilentRecoveryBoundary
} from '@renderer/components/errorBoundary/index';

const Boom = (): never => {
  throw new Error('Kaboom');
};

// Behavior-level tests. They pin the observable contract (children pass-through, crash fallback
// content and actions, custom fallback, inline error parsing and stack toggle) rather than the
// styling mechanism.
describe('ErrorBoundary', () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    // React logs caught render errors to console.error; keep test output clean.
    consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => consoleSpy.mockRestore());

  it('renders children when there is no error', () => {
    render(
      <ErrorBoundary>
        <div>Safe content</div>
      </ErrorBoundary>
    );
    expect(screen.getByText('Safe content')).toBeInTheDocument();
  });

  it('shows the crash UI with error text and actions when a child throws', () => {
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>
    );
    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByText(/Kaboom/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export Diagnostics/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Email Support/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reload App/ })).toBeInTheDocument();
  });

  it('renders a custom fallback when provided', () => {
    render(
      <ErrorBoundary fallback={<div>Custom fallback</div>}>
        <Boom />
      </ErrorBoundary>
    );
    expect(screen.getByText('Custom fallback')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
  });
});

describe('InlineError', () => {
  it('leaves no timer behind when it goes from the page after a copy', () => {
    // The "Copied" mark resets 2 s after a copy. A box that left the page before then set state
    // on a torn-down page: an uncaught error after a test file had ended.
    vi.useFakeTimers();
    try {
      const { unmount } = render(<InlineError error="oops" onCopy={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: /copy/i }));
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders the default title, parsed message, and error-type badge', () => {
    render(<InlineError error="TypeError: bad thing happened" />);
    expect(screen.getByText('Error')).toBeInTheDocument();
    expect(screen.getByText('bad thing happened')).toBeInTheDocument();
    expect(screen.getByText('TypeError')).toBeInTheDocument();
  });

  it('uses a custom title', () => {
    render(<InlineError error="oops" title="Query failed" />);
    expect(screen.getByText('Query failed')).toBeInTheDocument();
  });

  it('toggles the stack trace when details are present', () => {
    const err = 'TypeError: bad\n    at foo (file.js:1:1)\n    at bar (file.js:2:2)';
    render(<InlineError error={err} />);
    expect(screen.queryByText(/at foo/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Stack Trace/ }));
    expect(screen.getByText(/at foo/)).toBeInTheDocument();
  });

  it("shows the app's own sentence as prose and a server's text as a block", () => {
    const { unmount } = render(<InlineError error="Check the data first." badge="X" prose />);
    expect(screen.getByText('Check the data first.').tagName).toBe('P');
    unmount();
    render(<InlineError error="relation x does not exist" badge="X" />);
    expect(screen.getByText('relation x does not exist').tagName).toBe('PRE');
  });

  it('renders a Copy button', () => {
    render(<InlineError error="oops" />);
    expect(screen.getByRole('button', { name: /Copy/ })).toBeInTheDocument();
  });

  it("an engine's badge shows the message as it is; its copy and its lines are the caller's", async () => {
    const onCopy = vi.fn();
    render(
      <InlineError
        error="TypeError: in the SQL text"
        title="Query Error"
        badge="DATABASE_ERROR · 42804"
        onCopy={onCopy}
      >
        <p>Hint: cast it</p>
      </InlineError>
    );
    // Not parsed: the text before the colon stays in the message, and the pill is the badge.
    expect(screen.getByText('TypeError: in the SQL text')).toBeInTheDocument();
    expect(screen.getByText('DATABASE_ERROR · 42804')).toBeInTheDocument();
    expect(screen.queryByText('TypeError')).toBeNull();
    expect(screen.getByText('Hint: cast it')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Copy/ }));
    expect(onCopy).toHaveBeenCalledOnce();
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('the warning tone draws the warning icon and pill; the default stays the error tone', () => {
    const { container, unmount } = render(
      <InlineError
        error="It may have run."
        title="Write outcome unknown"
        badge="X"
        tone="warning"
      />
    );
    expect(container.querySelector('[data-tone="warning"]')).not.toBeNull();
    expect(screen.getByText('X').className).toContain('text-warning');
    unmount();
    render(<InlineError error="boom" title="Query Error" badge="X" />);
    expect(screen.getByText('X').className).toContain('text-error');
  });
});

describe('SilentRecoveryBoundary', () => {
  it('renders its children while healthy', () => {
    render(
      <SilentRecoveryBoundary>
        <div>Editor</div>
      </SilentRecoveryBoundary>
    );
    expect(screen.getByText('Editor')).toBeInTheDocument();
  });
});

// The crash screen's actions, and the silent boundary's retry ladder. The cases above pin what
// the crash screen says; these pin what its four buttons do. A dead button is invisible on the
// one surface where the app is already broken. `Export Diagnostics` has three outcomes (written,
// dismissed and failed), and the button's label and the message under the buttons are the only
// things that report which one happened.

describe('ErrorBoundary — crash actions', () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    collected.length = 0;
    downloads.length = 0;
    emails.length = 0;
    diagnostics.collect = async () => ({ app: 'Monghoul' }) as never;
    diagnostics.download = async () => 'saved';
  });
  afterEach(() => {
    consoleSpy.mockRestore();
    vi.useRealTimers();
  });

  const crash = () =>
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>
    );

  it('collects the error and the component stack, then writes the file', async () => {
    crash();
    fireEvent.click(screen.getByRole('button', { name: /Export Diagnostics/ }));

    await screen.findByRole('button', { name: /Downloaded/ });
    expect(collected).toHaveLength(1);
    expect(collected[0]?.error?.message).toBe('Kaboom');
    expect(collected[0]?.componentStack).toContain('Boom');
    // The prefix is what names the file the user attaches to a support email.
    expect(downloads).toEqual([['monghoul-crash']]);
  });

  it('says "Downloaded" only for a real save, and goes back after 3 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    crash();
    fireEvent.click(screen.getByRole('button', { name: /Export Diagnostics/ }));
    await screen.findByRole('button', { name: /Downloaded/ });

    // Inside `act`, so the timer's `setState` is committed before the assertion reads the label.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getByRole('button', { name: /Export Diagnostics/ })).toBeInTheDocument();
  });

  it('claims nothing when the user dismisses the save dialog', async () => {
    // A cancel writes no file, so the button must not flip to "Downloaded".
    diagnostics.download = async () => 'cancelled';
    crash();
    fireEvent.click(screen.getByRole('button', { name: /Export Diagnostics/ }));

    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(screen.queryByRole('button', { name: /Downloaded/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export Diagnostics/ })).toBeEnabled();
  });

  it('says why a failed save failed, and starts no blob download', async () => {
    // The host's dialog or its write rejected. A blob download does not save in the Tauri webview,
    // so a retry as one would leave no file and no message.
    diagnostics.download = async () => {
      throw new Error('The folder is read-only');
    };
    crash();
    const button = screen.getByRole('button', { name: /Export Diagnostics/ });

    // The stubs go in AFTER the render: React Testing Library builds its container with
    // `document.createElement`, so stubbing that first breaks the render itself.
    const created: string[] = [];
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: (blob: Blob) => {
        created.push(blob.type);
        return 'blob:fallback';
      },
      revokeObjectURL: () => {}
    });
    const createElement = vi.spyOn(document, 'createElement');

    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to export diagnostics: The folder is read-only'
    );
    expect(createElement.mock.calls.filter(([tag]) => tag === 'a')).toEqual([]);
    createElement.mockRestore();
    vi.unstubAllGlobals();

    expect(created).toEqual([]);
    expect(screen.queryByRole('button', { name: /Downloaded/ })).not.toBeInTheDocument();
    // Re-enabled: the `finally` is what stops the button sticking on "Exporting...".
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Export Diagnostics/ })).toBeEnabled()
    );

    // The next Export clears the message, and a save that works says "Downloaded".
    diagnostics.download = async () => 'saved';
    fireEvent.click(screen.getByRole('button', { name: /Export Diagnostics/ }));
    await screen.findByRole('button', { name: /Downloaded/ });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('opens a support email naming the error', () => {
    crash();
    fireEvent.click(screen.getByRole('button', { name: /Email Support/ }));
    expect(emails).toEqual(['Crash: Kaboom']);
  });

  it('reloads the window', () => {
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', {
      value: { ...original, reload },
      configurable: true,
      writable: true
    });

    crash();
    fireEvent.click(screen.getByRole('button', { name: /Reload App/ }));
    expect(reload).toHaveBeenCalledTimes(1);

    Object.defineProperty(window, 'location', { value: original, configurable: true });
  });

  it('Try Again re-renders the children, so a transient crash is recoverable', () => {
    // The child throws only on its first render here, which is what a transient failure looks
    // like — a query that has since been fixed, a tab whose data has arrived.
    let throwNext = true;
    const Flaky = () => {
      if (throwNext) throw new Error('Kaboom');
      return <div>Recovered</div>;
    };

    render(
      <ErrorBoundary>
        <Flaky />
      </ErrorBoundary>
    );
    expect(screen.getByText('Something went wrong')).toBeInTheDocument();

    throwNext = false;
    fireEvent.click(screen.getByRole('button', { name: /Try Again/ }));
    expect(screen.getByText('Recovered')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
  });

  it('shows the component stack when React supplied one', () => {
    crash();
    expect(screen.getByText('Component Stack')).toBeInTheDocument();
    expect(screen.getByText(/Boom/)).toBeInTheDocument();
  });
});

describe('SilentRecoveryBoundary — the retry ladder', () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    consoleSpy.mockRestore();
    vi.useRealTimers();
  });

  it('remounts the child silently, showing no crash UI at all', async () => {
    // This boundary exists for Monaco's transient disposal errors during a tree restructure:
    // the user must never see a crash screen for one.
    let throwNext = true;
    const Flaky = () => {
      if (throwNext) throw new Error('disposed');
      return <div>Editor</div>;
    };

    render(
      <SilentRecoveryBoundary>
        <Flaky />
      </SilentRecoveryBoundary>
    );
    throwNext = false;

    expect(await screen.findByText('Editor')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
  });

  it('gives up after maxRetries with a hint, then tries again after 500ms', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let alwaysThrow = true;
    const Broken = () => {
      if (alwaysThrow) throw new Error('disposed');
      return <div>Editor</div>;
    };

    render(
      <SilentRecoveryBoundary maxRetries={1}>
        <Broken />
      </SilentRecoveryBoundary>
    );

    // One immediate retry, then the placeholder rather than an empty panel.
    await vi.advanceTimersByTimeAsync(0);
    await waitFor(() => expect(screen.getByText('Recovering editor...')).toBeInTheDocument());

    // The delayed attempt resets the counter, so a transient problem that has settled recovers.
    alwaysThrow = false;
    await vi.advanceTimersByTimeAsync(600);
    await waitFor(() => expect(screen.getByText('Editor')).toBeInTheDocument());
  });
});
