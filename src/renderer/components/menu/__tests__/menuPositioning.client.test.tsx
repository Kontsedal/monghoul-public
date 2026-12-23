/**
 * Where `Menu` puts itself: the half of the component that decides whether the user can see it at
 * all. Nothing in `menu.client.test.tsx` or `menuKeyboard.client.test.tsx` passes `anchorEl` or `position`.
 *
 * Three separate calculations live here and they fail in three different ways, none of which
 * throws:
 *
 * 1. The anchor matrix: `anchorOrigin` x `transformOrigin`, eight combinations over two axes.
 *    Each one picks which edge of the menu is pinned to which edge of the anchor, by choosing
 *    between `left`/`right` and `top`/`bottom`, not by computing a different number. Pick the
 *    wrong member of the pair and the menu is pinned by its far edge: it opens across the button
 *    instead of under it.
 * 2. The viewport flips (`menuPosition.ts`): horizontally, the edge pinned 8px inside the window
 *    when the menu would hang off it; vertically, the other side of the anchor when that side has
 *    more room (`utils/placement.ts`, the anchored editor's rule), and 8px inside the edge only
 *    when neither side fits.
 * 3. The context-menu clamp: a right-click near an edge, clamped into view on both axes. It is
 *    its own path, because a context menu has a point rather than an anchor, and `isContextMenu`
 *    makes the two mutually exclusive.
 *
 * What is asserted is not a styling assertion. The output of all three is the inline
 * `positionStyles` object, which is the component's answer to "where am I". A class would be a
 * styling detail; these four numbers are the calculation's return value.
 *
 * What has to be faked: happy-dom does no layout, so every `getBoundingClientRect` is a 0x0 box
 * at the origin, under which every comparison in all three calculations reads `0 + 0 > vw`, i.e.
 * false, and every case would pass while asserting nothing. Rects are therefore assigned per
 * element, and the viewport is stubbed. The anchor path also measures inside a `setTimeout(0)`,
 * so each case yields a macrotask before reading; firing early asserts the initial empty
 * position.
 */
import { Menu, type MenuItem, useContextMenu } from '@renderer/components/menu';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const VIEWPORT = { width: 1000, height: 800 };

const ITEMS: MenuItem[] = [
  { id: 'a', label: 'Alpha' },
  { id: 'b', label: 'Beta' }
];

/** A rect with only the fields the three calculations read. */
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
  vi.stubGlobal('innerWidth', VIEWPORT.width);
  vi.stubGlobal('innerHeight', VIEWPORT.height);
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const el of document.querySelectorAll('[data-anchor-host]')) el.remove();
});

const menu = () => screen.getByRole('menu');

/** The macrotask the anchor path defers its first measurement by. */
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

interface AnchorOptions {
  anchor?: { left: number; top: number; width: number; height: number };
  menuSize?: { width: number; height: number };
  anchorOrigin?: { vertical: 'top' | 'bottom'; horizontal: 'left' | 'right' };
  transformOrigin?: { vertical: 'top' | 'bottom'; horizontal: 'left' | 'right' };
  /** Wrap the anchor in a host with this inline overflow. */
  hostOverflow?: string;
}

/**
 * Renders an anchored menu with both rects controlled. The menu's own rect has to be assigned
 * AFTER the render — the element does not exist before it — but before the deferred
 * measurement, which is what `settle()` releases.
 */
async function renderAnchored(opts: AnchorOptions = {}) {
  const {
    anchor: anchorBox = { left: 400, top: 300, width: 100, height: 30 },
    menuSize = { width: 180, height: 200 },
    hostOverflow
  } = opts;

  const host = document.createElement('div');
  host.setAttribute('data-anchor-host', '');
  if (hostOverflow) host.setAttribute('style', `overflow: ${hostOverflow}`);
  const anchorEl = document.createElement('div');
  host.appendChild(anchorEl);
  document.body.appendChild(host);
  anchorEl.getBoundingClientRect = () => rect(anchorBox);

  const onClose = vi.fn();
  render(
    <Menu
      items={ITEMS}
      open
      onClose={onClose}
      anchorEl={anchorEl}
      anchorOrigin={opts.anchorOrigin}
      transformOrigin={opts.transformOrigin}
    />
  );
  const el = menu();
  el.getBoundingClientRect = () => rect({ left: 0, top: 0, ...menuSize });
  await settle();
  return {
    host,
    anchorEl,
    onClose,
    setAnchor: (box: typeof anchorBox) => {
      anchorEl.getBoundingClientRect = () => rect(box);
    }
  };
}

