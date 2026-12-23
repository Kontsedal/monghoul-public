/**
 * A bridge test (`.wiki/pitfalls/bridge-seam-testing.md`): the real `DateHelper` view rendered
 * through the real `useDateHelperBridge` and `createAppRoot`, because the seams below cannot
 * break loudly anywhere else in the stack.
 *
 * 1. The memo-dep solo-movers. The bridge hands the `memo()`-wrapped view one object, and a value
 *    missing from the `useMemo` deps is only observable when it is the one thing that moved.
 *    Four deps move alone unconditionally (`open`, `copied`, `displayMonth`, `displayMonthTo`).
 *    Ten more move alone whenever the active mode's date is cleared (`format` and the nine time
 *    segments): react-day-picker v10's single-mode select clears the selection when the selected
 *    day is re-clicked and `required` is falsy, and a cleared date makes `outputCode`
 *    early-return before reading any of them. The remaining deps co-move; the bridge header
 *    lists them with their co-mover.
 * 2. The two DOM listeners in the bridge: Escape and the portal-aware outside click both call
 *    `api.close()`. They are React lifecycle, not controller state, so a controller test cannot
 *    see them.
 * 3. The `consumePendingYearChange` branch. It fires only when the real `ThemedYearsDropdown`
 *    has set the `_pendingYearChange` module signal, so it cannot be tested with a plain deps
 *    object.
 *
 * `registerToastService` gets a no-op fake because the copy path raises a toast.
 * `navigator.clipboard.writeText` is stubbed to resolve so the real `clipboardService` completes
 * and `copied` flips. The controller touches neither `@renderer/platform/client` nor the hooks client, so
 * there is no tRPC mock.
 */

import { DateHelper } from '@renderer/features/mongodbQuery/queryToolbar/dateHelper';
import { dateHelperController } from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.controller';
import { __resetServicesForTest, registerToastService } from '@renderer/platform/services';
import { consumePendingYearChange } from '@renderer/utils/pendingYearChange';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { useSession } from '@tests/helpers/client/useSession';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The mount point takes its `api` as a prop. This harness stands in for its owner,
 * `queryToolbarController`, with a session of its own (the `resultViewer.bridge.client.test.tsx` shape);
 * the bridge, the controller and the root stay real.
 */
function DateHelperHarness(props: { hideLabel?: boolean }) {
  const api = useSession(dateHelperController, undefined);
  return <DateHelper api={api} {...props} />;
}

const TRIGGER_TITLE = 'Date helper — generate MongoDB date expressions';

beforeEach(() => {
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    value: { writeText: vi.fn(async () => {}) },
    configurable: true,
    writable: true
  });
  __resetServicesForTest();
  registerToastService({ success: () => {}, error: () => {}, info: () => {}, warning: () => {} });
  // Drain any pending year change left by a prior case so a month-nav case sees clean state.
  consumePendingYearChange();
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function renderHelper() {
  const { wrapper } = testHarness();
  const view = render(<DateHelperHarness />, { wrapper });
  // The controller is built in `useSession`'s layout effect.
  await act(async () => {});
  return view;
}

const trigger = (): HTMLElement => screen.getByTitle(TRIGGER_TITLE);

const openPopover = async () => {
  await act(async () => {
    fireEvent.click(trigger());
  });
};

const switchToSingle = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('radio', { name: 'Single' }));
  });
};

/** In single mode the comboboxes are [timezone, month]; in range mode [tz, from, to]. */
const monthCombos = (): HTMLElement[] => screen.getAllByRole('combobox');
const yearInputs = (): HTMLInputElement[] =>
  Array.from(document.querySelectorAll<HTMLInputElement>('input[type="text"]'));
const nextMonthButtons = (): HTMLElement[] =>
  screen.getAllByRole('button', { name: 'Go to the Next Month' });
/** The single Output `<pre>`: the generated code. */
const outputCode = (): string => document.querySelector('pre')?.textContent ?? '';
/**
 * Time segments in DOM order: single mode `[h, m, s]`; range mode
 * `[fromH, fromM, fromS, toH, toM, toS]`. Re-queried per assertion because a memo
 * re-mint re-renders the tree.
 */
