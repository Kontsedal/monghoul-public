/**
 * The toast's lifetime: how long it stays, its hold, the exit and the five-toast cap. Each fails
 * in a way a screenshot cannot show.
 *
 * 1. **The duration is set by TYPE**, not by the caller: 4s for a confirmation, 6s for a warning,
 *    8s for an error, because an error usually carries a driver string and takes longer to read.
 *    A caller may still name a number, and `0` means it stays until dismissed.
 * 2. **The hold** is the one piece of real bookkeeping: a pointer over the toast, or focus inside
 *    it, subtracts the elapsed time from the remaining budget, and releasing restarts the clock.
 *    Doing only half of it either restarts the full duration on hover or dismisses the instant
 *    the pointer leaves; this file pins the two directions separately.
 * 3. **The five-toast cap** drops the oldest toast that is NOT an error, so a failure is never
 *    pushed off the screen by a success arriving behind it.
 * 4. **The announcement priority follows the type**: `alert` for an error or a warning, `status`
 *    for the routine half, so a confirmation does not interrupt a screen reader mid-sentence.
 *
 * **Timers are faked**: real time would mean waiting seconds per case. `vi.useFakeTimers()` fakes
 * `Date` and `setTimeout` together, so advancing the clock drives the dismiss and the exit
 * timeout in step.
 */
import { ToastProvider, useToast } from '@renderer/components/toast';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Renders a provider plus a probe that exposes the four helpers. */
function setup() {
  let api: ReturnType<typeof useToast> | null = null;
  const Probe = () => {
    api = useToast();
    return null;
  };
  render(
    <ToastProvider>
      <Probe />
    </ToastProvider>
  );
  return {
    show: (fn: (a: ReturnType<typeof useToast>) => void) => {
      act(() => {
        fn(api!);
      });
    }
  };
}

const advance = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

/**
 * Every toast currently rendered, by its message, in stack order. A DOM query rather than
 * `queryAllByRole('alert')`: only an error or a warning is an `alert`, so a query for one role
 * would miss every confirmation.
 */
const messages = () =>
  Array.from(document.querySelectorAll('.toast-item')).map((el) => {
    // The text on screen: an action toast's spoken "Undo is available." is `sr-only`.
    const p = el.querySelector('p')?.cloneNode(true) as HTMLElement | undefined;
    for (const hidden of p?.querySelectorAll('.sr-only') ?? []) hidden.remove();
    return p?.textContent;
  });

describe('useToast', () => {
  it('refuses to be used outside a provider', () => {
    // The context default is `undefined`, so without the throw every call would fail with `Cannot
    // read properties of undefined` at the call site instead of here, where the message says what
    // is wrong.
    expect(() => renderHook(() => useToast())).toThrow(
      'useToast must be used within a ToastProvider'
    );
  });

  it('offers one helper per severity, each tagging its own toast', () => {
    const { show } = setup();

    show((t) => t.success('saved'));
    show((t) => t.error('failed'));
    show((t) => t.info('note'));
    show((t) => t.warning('careful'));

    expect(screen.getByTestId('toast-success')).toBeInTheDocument();
    expect(screen.getByTestId('toast-error')).toBeInTheDocument();
    expect(screen.getByTestId('toast-info')).toBeInTheDocument();
    expect(screen.getByTestId('toast-warning')).toBeInTheDocument();
  });

  it('defaults to info when only a message is given', () => {
    const { show } = setup();

    show((t) => t.showToast('bare'));

    expect(screen.getByTestId('toast-info')).toBeInTheDocument();
  });
});

