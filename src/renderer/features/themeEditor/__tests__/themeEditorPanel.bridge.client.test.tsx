/**
 * A bridge test: this bridge holds a seam nothing else in the stack can notice breaking.
 *
 * The seam is the Ctrl/Cmd+S listener. It is a `window` keydown handler, so it lives here and not
 * in the controller, and its correctness is entirely in its attach guard and its dependency
 * array. `isDirty` and `saveStatus` are read inside the handler, so dropping either dep leaves a
 * closure that saw `isDirty === false` forever, and Cmd+S silently stops working:
 *
 * - Types cannot catch it. The array is `unknown[]`.
 * - The controller test cannot. `api.handleSave()` is correct either way; what breaks is which
 *   values the listener closed over.
 * - Lint cannot. Biome does not check React dependency arrays.
 * - No browser journey reaches this panel.
 *
 * Every case asserts `defaultPrevented`. Narrowing the attach guard to `if (!isOpen) return` is
 * invisible to the save assertions: the listener becomes live on the choose step, but
 * `handleSave`'s own `if (!editing) return` swallows the call, so `createTheme` is absent either
 * way. The only thing left is the extra `preventDefault`: the app would start eating Cmd+S while
 * the user is browsing the theme grid.
 *
 * `vi.mock` on the tRPC client and on `@renderer/platform/client` is deliberate, as in
 * `appMenuDrawer.bridge.client.test.tsx` and `platform.client.test.ts`: a bridge's job is the React
 * wiring, so there is nothing left to inject, and the root's `deps.trpc` is the module-level
 * vanilla client. The theme side is not mocked: the real `ThemeProvider` renders and the real
 * `registerThemeCommands` / `publishCurrentTheme` path carries it into olas, which is what
 * `ServiceBridge` does in the app.
 */
import { DrawerProvider } from '@renderer/contexts/drawerContext';
import {
  __resetServicesForTest,
  publishCurrentTheme,
  publishOpenDrawers,
  registerThemeCommands
} from '@renderer/platform/services';
import { ThemeProvider } from '@renderer/theme/context';
import { getDefaultTheme } from '@renderer/theme/defaults';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createTheme = vi.fn(async (_vars: unknown) => ({ id: 'created' }));

// The vanilla client `createAppRoot` injects as `deps.trpc`. Mocked so a save does
// not reach for a sidecar port that no unit test has discovered.
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    themes: {
      create: { mutate: (vars: unknown) => createTheme(vars) },
      update: { mutate: vi.fn() },
      delete: { mutate: vi.fn() }
    },
    system: { writeFile: { mutate: vi.fn() }, readFile: { query: vi.fn() } }
  }
}));

// `ThemeProvider` and `ChooseBase` both read through the hooks client.
import { ThemeEditorPanel } from '@renderer/features/themeEditor/index';

const DARK = getDefaultTheme('monghoul-dark');

/**
 * Mounts the panel and drains the root's in-flight queries inside `act`. `render` returns as soon
 * as React commits, but `ThemeProvider` and the panel's own font read are still in flight, and
 * those promises resolve after the test body has returned, re-rendering `ThemeEditorPanelBound`
 * and `FontPicker` outside `act`.
 */
async function renderPanel() {
  const { wrapper: HarnessWrapper, root } = testHarness();
  // What `ServiceBridge` publishes: the drawer stack and the active theme.
  publishOpenDrawers(['theme-editor']);
  publishCurrentTheme(DARK);
  // `previewTheme` has to keep the published value moving, as the provider does —
  // that is what re-renders the panel while the user edits.
  registerThemeCommands({
    setActiveTheme: vi.fn(async (_id: string) => {}),
    refreshThemes: vi.fn(async () => {}),
    previewTheme: (theme) => {
      if (theme) publishCurrentTheme(theme);
    }
  });

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <HarnessWrapper>
        <ThemeProvider>
          <DrawerProvider>{children}</DrawerProvider>
        </ThemeProvider>
      </HarnessWrapper>
    );
  }

  render(<ThemeEditorPanel />, { wrapper: Wrapper });
  await act(async () => {
    await root.waitForIdle();
  });
}

/**
 * Walk the real UI into the refine step: a card click applies the theme, so editing goes through
 * the card's "…" menu and Customize a copy.
 *
 * The `settle()`s are not decoration. Opening the menu arms its listeners on a zero timeout, and
 * entering refine mounts two `FontPicker`s whose `loadSystemFonts().then(setFonts)` is a bare
 * promise the olas root knows nothing about. `waitForIdle()` cannot see it, so these are the
 * places in the file that need a plain flush rather than a drain.
 */