const segments = (): HTMLElement[] => screen.getAllByRole('spinbutton');
/**
 * The currently-selected day buttons, in calendar DOM order (From before To in range mode).
 * Re-clicking one CLEARS the selection: react-day-picker v10's `useSingle` sets the date to
 * `undefined` when the clicked day is already selected and `required` is falsy, which is every
 * DayPicker in this view.
 */
const selectedDays = (): HTMLElement[] => screen.getAllByRole('button', { name: /selected/ });

const arrowUp = async (index: number) => {
  await act(async () => {
    fireEvent.keyDown(segments()[index] as HTMLElement, { key: 'ArrowUp' });
  });
};

/** Let the outside-click listener's `setTimeout(0)` attach fire. */
const flushAttachDelay = () =>
  act(async () => {
    await new Promise<void>((r) => setTimeout(r, 0));
  });

describe('DateHelper bridge — the popover open seam (open)', () => {
  it('opens the popover on the trigger, closed until then', async () => {
    // Without `open` in the memo deps: the toggle moves only `open`, so the cached controller
    // object keeps `open: false` and the portal never mounts.
    await renderHelper();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();

    await openPopover();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();

    // The trigger toggles it back shut; nothing else in the array moves either way.
    await openPopover();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
  });
});

describe('DateHelper bridge — the copied seam (copied)', () => {
  it('flips the Copy button to Copied when the write resolves', async () => {
    // Without `copied` in the deps: a copy moves only `copied` (the code is unchanged), so the
    // label would stay "Copy". The 1500ms reset has not fired yet (real timers).
    await renderHelper();
    await openPopover();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    });
    // Flush the clipboard promise's `.then`.
    await act(async () => {});

    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });
});

describe('DateHelper bridge — the calendar display months (displayMonth / displayMonthTo)', () => {
  it('navigates the single calendar a month forward (displayMonth alone)', async () => {
    // A month nav with no pending year change sets only `displayMonth`; without its dep the caption
    // dropdown would stay on the current month.
    await renderHelper();
    await openPopover();
    await switchToSingle();

    const before = monthCombos()[1]?.textContent;
    await act(async () => {
      fireEvent.click(nextMonthButtons()[0] as HTMLElement);
    });
    const after = monthCombos()[1]?.textContent;

    expect(after).not.toBe(before);
  });

  it('navigates the range "To" calendar independently (displayMonthTo alone)', async () => {
    // Range mode renders two calendars; the second one's nav routes through
    // `onRangeToMonthChange` → `displayMonthTo`. Without `displayMonthTo`, the "To" caption freezes
    // while the "From" caption (its own dep) still moves.
    await renderHelper();
    await openPopover();

    const combos = monthCombos(); // [timezone, from, to]
    const toBefore = combos[2]?.textContent;
    const fromBefore = combos[1]?.textContent;

    await act(async () => {
      fireEvent.click(nextMonthButtons()[1] as HTMLElement);
    });

    const after = monthCombos();
    expect(after[2]?.textContent).not.toBe(toBefore);
    // The "From" calendar did not move: the two display months are independent.
    expect(after[1]?.textContent).toBe(fromBefore);
  });
});

