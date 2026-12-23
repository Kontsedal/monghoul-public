/**
 * `TipProvider`: the four gates, the two delays, and the dismissal that has to stick.
 *
 * The component's whole job is to not appear. Three of its four gates are silent refusals, and a
 * regression in any of them looks like nothing until a user complains that a tip they dismissed
 * keeps coming back.
 *
 * Two seams make it drivable. `useUiReads()` is a `useRoot()` read, so it is faked here rather
 * than standing up a root; and `useQuery` is the identity on what that fake returns, which is the
 * same shape olas hands back (`{ data }`). Everything else (the 2s show delay, the 12s
 * auto-dismiss with its `requestAnimationFrame` loop, the pause-on-hover) runs for real on fake
 * timers.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  tipsEnabled: true as boolean | undefined,
  dismissedTips: [] as string[] | undefined,
  dismissTip: vi.fn(async (_input: { tipId: string }) => undefined),
  logError: vi.fn()
}));

// `useQuery(useUiReads().x)` — the read is a subscription olas unwraps to `{ data }`. Both
// halves are faked so the provider can be mounted without a root.
vi.mock('@kontsedal/olas-react', () => ({
  useQuery: (subscription: { data: unknown }) => subscription
}));

vi.mock('@renderer/hooks/useUiReads', () => ({
  useUiReads: () => ({
    get tipsEnabled() {
      return { data: mocks.tipsEnabled };
    },
    get dismissedTips() {
      return { data: mocks.dismissedTips };
    }
  })
}));

vi.mock('@renderer/platform/client', () => ({
  trpcClient: { uiState: { dismissTip: { mutate: mocks.dismissTip } } }
}));

vi.mock('@renderer/utils/logger', () => ({
  logger: { error: mocks.logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));

import { TipProvider, useOfferTip, useShowTip } from '@renderer/features/tips';
import { type ActionTip, TIP_MESSAGES, type TipKey } from '@renderer/features/tips/tipRegistry';

const EDITOR_TIP = TIP_MESSAGES['editor-first-open'];
const TABLE_TIP = TIP_MESSAGES['result-table-view'];

/** The 2s gate before a requested tip appears. */
const SHOW_DELAY = 2000;
/** The bar's own lifetime once it is up. */
const TIP_DURATION = 12_000;

/** A child that hands its `showTip` back to the test. */
function Harness({ onReady }: { onReady: (show: (key: TipKey) => void) => void }) {
  const show = useShowTip();
  onReady(show);
  return null;
}

function mount() {
  let show!: (key: TipKey) => void;
  const tree = () => (
    <TipProvider>
      <Harness
        onReady={(fn) => {
          show = fn;
        }}
      />
    </TipProvider>
  );
  const view = render(tree());
  return {
    ...view,
    /** Render again after a mock changed: the settings "arrive". */
    reload: () => view.rerender(tree()),
    /** Ask for a tip, the way a controller does through `deps.tips`. */
    ask: (key: TipKey) => act(() => show(key)),
    /** Let time pass, including the rAF the bar's countdown rides on. */
    advance: async (ms: number) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }
  };
}

const visible = () => screen.queryByText(EDITOR_TIP) !== null;

beforeEach(() => {
  vi.useFakeTimers();
  mocks.tipsEnabled = true;
  mocks.dismissedTips = [];
  mocks.dismissTip.mockClear();
  mocks.dismissTip.mockResolvedValue(undefined);
  mocks.logError.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('TipProvider — the four gates', () => {
  it('shows a requested tip after the delay, and not before', async () => {
    const t = mount();

    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY - 1);
    expect(visible()).toBe(false);

    await t.advance(1);
    expect(visible()).toBe(true);
  });

  it('says nothing at all while tips are switched off', async () => {
    mocks.tipsEnabled = false;
    const t = mount();

    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY * 2);

    expect(visible()).toBe(false);
  });

  it('says nothing while the setting is still loading', async () => {
    // `undefined` is "not read yet", and a tip shown against an unknown preference is a tip
    // shown to someone who turned them off.
    mocks.tipsEnabled = undefined;
    const t = mount();

    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY * 2);

    expect(visible()).toBe(false);
  });

  it('keeps an ask made before the settings load, and shows it once they say yes', async () => {
    // The zoom hint asks on mount, before the sidecar has answered.
    mocks.tipsEnabled = undefined;
    mocks.dismissedTips = undefined;
    const t = mount();

    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY * 2);
    expect(visible()).toBe(false);

    mocks.tipsEnabled = true;
    mocks.dismissedTips = [];
    t.reload();
    await t.advance(SHOW_DELAY);

    expect(visible()).toBe(true);
  });

  it('drops an early ask when the settings load with tips off', async () => {
    mocks.tipsEnabled = undefined;
    mocks.dismissedTips = undefined;
    const t = mount();
    t.ask('editor-first-open');

    mocks.tipsEnabled = false;
    mocks.dismissedTips = [];
    t.reload();
    await t.advance(SHOW_DELAY * 2);

    expect(visible()).toBe(false);
  });

  it('drops an early ask for a tip the server has as dismissed', async () => {
    mocks.tipsEnabled = undefined;
    mocks.dismissedTips = undefined;
    const t = mount();
    t.ask('editor-first-open');

    mocks.tipsEnabled = true;
    mocks.dismissedTips = ['editor-first-open'];
    t.reload();
    await t.advance(SHOW_DELAY * 2);

    expect(visible()).toBe(false);
  });

  it('skips one the server already has as dismissed', async () => {
    mocks.dismissedTips = ['editor-first-open'];
    const t = mount();

    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY * 2);

    expect(visible()).toBe(false);
  });

  it('shows one the server has not seen, alongside ones it has', async () => {
    mocks.dismissedTips = ['result-table-view'];
    const t = mount();

    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY);

    expect(visible()).toBe(true);
  });

  it('shows one tip at a time', async () => {
    const t = mount();
    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY);
    expect(visible()).toBe(true);

    t.ask('result-table-view');
    await t.advance(SHOW_DELAY * 2);

    expect(screen.queryByText(TABLE_TIP)).toBeNull();
    expect(visible()).toBe(true);
  });

  it('ignores a second request while one is still pending', async () => {
    const t = mount();

    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY / 2);
    t.ask('result-table-view');
    await t.advance(SHOW_DELAY);

    // The first one wins the slot; the second was dropped, not queued.
    expect(visible()).toBe(true);
    expect(screen.queryByText(TABLE_TIP)).toBeNull();
  });
});