async function customizeTheDarkTheme() {
  fireEvent.click(screen.getByLabelText(`Theme actions for ${DARK.name}`));
  await settle();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Customize a copy' }));
  await settle();
}

/** A refine session made dirty through the name field. */
async function editTheDarkTheme() {
  await customizeTheDarkTheme();
  fireEvent.change(screen.getByLabelText('Theme name'), { target: { value: 'Midnight' } });
  await settle();
}

/** One macrotask inside `act`, which drains every pending microtask with it. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

/**
 * Returns the event, because the listener leaves two observable traces and only one of them is
 * the save. `preventDefault` fires whenever the listener is attached, even when the inner guard
 * then declines, so it is the only thing that can see the attach guard narrow. `handleSave`'s own
 * `if (!editing) return` would absorb the difference in a save-only assertion.
 */
function pressSave(init: KeyboardEventInit = { metaKey: true }): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 's',
    bubbles: true,
    cancelable: true,
    ...init
  });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

describe('ThemeEditorPanel bridge — Cmd+S saves what is on screen', () => {
  beforeEach(() => {
    __resetServicesForTest();
    createTheme.mockClear();
  });

  afterEach(() => {
    // The service signals are module-level, so they outlive a render — and writing them under
    // a mounted panel is a React update outside `act`, so unmount first. RTL's auto-cleanup
    // runs after this hook, not before it (vitest stacks `afterEach` in reverse).
    cleanup();
    __resetServicesForTest();
  });

  it('saves the dirty draft, and swallows the browser default', async () => {
    await renderPanel();
    await editTheDarkTheme();

    const event = pressSave();

    // Fails with `isDirty` dropped from the effect's deps: the listener attached
    // while the draft was clean and its closure still says so.
    expect(createTheme).toHaveBeenCalledTimes(1);
    const [vars] = createTheme.mock.calls[0] as [{ name: string }];
    expect(vars.name).toBe('Midnight');
    expect(event.defaultPrevented).toBe(true);

    // The save is a mutation: let it land before the case ends, or its `saveStatus` write
    // re-renders an unmounting panel outside `act`.
    await settle();
  });

  it('swallows the keystroke but saves nothing when the draft is clean', async () => {
    await renderPanel();
    // Opening the editor is not an edit — but it does mount the refine step, so the font read
    // it kicks off has to land before the case ends. See `customizeTheDarkTheme`.
    await customizeTheDarkTheme();

    const event = pressSave();

    // Attached, so the browser default still goes — the inner guard is what
    // declines. Both halves matter: this is the state the choose-step case below is
    // distinguished *from*.
    expect(event.defaultPrevented).toBe(true);
    expect(createTheme).not.toHaveBeenCalled();
  });

  it('is not listening at all on the choose step', async () => {
    await renderPanel();
    expect(screen.getByText('Themes')).toBeInTheDocument();

    const event = pressSave();

    // The only assertion that sees the attach guard narrow: with
    // `step !== 'refine' || !editingTheme` dropped the listener is live here and
    // eats Cmd+S, while the save stays absent either way because `handleSave`
    // returns on a null draft.
    expect(event.defaultPrevented).toBe(false);
    expect(createTheme).not.toHaveBeenCalled();
  });

  it('ignores a bare "s" and a modifier without the key', async () => {
    await renderPanel();
    await editTheDarkTheme();

    const bareS = pressSave({});
    const wrongKey = pressSave({ key: 'a', metaKey: true });

    expect(bareS.defaultPrevented).toBe(false);
    expect(wrongKey.defaultPrevented).toBe(false);
    expect(createTheme).not.toHaveBeenCalled();
  });

  it('accepts Ctrl+S as well as Cmd+S', async () => {
    await renderPanel();
    await editTheDarkTheme();

    const event = pressSave({ ctrlKey: true });

    expect(createTheme).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);

    // As above: the mutation's `saveStatus` write has to land inside the case.
    await settle();
  });

  it('detaches the listener once the panel closes', async () => {
    await renderPanel();
    await editTheDarkTheme();

    // What `DrawerContext` publishing an empty stack looks like to olas. `act`
    // because the write starts outside React, where `fireEvent` wraps its own —
    // which is exactly what `ServiceBridge`'s effect does in the app.
    act(() => publishOpenDrawers([]));
    const event = pressSave();

    expect(event.defaultPrevented).toBe(false);
    expect(createTheme).not.toHaveBeenCalled();
  });
});

