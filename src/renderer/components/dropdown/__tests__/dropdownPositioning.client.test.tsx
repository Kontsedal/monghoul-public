/**
 * `updateDropdownPosition`: where the portalled list lands.
 *
 * The list is `position: fixed` in a portal on `document.body`, so nothing about CSS keeps it
 * near its trigger: a few lines of arithmetic are the entire attachment. Three decisions live in
 * them and each one is the difference between a usable control and an unusable one:
 *
 * - The width is `max(160, min(300, triggerWidth + 40))`. The floor exists because these
 *   triggers are tiny (the query toolbar's are ~90px) and a 90px list truncates every label; the
 *   ceiling because a wide trigger would otherwise drag a 600px panel across the window.
 * - The flip opens the list upward when there is not room below and more room above. Both halves
 *   matter: without the second the list flips up into an even smaller gap near the top of the
 *   window.
 * - The clamps hold an 8px margin on all four sides, including after a flip: a flipped list near
 *   the top of the window would otherwise be positioned at a negative `top`, with its first rows
 *   above the viewport and unreachable.
 *
 * Height is not measured, it is computed from the option count (`filteredOptions.length * 30 + 8`,
 * plus 36 for a search box, capped at 220), and `filteredOptions.length` is a dependency of the
 * callback, so typing a filter re-runs the whole calculation with a smaller list. Filtering can
 * therefore un-flip a list that opened upward; the last cases cover it.
 *
 * happy-dom has no layout, so the trigger's rect is assigned and the viewport stubbed. Without
 * both, every comparison here reads `0 - 0 < 0` and each case would pass while asserting
 * nothing. The first measurement is deferred by a `setTimeout(0)`, so each case yields a
 * macrotask before reading.
 */
import { Dropdown, type DropdownOption } from '@renderer/components/dropdown';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const OPTIONS: DropdownOption[] = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
  { value: 'c', label: 'Gamma' }
];

/** Ten options, to reach the 220px height cap. */
const MANY: DropdownOption[] = Array.from({ length: 10 }, (_, i) => ({
  value: `v${i}`,
  label: `Option ${i}`
}));

const rect = (r: { left: number; top: number; width: number; height: number }) =>
  ({
    left: r.left,
    top: r.top,
    right: r.left + r.width,
    bottom: r.top + r.height,
    width: r.width,
    height: r.height,
    x: r.left,
    y: r.top,
    toJSON: () => ({})
  }) as DOMRect;