describe('Toast — going away on its own', () => {
  it('dismisses after its duration', () => {
    const { show } = setup();
    show((t) => t.success('saved', 1000));
    expect(messages()).toEqual(['saved']);

    advance(1000);
    // Still on screen: the countdown starts a 200ms exit animation rather than unmounting.
    expect(messages()).toEqual(['saved']);

    // 300 rather than exactly 200: leaves margin over the 200ms exit animation.
    advance(300);
    expect(messages()).toEqual([]);
  });

  it('is still there before its duration is up', () => {
    const { show } = setup();
    show((t) => t.success('saved', 1000));

    advance(600);

    expect(messages()).toEqual(['saved']);
  });

  it('uses a four-second default', () => {
    // The helpers pass `duration?` through, so an omitted duration has to pick up the default
    // in `showToast` rather than arriving as `undefined` and disabling the countdown.
    const { show } = setup();
    show((t) => t.info('note'));

    advance(3000);
    expect(messages()).toEqual(['note']);

    advance(1200);
    expect(messages()).toEqual([]);
  });

  it('stays until dismissed when the duration is zero', () => {
    // `if (duration <= 0) return` — no countdown is started at all, which is how a toast that
    // must be read (a failure the user has to act on) is expressed.
    const { show } = setup();
    show((t) => t.error('read me', 0));

    advance(60_000);

    expect(messages()).toEqual(['read me']);
  });

  it('keeps a zero-duration toast until it is dismissed', () => {
    // `0` is the sticky case, and the one an error carrying a recovery step would use.
    const { show } = setup();
    show((t) => t.error('read me', 0));

    advance(60_000);

    expect(messages()).toEqual(['read me']);
  });

  it('gives an error twice as long as a confirmation, and a warning in between', () => {
    // A confirmation is one word; an error carries a driver string, so it gets the time to read
    // one.
    const { show } = setup();
    show((t) => t.success('saved'));
    show((t) => t.warning('careful'));
    show((t) => t.error('broken'));

    // Each step clears the duration AND the 200ms exit, which is when the row actually leaves.
    advance(4000 + 300);
    expect(messages()).toEqual(['careful', 'broken']);

    advance(2000);
    expect(messages()).toEqual(['broken']);

    advance(2000);
    expect(messages()).toEqual([]);
  });
});

describe('Toast — the hover pause', () => {
  it('stops the countdown while the pointer is over it', () => {
    // The point of the whole mechanism: a toast the user is reading must not vanish mid-sentence.
    const { show } = setup();
    show((t) => t.info('note', 1000));

    fireEvent.mouseEnter(screen.getByTestId('toast-info'));
    advance(10_000);

    expect(messages()).toEqual(['note']);
  });

  it('resumes with the time that was left, not with a fresh duration', () => {
    // Without the subtraction the toast restarts its full duration every time the pointer crosses
    // it, so a toast in the corner of an active window never leaves.
    const { show } = setup();
    show((t) => t.info('note', 1000));
    const el = screen.getByTestId('toast-info');

    advance(400);
    fireEvent.mouseEnter(el);
    advance(5000);
    fireEvent.mouseLeave(el);

    // 600ms of budget left, so this is not yet enough…
    advance(400);
    expect(messages()).toEqual(['note']);

    // …and this is, plus the 200ms exit.
    advance(500);
    expect(messages()).toEqual([]);
  });

  it('does not dismiss the instant the pointer leaves', () => {
    // The other half. Without a reset of the clock on leave, `elapsed` is measured from the
    // original mount and the whole paused interval counts against the toast, so it disappears the
    // moment the pointer moves off.
    const { show } = setup();
    show((t) => t.info('note', 1000));
    const el = screen.getByTestId('toast-info');

    advance(200);
    fireEvent.mouseEnter(el);
    advance(30_000);
    fireEvent.mouseLeave(el);
    advance(100);

    expect(messages()).toEqual(['note']);
  });

  it('survives being hovered twice', () => {
    // Two enters in a row would subtract the same elapsed span twice if the clock were not
    // reset between them, eating the remaining budget.
    const { show } = setup();
    show((t) => t.info('note', 2000));
    const el = screen.getByTestId('toast-info');

    advance(200);
    fireEvent.mouseEnter(el);
    advance(500);
    fireEvent.mouseLeave(el);
    advance(200);
    fireEvent.mouseEnter(el);
    advance(500);
    fireEvent.mouseLeave(el);

    // 2000 - 200 - 200 = 1600 of budget used up 400 so far; well short of expiry.
    advance(1000);
    expect(messages()).toEqual(['note']);
  });
});