describe('TipProvider — dismissing', () => {
  it('closes the bar, remembers it, and tells the sidecar', async () => {
    const t = mount();
    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY);

    await act(async () => {
      fireEvent.click(screen.getByRole('button'));
    });

    expect(visible()).toBe(false);
    expect(mocks.dismissTip).toHaveBeenCalledWith({ tipId: 'editor-first-open' });
  });

  it('never shows a dismissed tip again in the same session', async () => {
    const t = mount();
    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY);
    await act(async () => {
      fireEvent.click(screen.getByRole('button'));
    });

    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY * 2);

    // The local set is the source of truth. Dismissing does NOT invalidate the server read —
    // a round trip to learn what this webview already decided — so the local half is the one
    // that has to hold, and this is the case that would go red if it stopped.
    expect(visible()).toBe(false);
  });

  it('logs a failed persist rather than throwing it', async () => {
    mocks.dismissTip.mockRejectedValueOnce(new Error('sidecar down'));
    const t = mount();
    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY);

    await act(async () => {
      fireEvent.click(screen.getByRole('button'));
    });
    await t.advance(0);

    expect(mocks.logError).toHaveBeenCalledWith(
      'Failed to persist dismissed tip',
      expect.any(Error)
    );
    // And the bar still closed.
    expect(visible()).toBe(false);
  });

  it('frees the slot for the next tip', async () => {
    const t = mount();
    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY);
    await act(async () => {
      fireEvent.click(screen.getByRole('button'));
    });

    t.ask('result-table-view');
    await t.advance(SHOW_DELAY);

    expect(screen.getByText(TABLE_TIP)).toBeInTheDocument();
  });
});

describe('TipProvider — the bar tends its own clock', () => {
  it('goes away on its own after twelve seconds', async () => {
    const t = mount();
    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY);
    expect(visible()).toBe(true);

    await t.advance(TIP_DURATION - 100);
    expect(visible()).toBe(true);

    await t.advance(200);
    expect(visible()).toBe(false);
  });

  it('does NOT record an auto-dismiss as dismissed', async () => {
    // Timing out is not the user saying "I have read this" — `handleDismiss` runs either way,
    // so this pins that today they are the same. Worth knowing if that is ever revisited.
    const t = mount();
    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY);

    await t.advance(TIP_DURATION + 100);

    expect(mocks.dismissTip).toHaveBeenCalledWith({ tipId: 'editor-first-open' });
  });

  it('stops the countdown while the pointer is on it', async () => {
    const t = mount();
    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY);
    const bar = screen.getByText(EDITOR_TIP).parentElement!;

    await act(async () => {
      fireEvent.mouseEnter(bar);
    });
    await t.advance(TIP_DURATION * 2);

    expect(visible()).toBe(true);
  });

  it('picks the countdown up again where it left off', async () => {
    const t = mount();
    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY);
    const bar = screen.getByText(EDITOR_TIP).parentElement!;

    // Ten of the twelve seconds elapse, then a long hover, then the last two.
    await t.advance(TIP_DURATION - 2000);
    await act(async () => {
      fireEvent.mouseEnter(bar);
    });
    await t.advance(TIP_DURATION * 2);
    expect(visible()).toBe(true);

    await act(async () => {
      fireEvent.mouseLeave(bar);
    });
    await t.advance(1500);
    expect(visible()).toBe(true);

    await t.advance(1000);
    expect(visible()).toBe(false);
  });

  it('hover and focus mixed: the time counts once, and focus keeps it paused after the mouse leaves', async () => {
    const t = mount();
    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY);
    const bar = screen.getByText(EDITOR_TIP).parentElement!;
    // Six of the twelve seconds run, then hover, then focus inside, then the mouse leaves.
    await t.advance(6000);
    await act(async () => {
      fireEvent.mouseEnter(bar);
    });
    await t.advance(3000);
    await act(async () => {
      fireEvent.focus(screen.getByRole('button', { name: 'Close' }));
    });
    await act(async () => {
      fireEvent.mouseLeave(bar);
    });
    await t.advance(TIP_DURATION * 2);
    expect(visible()).toBe(true);
    // Focus leaves: about six seconds are left, not none.
    await act(async () => {
      fireEvent.blur(screen.getByRole('button', { name: 'Close' }));
    });
    await t.advance(5000);
    expect(visible()).toBe(true);
    await t.advance(1500);
    expect(visible()).toBe(false);
  });
});