/** A window keydown, like `pressSave` — returns the event so the guards are observable. */
function pressKey(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

describe('ThemeEditorPanel bridge — Ctrl+Z steps the editor history', () => {
  beforeEach(() => {
    __resetServicesForTest();
    createTheme.mockClear();
  });

  afterEach(() => {
    cleanup();
    __resetServicesForTest();
  });

  /** A refine session with one undoable colour edit made through the real hex field. */
  async function editThePrimaryColor() {
    await customizeTheDarkTheme();
    fireEvent.change(screen.getByTestId('theme-color-primary'), {
      target: { value: '#abcdef' }
    });
    await settle();
  }

  it('undoes the last colour edit and redoes it', async () => {
    await renderPanel();
    await editThePrimaryColor();
    expect(screen.getByTestId('theme-color-primary')).toHaveValue('#abcdef');

    const undo = pressKey({ key: 'z', ctrlKey: true });
    await settle();
    expect(undo.defaultPrevented).toBe(true);
    expect(screen.getByTestId('theme-color-primary')).toHaveValue(DARK.colors.primary as string);

    const redo = pressKey({ key: 'z', ctrlKey: true, shiftKey: true });
    await settle();
    expect(redo.defaultPrevented).toBe(true);
    expect(screen.getByTestId('theme-color-primary')).toHaveValue('#abcdef');
  });

  it('steps aside for a focused text field — the browser owns undo there', async () => {
    await renderPanel();
    await editThePrimaryColor();

    // Dispatched FROM the name input, as typing focus would: the guard reads `e.target`.
    const event = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    act(() => {
      screen.getByLabelText('Theme name').dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(false);
    expect(screen.getByTestId('theme-color-primary')).toHaveValue('#abcdef');
  });

  it('answers from a focused SLIDER — a range input has no field undo to protect', async () => {
    // A focused slider must answer: release the drag, press Ctrl+Z. The guard must not treat every
    // INPUT as a text field, or the gesture does nothing while the slider still holds focus.
    await renderPanel();
    await editThePrimaryColor();

    const event = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    act(() => {
      screen.getByTestId('theme-adjust-hue').dispatchEvent(event);
    });
    await settle();

    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByTestId('theme-color-primary')).toHaveValue(DARK.colors.primary as string);
  });

  it('is not listening on the choose step', async () => {
    await renderPanel();

    const event = pressKey({ key: 'z', ctrlKey: true });

    expect(event.defaultPrevented).toBe(false);
  });

  /**
   * Ctrl+Z dispatched from `element`, with a bubbling `window` listener attached for the
   * duration. The listener stands in for the aggregation builder's, which is on `window` too.
   */
  async function ctrlZFrom(element: Element) {
    const behind = vi.fn();
    window.addEventListener('keydown', behind);
    const event = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    act(() => {
      element.dispatchEvent(event);
    });
    await settle();
    window.removeEventListener('keydown', behind);
    return { event, behind };
  }

  it('keeps the key it takes, so one key press undoes one thing', async () => {
    // One key press must undo one thing: the theme edit and a pipeline edit in the query tab must
    // not be undone together.
    await renderPanel();
    await editThePrimaryColor();

    const { behind } = await ctrlZFrom(screen.getByTestId('theme-adjust-hue'));

    expect(screen.getByTestId('theme-color-primary')).toHaveValue(DARK.colors.primary as string);
    expect(behind).not.toHaveBeenCalled();
  });

  it('takes the key from inside the colour picker, which is a portal outside the panel', async () => {
    // The picker renders into `document.body`. A DOM `closest()` test would read it as outside the
    // panel, so after a drag Ctrl+Z would do nothing, or undo a pipeline edit behind the drawer.
    await renderPanel();
    await editThePrimaryColor();
    fireEvent.click(
      screen.getByRole('button', { name: /^primary color: .*Click to open picker$/ })
    );
    await settle();
    const picker = screen.getByRole('slider', { name: 'Color' });
    expect(screen.getByTestId('theme-editor-panel').contains(picker)).toBe(false);

    const { event, behind } = await ctrlZFrom(picker);

    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByTestId('theme-color-primary')).toHaveValue(DARK.colors.primary as string);
    expect(behind).not.toHaveBeenCalled();
  });

  it('steps aside when the focus is outside the panel', async () => {
    // The drawer is not modal. A key press from the query tab behind it belongs to the query tab.
    await renderPanel();
    await editThePrimaryColor();
    const outside = document.createElement('button');
    document.body.appendChild(outside);

    const { event, behind } = await ctrlZFrom(outside);
    outside.remove();

    expect(event.defaultPrevented).toBe(false);
    expect(screen.getByTestId('theme-color-primary')).toHaveValue('#abcdef');
    expect(behind).toHaveBeenCalledTimes(1);
  });
});