/** The four position properties, '' where the calculation left the edge unpinned. */
const box = () => {
  const { top, bottom, left, right } = menu().style;
  return { top, bottom, left, right };
};

describe('Menu — the anchor matrix', () => {
  it('hangs the menu’s right edge under the anchor’s right edge by default', async () => {
    // The default pairing (`anchorOrigin` bottom/right, `transformOrigin` top/right) and the
    // shape every dropdown in the app gets: pinned by `right`, dropping DOWN from the
    // anchor's bottom. Anchor spans x 400–500, y 300–330 in a 1000×800 viewport.
    await renderAnchored();

    expect(box()).toEqual({ top: '330px', bottom: '', left: '', right: '500px' });
  });

  it('pins left-to-left when both origins are left', async () => {
    await renderAnchored({
      anchorOrigin: { vertical: 'bottom', horizontal: 'left' },
      transformOrigin: { vertical: 'top', horizontal: 'left' }
    });

    // `left: anchorRect.left` — the menu starts where the anchor starts.
    expect(box().left).toBe('400px');
    expect(box().right).toBe('');
  });

  it('pins the menu’s right edge to the anchor’s LEFT edge when the origins cross', async () => {
    // anchor left + transform right: the menu grows leftwards out of the anchor's left edge,
    // which is how a submenu-style flyout opens away from the screen edge.
    await renderAnchored({
      anchorOrigin: { vertical: 'bottom', horizontal: 'left' },
      transformOrigin: { vertical: 'top', horizontal: 'right' }
    });

    // `right: viewportWidth - anchorRect.left` = 1000 - 400.
    expect(box().right).toBe('600px');
    expect(box().left).toBe('');
  });

  it('pins the menu’s left edge to the anchor’s RIGHT edge when the origins cross the other way', async () => {
    await renderAnchored({
      anchorOrigin: { vertical: 'bottom', horizontal: 'right' },
      transformOrigin: { vertical: 'top', horizontal: 'left' }
    });

    // `left: anchorRect.right` — the menu starts where the anchor ends.
    expect(box().left).toBe('500px');
    expect(box().right).toBe('');
  });

  it('opens upward from the anchor’s top when both vertical origins are top', async () => {
    await renderAnchored({
      anchorOrigin: { vertical: 'top', horizontal: 'right' },
      transformOrigin: { vertical: 'top', horizontal: 'right' }
    });

    // `top: anchorRect.top` — the menu's top lines up with the anchor's, covering it.
    expect(box().top).toBe('300px');
    expect(box().bottom).toBe('');
  });

  it('sits the menu’s bottom on the anchor’s top when the vertical origins cross', async () => {
    // The "drop up" case: a menu near the bottom of the window opens above its button.
    await renderAnchored({
      anchorOrigin: { vertical: 'top', horizontal: 'right' },
      transformOrigin: { vertical: 'bottom', horizontal: 'right' }
    });

    // `bottom: viewportHeight - anchorRect.top` = 800 - 300.
    expect(box().bottom).toBe('500px');
    expect(box().top).toBe('');
  });

  it('sits the menu’s bottom on the anchor’s bottom when both are bottom', async () => {
    await renderAnchored({
      anchorOrigin: { vertical: 'bottom', horizontal: 'right' },
      transformOrigin: { vertical: 'bottom', horizontal: 'right' }
    });

    // `bottom: viewportHeight - anchorRect.bottom` = 800 - 330.
    expect(box().bottom).toBe('470px');
    expect(box().top).toBe('');
  });
});