describe('Toast — dismissing by hand', () => {
  it('removes the toast after its exit animation', () => {
    const { show } = setup();
    show((t) => t.success('saved', 0));

    act(() => {
      fireEvent.click(screen.getByLabelText('Dismiss'));
    });
    // The 200ms is the CSS exit animation's length; unmounting immediately would cut it off.
    expect(messages()).toEqual(['saved']);

    advance(200);
    expect(messages()).toEqual([]);
  });

  it('dismisses only the toast that was clicked', () => {
    const { show } = setup();
    show((t) => t.success('first', 0));
    show((t) => t.error('second', 0));

    act(() => {
      fireEvent.click(screen.getByTestId('toast-success').querySelector('button')!);
    });
    advance(200);

    expect(messages()).toEqual(['second']);
  });
});

describe('Toast — the stack', () => {
  it('stacks several at once', () => {
    const { show } = setup();

    show((t) => t.info('one', 0));
    show((t) => t.info('two', 0));

    expect(messages()).toEqual(['one', 'two']);
  });

  it('caps the stack at five by dropping the OLDEST', () => {
    // The newest toast describes what just happened, so it is the one that must survive. A cap
    // that refused the newest would silently swallow the message the user is waiting for.
    const { show } = setup();
    for (const n of ['one', 'two', 'three', 'four', 'five']) {
      show((t) => t.info(n, 0));
    }
    expect(messages()).toHaveLength(5);

    show((t) => t.info('six', 0));

    expect(messages()).toEqual(['two', 'three', 'four', 'five', 'six']);
  });

  it('keeps dropping one per toast beyond the cap', () => {
    const { show } = setup();
    for (const n of ['1', '2', '3', '4', '5', '6', '7']) {
      show((t) => t.info(n, 0));
    }

    expect(messages()).toEqual(['3', '4', '5', '6', '7']);
  });

  it('never drops an ERROR to make room', () => {
    // A failure must not be pushed off the screen by a success arriving behind it. It is the one
    // message class the user cannot recover by repeating the action.
    const { show } = setup();
    show((t) => t.error('the failure', 0));
    for (const n of ['two', 'three', 'four', 'five']) {
      show((t) => t.info(n, 0));
    }
    expect(messages()).toHaveLength(5);

    show((t) => t.info('six', 0));

    // 'two' went, not 'the failure'.
    expect(messages()).toEqual(['the failure', 'three', 'four', 'five', 'six']);
  });

  it('falls back to the oldest when every toast on screen is an error', () => {
    const { show } = setup();
    for (const n of ['e1', 'e2', 'e3', 'e4', 'e5']) {
      show((t) => t.error(n, 0));
    }

    show((t) => t.error('e6', 0));

    expect(messages()).toEqual(['e2', 'e3', 'e4', 'e5', 'e6']);
  });

  it('gives each toast its own identity, so two identical messages both show', () => {
    // The id is `Date.now()` plus four random characters. Under fake timers `Date.now()` does
    // not move between these two calls, which is exactly the case the random suffix is for —
    // without it React would see one key and render a single toast.
    const { show } = setup();

    show((t) => t.info('same', 0));
    show((t) => t.info('same', 0));

    expect(messages()).toEqual(['same', 'same']);
  });
});

describe('Toast — what it announces', () => {
  it('interrupts for an error or a warning, and waits its turn otherwise', () => {
    // `role="alert"` is implicitly assertive, so "Collection created" would cut across whatever a
    // screen reader was mid-sentence on.
    const { show } = setup();
    show((t) => t.error('broken', 0));
    show((t) => t.warning('careful', 0));
    show((t) => t.success('saved', 0));
    show((t) => t.info('noted', 0));

    expect(screen.queryAllByRole('alert').map((el) => el.querySelector('p')?.textContent)).toEqual([
      'broken',
      'careful'
    ]);
    expect(screen.queryAllByRole('status').map((el) => el.querySelector('p')?.textContent)).toEqual(
      ['saved', 'noted']
    );
  });
});