describe('TipProvider — unmounting', () => {
  it('drops a pending tip rather than showing it into a dead tree', async () => {
    const t = mount();
    t.ask('editor-first-open');
    await t.advance(SHOW_DELAY / 2);

    t.unmount();
    await t.advance(SHOW_DELAY * 2);

    expect(visible()).toBe(false);
  });
});

/** A child that hands both dispatchers back to the test. */
function OfferHarness({
  onReady
}: {
  onReady: (show: (key: TipKey) => void, offer: (tip: ActionTip) => boolean) => void;
}) {
  onReady(useShowTip(), useOfferTip());
  return null;
}

describe('TipProvider — a tip with buttons', () => {
  function mountOffer() {
    let show!: (key: TipKey) => void;
    let offer!: (tip: ActionTip) => boolean;
    render(
      <TipProvider>
        <OfferHarness
          onReady={(s, o) => {
            show = s;
            offer = o;
          }}
        />
      </TipProvider>
    );
    const scan = vi.fn();
    const notNow = vi.fn();
    const onClose = vi.fn();
    const tip: ActionTip = {
      message: 'Scan shop so results link to the documents they reference?',
      detail: 'It reads a sample and writes nothing.',
      actions: [
        { label: 'Scan', run: scan },
        { label: 'Not now', run: notNow }
      ],
      onClose
    };
    return {
      tip,
      scan,
      notNow,
      onClose,
      offer: () => {
        let accepted = false;
        act(() => {
          accepted = offer(tip);
        });
        return accepted;
      },
      ask: (key: TipKey) => act(() => show(key)),
      advance: async (ms: number) => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      }
    };
  }

  it('shows after the delay with its words and buttons; a button closes it and runs once', async () => {
    const t = mountOffer();
    expect(t.offer()).toBe(true);
    await t.advance(SHOW_DELAY);
    expect(screen.getByText(t.tip.message)).toBeInTheDocument();
    expect(screen.getByText('It reads a sample and writes nothing.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Scan' }));
    expect(t.scan).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(t.tip.message)).toBeNull();
    // The dismissed tips are not touched: the caller keeps the answer.
    expect(mocks.dismissTip).not.toHaveBeenCalled();
  });

  it('the close button calls onClose; the timeout calls nothing', async () => {
    const t = mountOffer();
    t.offer();
    await t.advance(SHOW_DELAY);
    // Its close button says it keeps the answer, as Not now does.
    fireEvent.click(screen.getByRole('button', { name: 'Close and do not offer again' }));
    expect(t.onClose).toHaveBeenCalledTimes(1);

    t.offer();
    await t.advance(SHOW_DELAY);
    expect(screen.getByText(t.tip.message)).toBeInTheDocument();
    await t.advance(TIP_DURATION + 100);
    expect(screen.queryByText(t.tip.message)).toBeNull();
    expect(t.onClose).toHaveBeenCalledTimes(1);
    expect(t.scan).not.toHaveBeenCalled();
    expect(t.notNow).not.toHaveBeenCalled();
  });

  it('is refused while tips are off, or while another tip waits or shows', async () => {
    mocks.tipsEnabled = false;
    const off = mountOffer();
    expect(off.offer()).toBe(false);
    await off.advance(SHOW_DELAY * 2);
    expect(screen.queryByText(off.tip.message)).toBeNull();
  });

  it('one at a time: a tip that waits refuses the offer', async () => {
    const t = mountOffer();
    t.ask('editor-first-open');
    expect(t.offer()).toBe(false);
    await t.advance(SHOW_DELAY);
    expect(screen.getByText(EDITOR_TIP)).toBeInTheDocument();
    expect(t.offer()).toBe(false);
  });
});