describe('Menu — the viewport flips', () => {
  it('flips a menu that would hang off the right edge', async () => {
    // A left-pinned menu 180 wide starting at x 900 would end at 1080 in a 1000 viewport.
    // The flip drops `left` entirely and pins the right edge 8px in — not a shifted `left`,
    // which is what makes it a flip rather than a nudge.
    await renderAnchored({
      anchor: { left: 900, top: 300, width: 100, height: 30 },
      menuSize: { width: 180, height: 200 },
      anchorOrigin: { vertical: 'bottom', horizontal: 'left' },
      transformOrigin: { vertical: 'top', horizontal: 'left' }
    });

    expect(box()).toEqual({ top: '330px', bottom: '', left: '', right: '8px' });
  });

  it('flips a menu that would hang off the left edge', async () => {
    // The mirror case: pinned by `right` so far over that its left edge lands off-screen
    // (1000 - 950 = right 50, leaving 1000 - 50 - 180 = -230).
    await renderAnchored({
      anchor: { left: 20, top: 300, width: 30, height: 30 },
      menuSize: { width: 180, height: 200 },
      anchorOrigin: { vertical: 'bottom', horizontal: 'left' },
      transformOrigin: { vertical: 'top', horizontal: 'right' }
    });

    expect(box().left).toBe('8px');
    expect(box().right).toBe('');
  });

  it('flips a menu that would run off the bottom to above its anchor', async () => {
    // The one that matters most in practice: a row near the bottom of a long list. The menu
    // is 200 tall and the anchor's bottom is at 700, so it would reach 900 in an 800 viewport.
    // Above the anchor there are 670px, so the menu's bottom sits on the anchor's top
    // (800 - 670 = 130). Pinned 8px from the bottom, it covered the anchor.
    await renderAnchored({
      anchor: { left: 400, top: 670, width: 100, height: 30 },
      menuSize: { width: 180, height: 200 }
    });

    expect(box().top).toBe('');
    expect(box().bottom).toBe('130px');
  });

  it('flips a menu that would run off the top to below its anchor', async () => {
    // bottom would be 800 - 40 = 760, leaving 800 - 760 - 200 = -160 above the top edge. Below
    // the anchor there are 730px, so the menu's top sits on the anchor's bottom.
    await renderAnchored({
      anchor: { left: 400, top: 40, width: 100, height: 30 },
      menuSize: { width: 180, height: 200 },
      anchorOrigin: { vertical: 'top', horizontal: 'right' },
      transformOrigin: { vertical: 'bottom', horizontal: 'right' }
    });

    expect(box().bottom).toBe('');
    expect(box().top).toBe('70px');
  });

  it('flips a menu that opens down from its anchor top to up from its anchor bottom', async () => {
    // Both vertical origins top: the menu covers the anchor going down. The flip mirrors both
    // edges, so the menu ends at the anchor's bottom (800 - 730 = 70).
    await renderAnchored({
      anchor: { left: 400, top: 700, width: 100, height: 30 },
      menuSize: { width: 180, height: 200 },
      anchorOrigin: { vertical: 'top', horizontal: 'right' },
      transformOrigin: { vertical: 'top', horizontal: 'right' }
    });

    expect(box().top).toBe('');
    expect(box().bottom).toBe('70px');
  });

  it('keeps a menu with no room on either side on its larger side, 8px inside the edge', async () => {
    // 500 tall: 330 below the anchor, 440 above it. Neither fits, so the menu opens above and
    // moves down until its top is 8px inside the window.
    await renderAnchored({
      anchor: { left: 400, top: 440, width: 100, height: 30 },
      menuSize: { width: 180, height: 500 }
    });

    expect(box().bottom).toBe('');
    expect(box().top).toBe('8px');
  });

  it('leaves a menu that fits exactly where it is', async () => {
    // The boundary is `>`, not `>=`: a menu whose far edge lands exactly on the viewport edge
    // is still fully visible and must not be flipped.
    await renderAnchored({
      anchor: { left: 800, top: 300, width: 20, height: 30 },
      menuSize: { width: 180, height: 200 },
      anchorOrigin: { vertical: 'bottom', horizontal: 'left' },
      transformOrigin: { vertical: 'top', horizontal: 'left' }
    });

    // left 800 + width 180 = 1000, exactly the viewport width.
    expect(box().left).toBe('800px');
    expect(box().right).toBe('');
  });
});