describe('Toast — the detail tier', () => {
  it('sets a machine string under the message rather than after a colon', () => {
    const { show } = setup();
    show((t) => t.error('Could not refresh the connection', { detail: 'Authentication failed' }));

    expect(screen.getByTestId('toast-detail').textContent).toBe('Authentication failed');
    // The message keeps its own line, with no colon splicing the two together.
    expect(messages()).toEqual(['Could not refresh the connection']);
  });

  it('renders no detail element when there is nothing machine-made to show', () => {
    const { show } = setup();
    show((t) => t.success('saved'));

    expect(screen.queryByTestId('toast-detail')).toBeNull();
  });

  it('still takes a duration in the same argument', () => {
    // The second argument accepts either shape, so call sites that pass a number keep working
    // beside the ones that pass only `{ detail }`.
    const { show } = setup();
    show((t) => t.info('note', 1000));

    advance(1300);

    expect(messages()).toEqual([]);
  });
});

/** A toast can carry one action, such as the Undo of "Theme applied". */
describe('a toast action', () => {
  it('draws the action beside Dismiss, runs it once on a click, and closes the toast', async () => {
    const t = setup();
    const onClick = vi.fn();
    t.show((a) => a.success('Theme "Dusk" applied', { action: { label: 'Undo', onClick } }));

    const action = screen.getByTestId('toast-action');
    expect(action).toHaveTextContent('Undo');
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(action);
    });
    expect(onClick).toHaveBeenCalledTimes(1);
    advance(250);
    expect(messages()).toEqual([]);
  });

  it('runs the action once: a second click before the exit does nothing, and the button goes inert', () => {
    const t = setup();
    const onClick = vi.fn();
    t.show((a) => a.success('Theme "Dusk" applied', { action: { label: 'Undo', onClick } }));
    const action = screen.getByTestId('toast-action');

    fireEvent.click(action);
    fireEvent.click(action);

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(action).toBeDisabled();
  });

  it('closes the toast and says so when the action throws', async () => {
    const t = setup();
    t.show((a) =>
      a.success('Theme "Dusk" applied', {
        action: {
          label: 'Undo',
          onClick: () => {
            throw new Error('  db locked  ');
          }
        }
      })
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('toast-action'));
    });
    advance(250);

    expect(messages()).toEqual(['Undo failed']);
    expect(screen.getByTestId('toast-detail')).toHaveTextContent('db locked');
  });

  it('waits for an async action, then closes, and shows a rejection', async () => {
    const t = setup();
    let reject!: (e: Error) => void;
    const onClick = vi.fn(
      () =>
        new Promise<void>((_, r) => {
          reject = r;
        })
    );
    t.show((a) => a.success('Theme "Dusk" applied', { action: { label: 'Undo', onClick } }));

    fireEvent.click(screen.getByTestId('toast-action'));
    advance(250);
    // Still open while the action runs.
    expect(messages()).toEqual(['Theme "Dusk" applied']);

    await act(async () => {
      reject(new Error('sidecar down'));
    });
    advance(250);
    expect(messages()).toEqual(['Undo failed']);
    expect(screen.getByTestId('toast-detail')).toHaveTextContent('sidecar down');
  });

  it('a Dismiss runs nothing, and leaves no action for the shortcut to run later', () => {
    let api: ReturnType<typeof useToast> | null = null;
    const Probe = () => {
      api = useToast();
      return null;
    };
    render(
      <ToastProvider>
        <Probe />
      </ToastProvider>
    );
    const onClick = vi.fn();
    act(() => api!.success('Theme "Dusk" applied', { action: { label: 'Undo', onClick } }));

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    advance(250);

    expect(messages()).toEqual([]);
    // The dismissed toast's runner is gone, so Alt+Z declines rather than running its Undo.
    expect(api!.runNewestAction()).toBe(false);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('does not expire by time: it stays until the action runs or the user dismisses it', () => {
    const t = setup();
    t.show((a) =>
      a.success('Theme "Dusk" applied', { action: { label: 'Undo', onClick: vi.fn() } })
    );

    // A success alone leaves after 4s, and an error after 8s.
    advance(10 * 60_000);
    expect(messages()).toEqual(['Theme "Dusk" applied']);

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    advance(250);
    expect(messages()).toEqual([]);
  });

  it('names its action to a screen reader: "<message>. Undo is available."', () => {
    const t = setup();
    t.show((a) =>
      a.success('Theme "Dusk" applied', { action: { label: 'Undo', onClick: vi.fn() } })
    );

    const toast = screen.getByRole('status');
    expect(toast.querySelector('p')?.textContent).toBe('Theme "Dusk" applied. Undo is available.');
    expect(screen.getByTestId('toast-action')).toHaveAttribute('aria-keyshortcuts', 'Alt+Z');
  });

  it('a toast with a key replaces the one on screen with the same key, and dismiss takes it down', () => {
    let api: ReturnType<typeof useToast> | null = null;
    const Probe = () => {
      api = useToast();
      return null;
    };
    render(
      <ToastProvider>
        <Probe />
      </ToastProvider>
    );
    const action = { label: 'Undo', onClick: vi.fn() };
    act(() => api!.success('Theme "Dusk" applied', { key: 'theme-apply', action }));
    act(() => api!.info('Something else'));
    act(() => api!.success('Theme "Ink" applied', { key: 'theme-apply', action }));
    expect(messages()).toEqual(['Something else', 'Theme "Ink" applied']);

    act(() => api!.dismiss('theme-apply'));
    expect(messages()).toEqual(['Something else']);
  });

  it('runNewestAction runs the newest action toast, and says false when none has one', async () => {
    let api: ReturnType<typeof useToast> | null = null;
    const Probe = () => {
      api = useToast();
      return null;
    };
    render(
      <ToastProvider>
        <Probe />
      </ToastProvider>
    );
    expect(api!.runNewestAction()).toBe(false);
    const first = vi.fn();
    const second = vi.fn();
    act(() => api!.success('First', { action: { label: 'Undo', onClick: first } }));
    act(() => api!.success('Second', { action: { label: 'Undo', onClick: second } }));
    act(() => api!.info('No action'));

    await act(async () => {
      expect(api!.runNewestAction()).toBe(true);
    });

    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  });

  it('ignores a duration the caller names for a toast with an action', () => {
    const t = setup();
    t.show((a) => a.info('Waiting', 2000, { action: { label: 'Stop', onClick: vi.fn() } }));

    advance(60_000);
    expect(messages()).toEqual(['Waiting']);
  });

  it('an ordinary toast has no action, no spoken action, and still expires by time', () => {
    const t = setup();
    t.show((a) => a.success('Saved'));
    expect(screen.queryByTestId('toast-action')).toBeNull();
    expect(document.querySelector('.toast-item .sr-only')).toBeNull();

    advance(4500);
    expect(messages()).toEqual([]);
  });
});