describe('DateHelper bridge — what a cleared date takes with it', () => {
  /**
   * With no date, `outputCode` early-returns to its placeholder without reading the time
   * segments, so they are disabled and stop responding to the arrow keys. The format toggle
   * describes the output rather than a date, so it carries the solo-mover check on its own.
   */
  const inert = (index: number) =>
    expect(segments()[index]?.getAttribute('aria-disabled')).toBe('true');

  it('disables the single time segments while the single date is cleared', async () => {
    await renderHelper();
    await openPopover();
    await switchToSingle();

    // Clear through the real picker: re-click the selected day.
    await act(async () => {
      fireEvent.click(selectedDays()[0] as HTMLElement);
    });
    expect(outputCode()).toBe('// Select a date');

    inert(0);
    inert(1);
    inert(2);
    // And an arrow key on one changes nothing, because there is nothing focusable there.
    expect(segments()[0]?.textContent).toBe('00');
    await arrowUp(0);
    expect(segments()[0]?.textContent).toBe('00');
  });

  it('keeps the format toggle live while the single date is cleared', async () => {
    // `format` is the one control that still means something with no date picked: it describes the
    // output, not a date, so it is the solo mover this file needs.
    await renderHelper();
    await openPopover();
    await switchToSingle();

    await act(async () => {
      fireEvent.click(selectedDays()[0] as HTMLElement);
    });
    expect(outputCode()).toBe('// Select a date');

    /*
     * The chosen side reads out of the accessibility tree, not off an inline background.
     * `SegmentedGroup` owns the wash and its segments are real radios, so `toBeChecked()` asserts
     * the state the paint is derived from. A segmented control marks its chosen side with the
     * selection wash, not the action fill (see the primitive's header).
     */
    const isoDate = () => screen.getByRole('radio', { name: 'ISODate()' });
    expect(isoDate()).not.toBeChecked();
    await act(async () => {
      fireEvent.click(isoDate());
    });
    expect(isoDate()).toBeChecked();
    expect(outputCode()).toBe('// Select a date');
  });

  it('disables the From time segments while the From date is cleared', async () => {
    await renderHelper();
    await openPopover();

    await act(async () => {
      fireEvent.click(selectedDays()[0] as HTMLElement); // the From calendar's day
    });
    // Proves the clear went through the real picker.
    expect(outputCode()).toBe('// Select a date range');

    inert(0);
    inert(1);
    inert(2);
  });

  it('disables the To time segments while the To date is cleared, and leaves From alone', async () => {
    await renderHelper();
    await openPopover();
    expect(outputCode()).toContain('$lte');

    await act(async () => {
      fireEvent.click(selectedDays()[1] as HTMLElement); // the To calendar's day
    });
    // Proves the clear went through the real picker: the range collapses to one value.
    expect(outputCode()).not.toContain('$lte');

    inert(3);
    inert(4);
    inert(5);
    // From still has its date, so its segments still work, and they move `outputCode` since it
    // reads them.
    expect(segments()[0]?.getAttribute('aria-disabled')).toBeNull();
    const before = outputCode();
    await arrowUp(0);
    expect(outputCode()).not.toBe(before);
  });
});

describe('DateHelper bridge — the outside-click and Escape listeners (moved to the bridge)', () => {
  it('closes on Escape while open', async () => {
    await renderHelper();
    await openPopover();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });

    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
  });

  it('closes on a mousedown outside the popover, after the attach delay', async () => {
    await renderHelper();
    await openPopover();
    await flushAttachDelay();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();

    await act(async () => {
      fireEvent.mouseDown(document.body);
    });

    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
  });

  it('ignores a mousedown fired before the attach delay elapses (the setTimeout(0))', async () => {
    // Fake timers, because a real `setTimeout(0)` fires across `await` boundaries and the "not yet
    // attached" window cannot be held open otherwise. If the effect attached the listener
    // synchronously instead of behind the delay, the mousedown before the advance would close the
    // popover: in the real app, the opening interaction's own mousedown would self-close it.
    vi.useFakeTimers();
    try {
      const { wrapper } = testHarness();
      render(<DateHelperHarness />, { wrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        fireEvent.click(trigger());
      });

      // The attach `setTimeout(0)` is pending, not advanced — no listener yet.
      await act(async () => {
        fireEvent.mouseDown(document.body);
      });
      expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();

      // Advance it: the listener is now live and the next outside mousedown closes it.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        fireEvent.mouseDown(document.body);
      });
      expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('DateHelper bridge — the year-change branch through the real ThemedYearsDropdown', () => {
  it('adjusts the single date year when the year dropdown commits', async () => {
    // The controller-test cases that could not move: `consumePendingYearChange` only returns a
    // value once the real ThemedYearsDropdown has set the module signal in the same call stack. The
    // case fails if `singleMonthChange` stops applying the delta to singleDate.
    await renderHelper();
    await openPopover();
    await switchToSingle();

    const yearInput = yearInputs()[0] as HTMLInputElement;
    await act(async () => {
      fireEvent.change(yearInput, { target: { value: '2100' } });
    });

    // The adjusted single date flows into the output code.
    expect(outputCode()).toContain('2100');
  });

  it('adjusts the range "from" year when its year dropdown commits', async () => {
    // The range-mode counterpart (`onRangeFromMonthChange`). Default mode is range.
    await renderHelper();
    await openPopover();

    const fromYearInput = yearInputs()[0] as HTMLInputElement;
    await act(async () => {
      fireEvent.change(fromYearInput, { target: { value: '2100' } });
    });

    // The adjusted range "from" date flows into the $gte side of the output code.
    expect(outputCode()).toContain('2100');
  });
});