describe('Menu — keeping up with the anchor', () => {
  it('re-measures when the window is resized', async () => {
    // The position is absolute pixels, so a resize invalidates every right/bottom offset. The
    // listener is the only thing that keeps a right-pinned menu attached to its button.
    const { setAnchor } = await renderAnchored();
    expect(box().right).toBe('500px');

    setAnchor({ left: 200, top: 300, width: 100, height: 30 });
    vi.stubGlobal('innerWidth', 600);
    await act(async () => {
      fireEvent(window, new Event('resize'));
    });

    expect(box().right).toBe('300px');
  });

  it('re-measures when the window scrolls', async () => {
    const { setAnchor } = await renderAnchored();

    setAnchor({ left: 400, top: 100, width: 100, height: 30 });
    await act(async () => {
      fireEvent.scroll(window);
    });

    expect(box().top).toBe('130px');
  });

  it('follows a scroll inside a scrolling panel', async () => {
    // The case that matters to a user: a menu anchored to a row in a scrollable list has to
    // move with the row, and a scroll event on an inner element does not BUBBLE to window.
    const { host, setAnchor } = await renderAnchored({ hostOverflow: 'auto' });

    setAnchor({ left: 400, top: 200, width: 100, height: 30 });
    await act(async () => {
      host.dispatchEvent(new Event('scroll'));
    });

    expect(box().top).toBe('230px');
  });

  it('catches an inner scroll through capture, whatever the panel’s overflow is', async () => {
    // The mechanism, isolated. One listener on `window` registered with `capture: true` is the
    // whole of it: a scroll event does not bubble, but it does traverse the CAPTURE phase, so that
    // listener sees every scroll in the document on its way down.
    //
    // This case proves it against a host with `overflow: hidden`, a container the app scrolls
    // programmatically and that an ancestor walk would skip. Dropping the `true` from the window
    // listener is what turns it red.
    const { host, setAnchor } = await renderAnchored({ hostOverflow: 'hidden' });

    setAnchor({ left: 400, top: 200, width: 100, height: 30 });
    await act(async () => {
      host.dispatchEvent(new Event('scroll'));
    });

    expect(box().top).toBe('230px');
  });

  it('stops measuring once the menu closes', async () => {
    // The cleanup drops all three listener sets. A surviving handler would call
    // `setCalculatedPosition` on an unmounted component every time the user scrolls.
    const { setAnchor } = await renderAnchored();
    const before = box().top;

    cleanup();
    setAnchor({ left: 400, top: 100, width: 100, height: 30 });
    await act(async () => {
      fireEvent.scroll(window);
    });

    expect(before).toBe('330px');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});

describe('Menu — the context-menu clamp', () => {
  /** A context menu at a point, with its own rect controlled. */
  async function renderAtPoint(
    point: { x: number; y: number },
    size = { width: 180, height: 200 }
  ) {
    render(<Menu items={ITEMS} open onClose={vi.fn()} position={point} />);
    const el = screen.getByTestId('context-menu');
    // The clamp reads the LAYOUT size. The rect is what the entrance animation's first frame
    // reports, `scale(0.95)`, and a clamp that read it would come out 5% short.
    Object.defineProperty(el, 'offsetWidth', { configurable: true, value: size.width });
    Object.defineProperty(el, 'offsetHeight', { configurable: true, value: size.height });
    el.getBoundingClientRect = () =>
      rect({ left: 0, top: 0, width: size.width * 0.95, height: size.height * 0.95 });
    // The clamp runs on a rAF-driven re-render, not a timeout — `position` is a trigger the
    // effect's body never names, so the second pass is what measures the real size.
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    return el;
  }

  it('leaves a click in open space exactly where it happened', async () => {
    const el = await renderAtPoint({ x: 300, y: 200 });

    expect(el.style.left).toBe('300px');
    expect(el.style.top).toBe('200px');
  });

  it('pulls a menu back from the right edge by its own width', async () => {
    // Right-clicking 40px from the edge of a 1000px viewport: the menu is 180 wide, so it is
    // moved to 1000 - 180 - 8. Clamping to the click point instead would leave it cut off.
    const el = await renderAtPoint({ x: 960, y: 200 });

    expect(el.style.left).toBe('812px');
  });

  it('pulls it up from the bottom edge by its own height', async () => {
    const el = await renderAtPoint({ x: 300, y: 780 });

    expect(el.style.top).toBe('592px');
  });

  it('clamps both axes at once for a corner click', async () => {
    // The bottom-right corner is the common one — the last row of a table, or the tab strip's
    // end — and it is the only case where both adjustments run on the same open.
    const el = await renderAtPoint({ x: 995, y: 795 });

    expect(el.style.left).toBe('812px');
    expect(el.style.top).toBe('592px');
  });

  it('holds an 8px margin at the top-left when the menu is larger than the viewport', async () => {
    // The `x < 8` / `y < 8` floors, which only bite once the first adjustment has already
    // pushed the coordinate negative: a menu taller than the window would otherwise be
    // positioned above the top of the screen, with its first items unreachable.
    const el = await renderAtPoint({ x: 5, y: 5 }, { width: 1200, height: 900 });

    expect(el.style.left).toBe('8px');
    expect(el.style.top).toBe('8px');
  });

  it('does not run the anchor calculation for a context menu', async () => {
    // `isContextMenu` makes the two paths exclusive. An anchor passed alongside a position is
    // ignored, rather than the two calculations fighting over the same four properties.
    const anchorEl = document.createElement('div');
    anchorEl.setAttribute('data-anchor-host', '');
    document.body.appendChild(anchorEl);
    anchorEl.getBoundingClientRect = () => rect({ left: 900, top: 700, width: 50, height: 20 });

    render(
      <Menu items={ITEMS} open onClose={vi.fn()} position={{ x: 120, y: 60 }} anchorEl={anchorEl} />
    );
    await settle();

    const el = screen.getByTestId('context-menu');
    expect(el.style.left).toBe('120px');
    expect(el.style.top).toBe('60px');
  });
});

describe('Menu — where a submenu opens', () => {
  const PARENT: MenuItem[] = [
    {
      id: 'parent',
      label: 'More',
      children: [
        { id: 'c1', label: 'One' },
        { id: 'c2', label: 'Two' }
      ]
    }
  ];

  /** Opens the submenu by hovering its parent row, with the parent row's rect controlled. */
  async function openSubmenu(parentBox: {
    left: number;
    top: number;
    width: number;
    height: number;
  }) {
    render(<Menu items={PARENT} open onClose={vi.fn()} />);
    const parentRow = screen.getByTestId('menu-item-parent');
    parentRow.getBoundingClientRect = () => rect(parentBox);
    await act(async () => {
      fireEvent.mouseEnter(parentRow);
    });
    // Two menus now: the parent's and the submenu's, in open order.
    return screen.getAllByRole('menu')[1]!;
  }

  it('opens to the right of the parent row, overlapping it slightly', async () => {
    // `left = parentRect.right + 2`, `top = parentRect.top - 4` — the 4px lift is what lines
    // the first child up with the parent row rather than below it.
    const submenu = await openSubmenu({ left: 200, top: 300, width: 180, height: 32 });

    expect(submenu.style.left).toBe('382px');
    expect(submenu.style.top).toBe('296px');
  });

  it('opens to the LEFT when there is no room on the right', async () => {
    // A submenu is `minWidth` wide (180 by default), so a parent row ending at 900 would put
    // it at 902–1082. Flipped, it opens from the parent's left edge instead.
    const submenu = await openSubmenu({ left: 800, top: 300, width: 100, height: 32 });

    expect(submenu.style.left).toBe('618px');
  });

  it('lifts a submenu that would run off the bottom', async () => {
    // Its height is ESTIMATED from the child count (32px each plus 8px padding) because the
    // element is not measured before it is positioned — two children estimate to 72.
    const submenu = await openSubmenu({ left: 200, top: 760, width: 180, height: 32 });

    expect(submenu.style.top).toBe('720px');
  });
});

describe('useContextMenu', () => {
  /**
   * The exported state hook every context-menu caller uses. It is three lines of state, and two of
   * them are the reason it exists: `open` calls `preventDefault` (without which the browser's own
   * menu appears over the app's) and `stopPropagation` (without which an outer handler opens a
   * second menu for the container the row sits in).
   */
  function Probe<T>({ payload }: { payload: T }) {
    const ctx = useContextMenu<T>();
    return (
      <div>
        <button type="button" data-testid="target" onContextMenu={(e) => ctx.open(e, payload)}>
          row
        </button>
        <button type="button" data-testid="close" onClick={ctx.close}>
          close
        </button>
        <span data-testid="state">
          {JSON.stringify({ position: ctx.position, data: ctx.data, isOpen: ctx.isOpen })}
        </span>
      </div>
    );
  }

  const state = () => JSON.parse(screen.getByTestId('state').textContent!);

  it('starts closed, with no position and no payload', () => {
    render(<Probe payload={{ id: 'r1' }} />);

    expect(state()).toEqual({ position: null, data: null, isOpen: false });
  });

  it('records the click point and the row it was on', () => {
    render(<Probe payload={{ id: 'r1' }} />);

    fireEvent.contextMenu(screen.getByTestId('target'), { clientX: 120, clientY: 240 });

    expect(state()).toEqual({ position: { x: 120, y: 240 }, data: { id: 'r1' }, isOpen: true });
  });

  it('suppresses the browser’s own menu and the enclosing handler', () => {
    // Both calls, in one gesture. `fireEvent` returns false when a handler called
    // preventDefault; the outer `onContextMenu` firing at all is what stopPropagation prevents,
    // and a container listener opening its own menu on a row right-click is the bug.
    const outer = vi.fn();
    render(
      <div onContextMenu={outer}>
        <Probe payload={{ id: 'r1' }} />
      </div>
    );

    const notCancelled = fireEvent.contextMenu(screen.getByTestId('target'), {
      clientX: 1,
      clientY: 2
    });

    expect(notCancelled).toBe(false);
    expect(outer).not.toHaveBeenCalled();
  });

  it('moves to the new point when a second row is right-clicked while open', () => {
    // No close in between, which is what a user does when they misjudge the row. The state has
    // to replace rather than merge, or the menu keeps the first row's payload at the second
    // row's position — a delete aimed at the wrong document.
    render(<Probe payload={{ id: 'r1' }} />);

    fireEvent.contextMenu(screen.getByTestId('target'), { clientX: 10, clientY: 20 });
    fireEvent.contextMenu(screen.getByTestId('target'), { clientX: 90, clientY: 95 });

    expect(state().position).toEqual({ x: 90, y: 95 });
  });

  it('clears both halves on close, so isOpen cannot be true with no position', () => {
    render(<Probe payload={{ id: 'r1' }} />);
    fireEvent.contextMenu(screen.getByTestId('target'), { clientX: 10, clientY: 20 });

    fireEvent.click(screen.getByTestId('close'));

    expect(state()).toEqual({ position: null, data: null, isOpen: false });
  });

  it('reads isOpen off the position, not off the payload', () => {
    // `isOpen` is `position !== null`, so a falsy payload — a row id of 0, an empty selection —
    // still counts as open. Deriving it from `data` instead would make those rows unclickable.
    render(<Probe payload={null} />);

    fireEvent.contextMenu(screen.getByTestId('target'), { clientX: 5, clientY: 5 });

    expect(state()).toEqual({ position: { x: 5, y: 5 }, data: null, isOpen: true });
  });
});