/**
 * Two actions, for the OIDC sign-in toast: Open the page again, which may run many times and
 * leaves the toast up, and Cancel. The toast stays until code dismisses it by its key.
 */
describe('a toast with two actions', () => {
  function showSignIn() {
    const t = setup();
    const again = vi.fn();
    const cancel = vi.fn();
    t.show((a) =>
      a.info('Waiting for sign-in in your browser…', 0, {
        key: 'oidc-sign-in:conn-1',
        action: { label: 'Open the page again', keepOpen: true, onClick: again },
        secondaryAction: { label: 'Cancel', onClick: cancel }
      })
    );
    return { again, cancel };
  }

  it('draws both under the message, and names both to a screen reader', () => {
    showSignIn();
    expect(screen.getByTestId('toast-action')).toHaveTextContent('Open the page again');
    expect(screen.getByTestId('toast-secondary-action')).toHaveTextContent('Cancel');
    expect(screen.getByRole('status').querySelector('p')?.textContent).toBe(
      'Waiting for sign-in in your browser…. Open the page again and Cancel are available.'
    );
    expect(screen.getByTestId('toast-secondary-action')).not.toHaveAttribute('aria-keyshortcuts');
  });

  it('a keepOpen action runs on each click and leaves the toast up', async () => {
    const { again } = showSignIn();
    const button = screen.getByTestId('toast-action');
    await act(async () => {
      fireEvent.click(button);
    });
    await act(async () => {
      fireEvent.click(button);
    });
    advance(60_000);
    expect(again).toHaveBeenCalledTimes(2);
    expect(button).not.toBeDisabled();
    expect(messages()).toEqual(['Waiting for sign-in in your browser…']);
  });

  it('the second action runs once and closes the toast', async () => {
    const { cancel } = showSignIn();
    await act(async () => {
      fireEvent.click(screen.getByTestId('toast-secondary-action'));
    });
    advance(250);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(messages()).toEqual([]);
  });
});
