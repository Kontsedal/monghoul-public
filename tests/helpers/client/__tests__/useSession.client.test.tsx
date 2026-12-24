/**
 * DOM-level tests for `useSession` — the mechanism every React-mounted
 * migrated feature depends on, so its lifecycle behavior is worth pinning
 * rather than inferring.
 *
 * The StrictMode case is the reason this file exists: the obvious
 * create-in-a-ref implementation passes a plain mount and then breaks under
 * StrictMode's mount → cleanup → mount cycle, because the cleanup disposes the
 * instance and creation lived in render, which does not re-run.
 */
import { defineController, signal } from '@kontsedal/olas-core';
import { OlasProvider, useValue } from '@kontsedal/olas-react';
import { createAppRoot } from '@renderer/root';
import { act, render, screen } from '@testing-library/react';
import { useSession } from '@tests/helpers/client/useSession';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const constructed = vi.fn();
const disposed = vi.fn();

const probeController = defineController((ctx, props: { label: string }) => {
  constructed(props.label);
  ctx.onDispose(() => disposed(props.label));
  const count = signal(0);
  return {
    label: props.label,
    count,
    inc: () => count.update((n) => n + 1)
  };
});

type ProbeApi = { label: string; count: { value: number }; inc: () => void };

function Probe({ label }: { label: string }) {
  const api = useSession(probeController, { label });
  if (api === null) return <span data-testid="state">pending</span>;
  return <Bound api={api} />;
}

/** Mirrors the real `index.tsx` split so hooks are never conditional. */
function Bound({ api }: { api: ProbeApi }) {
  return (
    <>
      <span data-testid="state">
        {api.label}:{useValue(api.count as never)}
      </span>
      <button type="button" onClick={api.inc}>
        inc
      </button>
    </>
  );
}

let root: ReturnType<typeof createAppRoot>;

function Harness({ children }: { children: React.ReactNode }) {
  return <OlasProvider root={root}>{children}</OlasProvider>;
}

beforeEach(() => {
  constructed.mockClear();
  disposed.mockClear();
  root = createAppRoot();
});

afterEach(() => {
  root.dispose();
});

describe('useSession', () => {
  it('constructs the controller and exposes it before paint', () => {
    render(
      <Harness>
        <Probe label="a" />
      </Harness>
    );
    // Never observed in the "pending" state: creation happens in a layout
    // effect, so the state update lands before the browser paints.
    expect(screen.getByTestId('state').textContent).toBe('a:0');
    expect(constructed).toHaveBeenCalledTimes(1);
  });

  it('the controller is live — a signal write reaches the DOM', () => {
    render(
      <Harness>
        <Probe label="a" />
      </Harness>
    );
    expect(screen.getByTestId('state').textContent).toBe('a:0');

    // Calling a controller method the way a view would must re-render the
    // subscriber. This is the whole signal → useSyncExternalStore → DOM path.
    act(() => {
      screen.getByText('inc').click();
    });
    expect(screen.getByTestId('state').textContent).toBe('a:1');

    act(() => {
      screen.getByText('inc').click();
    });
    expect(screen.getByTestId('state').textContent).toBe('a:2');
  });

  it('disposes the controller on unmount', () => {
    const { unmount } = render(
      <Harness>
        <Probe label="a" />
      </Harness>
    );
    expect(disposed).not.toHaveBeenCalled();
    unmount();
    expect(disposed).toHaveBeenCalledWith('a');
  });

  it('survives StrictMode: ends with a LIVE controller, not a disposed one', () => {
    render(
      <StrictMode>
        <Harness>
          <Probe label="s" />
        </Harness>
      </StrictMode>
    );

    // StrictMode runs effects mount → cleanup → mount, so one construct/dispose
    // pair is expected churn. What matters is the end state: the surviving
    // instance must not be the disposed one.
    expect(constructed.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('state').textContent).toBe('s:0');
    expect(constructed.mock.calls.length).toBe(disposed.mock.calls.length + 1);
  });

  it('mounts a controller that takes no props', () => {
    // `ReportIssueModal` is the first migrated feature with nothing to pass, so
    // `Props` is `void` and the call site reads `useSession(def, undefined)`.
    // Pinned here because it is the one mount path the per-modal controller
    // tests cannot exercise — they construct through `createTestController`.
    const voidController = defineController((ctx) => {
      constructed('void');
      ctx.onDispose(() => disposed('void'));
      return { ok: true };
    });

    function VoidProbe() {
      const api = useSession(voidController, undefined);
      return <span data-testid="state">{api === null ? 'pending' : 'ready'}</span>;
    }

    const { unmount } = render(
      <Harness>
        <VoidProbe />
      </Harness>
    );
    expect(screen.getByTestId('state').textContent).toBe('ready');
    expect(constructed).toHaveBeenCalledWith('void');

    unmount();
    expect(disposed).toHaveBeenCalledWith('void');
  });

  it('a remounted component gets a fresh controller', () => {
    function Toggle() {
      const [shown, setShown] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setShown((s) => !s)}>
            toggle
          </button>
          {shown ? <Probe label="t" /> : null}
        </>
      );
    }
    render(
      <Harness>
        <Toggle />
      </Harness>
    );
    expect(constructed).toHaveBeenCalledTimes(1);

    act(() => {
      screen.getByText('toggle').click();
    });
    expect(disposed).toHaveBeenCalledTimes(1);

    act(() => {
      screen.getByText('toggle').click();
    });
    expect(constructed).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('state').textContent).toBe('t:0');
  });
});