beforeEach(() => {
  vi.stubGlobal('innerWidth', 1000);
  vi.stubGlobal('innerHeight', 800);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * The portal root, found by walking up from an option row rather than by matching its class:
 * the class list is styling and `dropdown.client.test.tsx` deliberately does not assert on it, while
 * "the element two levels above a row" is structural.
 */
const panel = (label = 'Alpha') =>
  screen.getByRole('button', { name: label }).parentElement!.parentElement!;

/** The macrotask the first measurement is deferred by. */
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const at = (label?: string) => {
  const { top, left, width } = panel(label).style;
  return { top, left, width };
};

interface Options {
  trigger?: { left: number; top: number; width: number; height: number };
  options?: DropdownOption[];
  searchable?: boolean;
  viewport?: { width?: number; height?: number };
  hostOverflow?: string;
}

/** Opens the dropdown with the trigger's rect and the viewport both controlled. */
async function open(opts: Options = {}) {
  const {
    trigger: triggerBox = { left: 100, top: 300, width: 120, height: 24 },
    options = OPTIONS,
    searchable = false,
    viewport,
    hostOverflow
  } = opts;
  if (viewport?.width) vi.stubGlobal('innerWidth', viewport.width);
  if (viewport?.height) vi.stubGlobal('innerHeight', viewport.height);

  const onChange = vi.fn();
  const { container } = render(
    <div style={hostOverflow ? { overflow: hostOverflow } : undefined} data-host>
      <Dropdown
        options={options}
        onChange={onChange}
        placeholder="Pick"
        searchable={searchable}
        data-testid="dd"
      />
    </div>
  );
  // The container div is what `containerRef` points at — the dropdown's own wrapper.
  screen.getByTestId('dd').getBoundingClientRect = () => rect(triggerBox);

  const trigger = screen.getByRole('button', { name: 'Pick' });
  // Two acts, not one: the effect that schedules the measurement does not run until the first
  // act flushes, so a `setTimeout(0)` awaited inside that same act is registered FIRST and
  // resolves before the component's — leaving the initial `{top: 0, left: 0, width: 0}` in place
  // and every assertion below reading '0px'.
  await act(async () => {
    fireEvent.click(trigger);
  });
  await settle();
  return { trigger, host: container.querySelector('[data-host]') as HTMLElement };
}

describe('Dropdown — the resting position', () => {
  it('hangs below the trigger, left-aligned, with a 4px gap', async () => {
    // Trigger spans x 100–220, y 300–324 in a 1000×800 viewport; three options estimate to
    // 3*30+8 = 98 tall, which fits below.
    await open();

    expect(at()).toEqual({ top: '328px', left: '100px', width: '160px' });
  });

  it('never renders narrower than 160px, however small the trigger', async () => {
    // The floor. The query toolbar's triggers are ~90px, and a list that narrow truncates
    // every label it contains.
    await open({ trigger: { left: 100, top: 300, width: 20, height: 24 } });

    expect(at().width).toBe('160px');
  });

  it('adds 40px of breathing room to a mid-sized trigger', async () => {
    // Between the floor and the ceiling the list is deliberately WIDER than its trigger, so a
    // label that just fit the button is not clipped in the list.
    await open({ trigger: { left: 100, top: 300, width: 200, height: 24 } });

    expect(at().width).toBe('240px');
  });

  it('never renders wider than 300px, however wide the trigger', async () => {
    await open({ trigger: { left: 100, top: 300, width: 500, height: 24 } });

    expect(at().width).toBe('300px');
  });
});

describe('Dropdown — staying inside the window', () => {
  it('pulls a list back from the right edge', async () => {
    // A 160px list opening at x 900 would end at 1060. It is moved to 1000 - 160 - 8.
    await open({ trigger: { left: 900, top: 300, width: 120, height: 24 } });

    expect(at().left).toBe('832px');
  });

  it('holds an 8px margin at the left edge', async () => {
    await open({ trigger: { left: 2, top: 300, width: 120, height: 24 } });

    expect(at().left).toBe('8px');
  });

  it('prefers the left margin when the list cannot fit either way', async () => {
    // A viewport narrower than the list itself: the right-edge clamp pushes `left` negative
    // and the left clamp then wins, so the list starts on screen and overflows to the right
    // rather than starting off it.
    await open({
      trigger: { left: 10, top: 300, width: 120, height: 24 },
      viewport: { width: 120 }
    });

    expect(at().left).toBe('8px');
  });

  it('opens UPWARD when there is no room below and more room above', async () => {
    // The flip. Trigger at y 700–724 leaves 76px below and 700 above, against a 98px estimate,
    // so the list is placed at 700 - 98 - 4.
    await open({ trigger: { left: 100, top: 700, width: 120, height: 24 } });

    expect(at().top).toBe('598px');
  });

  it('stays below when there is no room either way but more below', async () => {
    // The second half of the flip condition (`spaceAbove > spaceBelow`). Near the TOP of the
    // window, flipping up would move the list into an even smaller gap — so it stays below and
    // takes the else-branch clamp instead.
    await open({
      trigger: { left: 100, top: 10, width: 120, height: 24 },
      viewport: { height: 130 }
    });

    // Clamped to `viewportHeight - estimatedHeight - 8` = 130 - 98 - 8, not flipped to a
    // negative top above the trigger.
    expect(at().top).toBe('24px');
  });

  it('holds an 8px margin at the top after a flip', async () => {
    // A flip computed from a small `spaceAbove` lands at a negative `top`, which would put the
    // first rows of the list above the viewport where they cannot be clicked.
    await open({
      trigger: { left: 100, top: 50, width: 120, height: 24 },
      viewport: { height: 120 }
    });

    expect(at().top).toBe('8px');
  });
});

describe('Dropdown — the height estimate', () => {
  it('reserves room for the search box, which can be what forces a flip', async () => {
    // 36px for the filter row. This trigger has 130px below it: three options fit (98) and the
    // same three with a search box do not (134), so the search box alone decides the direction.
    await open({
      trigger: { left: 100, top: 300, width: 120, height: 24 },
      viewport: { height: 454 }
    });
    expect(at().top).toBe('328px');

    // cleanup() first: a second render into a live container fails on "found multiple
    // elements" rather than on the comparison.
    cleanup();
    await open({
      trigger: { left: 100, top: 300, width: 120, height: 24 },
      viewport: { height: 454 },
      searchable: true
    });
    // Flipped: 300 - 134 - 4.
    expect(at().top).toBe('162px');
  });

  it('caps the estimate at 220px however many options there are', async () => {
    // The list scrolls past that, so estimating the true height would flip a long list upward
    // over a trigger with plenty of room for the scrolling box that actually renders.
    await open({ options: MANY, trigger: { left: 100, top: 500, width: 120, height: 24 } });

    // 10 options would estimate to 308 and flip; capped at 220 they fit below 524 in an 800
    // viewport (524 + 4 + 220 = 748 < 792).
    expect(at('Option 0').top).toBe('528px');
  });

  it('re-measures when a filter shortens the list', async () => {
    // `filteredOptions.length` is a dependency of the callback, so typing re-runs the whole
    // calculation. Here it un-flips the list: ten options (capped at 220 + 36 for the search
    // box) do not fit below, one option (30 + 8 + 36 = 74) does.
    await open({
      options: MANY,
      searchable: true,
      trigger: { left: 100, top: 400, width: 120, height: 24 },
      viewport: { height: 600 }
    });
    // Flipped: spaceBelow is 176 against a capped 220 estimate, so 400 - 220 - 4.
    expect(at('Option 0').top).toBe('176px');

    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText('Filter...'), { target: { value: 'Option 7' } });
    });
    await settle();

    expect(at('Option 7').top).toBe('428px');
  });
});

describe('Dropdown — keeping up with the trigger', () => {
  it('re-measures on a window resize', async () => {
    const { trigger } = await open();
    expect(at().left).toBe('100px');

    screen.getByTestId('dd').getBoundingClientRect = () =>
      rect({ left: 900, top: 300, width: 120, height: 24 });
    await act(async () => {
      fireEvent(window, new Event('resize'));
    });

    expect(at().left).toBe('832px');
    expect(trigger).toBeInTheDocument();
  });

  it('re-measures on a scroll anywhere in the document', async () => {
    // Registered with `capture: true` on `window`, which is what lets a scroll inside a panel
    // reach it — a non-bubbling scroll event still traverses the capture phase.
    const { host } = await open({ hostOverflow: 'auto' });

    screen.getByTestId('dd').getBoundingClientRect = () =>
      rect({ left: 100, top: 120, width: 120, height: 24 });
    await act(async () => {
      host.dispatchEvent(new Event('scroll'));
    });

    expect(at().top).toBe('148px');
  });
});
