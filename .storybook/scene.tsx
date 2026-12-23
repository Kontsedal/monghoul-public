/**
 * `<Scene>`: the whole app, driven into the state a story is about. A component story proves only
 * that a component renders hand-written props; it cannot show the layout around it, and it keeps
 * looking right after the code that builds those props breaks. So every story renders `App` with
 * its own data and a short list of steps.
 *
 * The steps use the app's own paths: `command()` goes through `KeybindingProvider.executeCommand`,
 * `modal()` through `useModals().openModal` and the modal registry, `drawer()` through the drawer
 * context. So a scene breaks when the real path breaks. A `click` step covers states with no
 * programmatic path and waits for its selector, because the app paints in several passes.
 *
 * `window.__SCENE_READY__` is lowered on the first render and raised once the steps are done, the
 * editor has settled and a frame has passed. `scripts/storybook/storybook-shot.ts` waits on it.
 */

import App from '@renderer/app';
import { type DrawerId, useDrawer } from '@renderer/contexts/drawerContext';
import DetachedWindow from '@renderer/detachedWindow';
import { type ConfirmOptions, useConfirm } from '@renderer/features/modals/prompts/confirmModal';
import { useMutationReview } from '@renderer/features/modals/prompts/mutationReview';
import type { CommandId } from '@renderer/keybindings/types';
import { useKeybindings } from '@renderer/keybindings/useKeybindings';
import type {
  MutationReviewChoice,
  MutationReviewView
} from '@renderer/platform/services/mutationReview';
import { MODAL_CONTROLLER_LOADERS } from '@renderer/workspace/modals/controllerCatalog';
import type { ModalPropsMap } from '@renderer/workspace/modals/modalProps';
import { useModals } from '@renderer/workspace/modals/modalSystem';
import { loadRegistryModal } from '@renderer/workspace/modals/registry';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { expectConsoleErrors } from './fixtures/expectedErrors';
import { clickWhenEnabled } from './sceneClick';

export type SceneStep =
  | { kind: 'command'; id: CommandId }
  | { kind: 'modal'; id: keyof ModalPropsMap; props: Record<string, unknown> }
  | { kind: 'drawer'; id: DrawerId }
  | { kind: 'waitFor'; selector: string }
  | { kind: 'click'; selector: string }
  | { kind: 'rightClick'; selector: string }
  | { kind: 'doubleClick'; selector: string }
  | { kind: 'hover'; selector: string }
  | { kind: 'focus'; selector: string }
  | { kind: 'press'; selector: string; key: string; shiftKey: boolean; altKey: boolean }
  | { kind: 'scrollTo'; selector: string }
  | { kind: 'fill'; selector: string; value: string }
  | { kind: 'editorType'; text: string }
  | { kind: 'editorKeys'; text: string }
  | { kind: 'editorCaret'; lineNumber: number; column: number }
  | { kind: 'editorSelect'; from: [number, number]; to: [number, number] }
  | { kind: 'editorAction'; action: string }
  | { kind: 'confirm'; options: ConfirmOptions }
  | { kind: 'mutationReview'; view: MutationReviewView }
  | { kind: 'wait'; ms: number };

/** Run one of the app's keyboard commands, through the dispatcher the shortcut uses. */
export const command = (id: CommandId): SceneStep => ({ kind: 'command', id });

/**
 * Open a registry modal. Generic over the id so the props are checked against `ModalPropsMap` —
 * the same contract every real `openModal` call site is held to.
 */
export const modal = <K extends keyof ModalPropsMap>(
  id: K,
  props: ModalPropsMap[K]
): SceneStep => ({
  kind: 'modal',
  id,
  props: props as Record<string, unknown>
});

/**
 * Raise a confirmation dialog, the only way to photograph one: `ConfirmProvider` mounts above
 * `ModalProvider` and is not in the registry, so `modal()` cannot reach it. The promise is not
 * awaited: it resolves when the user answers, and pending is what holds the dialog open.
 */
export const confirm = (options: ConfirmOptions): SceneStep => ({ kind: 'confirm', options });

/**
 * Raise the review of a grid batch. Its provider answers its caller, so
 * `modal()` cannot reach it either, and the promise stays pending for the same reason.
 */
export const mutationReview = (view: MutationReviewView): SceneStep => ({
  kind: 'mutationReview',
  view
});

export const drawer = (id: DrawerId): SceneStep => ({ kind: 'drawer', id });
export const click = (selector: string): SceneStep => ({ kind: 'click', selector });

/**
 * Open a context menu, the way the mouse does.
 *
 * The sidebar's row menus have no programmatic seam — every one of them hangs off an
 * `onContextMenu` handler — and their contents depend on the row: write protection on a
 * connection changes which entries are offered, which is the thing worth photographing.
 */
export const rightClick = (selector: string): SceneStep => ({ kind: 'rightClick', selector });

/**
 * A real double click, for handlers that only listen for `dblclick`; two `click()`s never make one.
 * It sends the pair of clicks and then the `dblclick`, with coordinates, because a handler may read
 * `clientX` and `clientY`.
 */
export const doubleClick = (selector: string): SceneStep => ({ kind: 'doubleClick', selector });

export const hover = (selector: string): SceneStep => ({ kind: 'hover', selector });

/**
 * Put the focus on an element, for a control that shows on `:focus-within`. A still cannot show
 * `:hover`: `hover()` sends the pointer events a handler listens for, and no CSS state follows.
 */
export const focus = (selector: string): SceneStep => ({ kind: 'focus', selector });

/**
 * A key press on an element, for a handler that listens only for keys. It sends a bubbling,
 * cancelable `keydown`, which React listens for. The tree's cursor is the one way a still can show
 * a row's hover-only controls: the cursor's row carries `data-keyboard-focused`. Alt is for
 * Alt+Enter in the SQL grid.
 */
export const press = (
  selector: string,
  key: string,
  modifiers: { shiftKey?: boolean; altKey?: boolean } = {}
): SceneStep => ({
  kind: 'press',
  selector,
  key,
  shiftKey: modifiers.shiftKey ?? false,
  altKey: modifiers.altKey ?? false
});

/**
 * Scroll an element into view inside whatever container scrolls it, so a section below the fold can
 * be shot. `block: 'center'`, so the section shows with its heading and neighbours.
 */
export const scrollTo = (selector: string): SceneStep => ({ kind: 'scrollTo', selector });
export const fill = (selector: string, value: string): SceneStep => ({
  kind: 'fill',
  selector,
  value
});
export const wait = (ms: number): SceneStep => ({ kind: 'wait', ms });

/**
 * Wait until something matches the selector, for up to ten seconds, then fail the scene. For a
 * state that arrives on a timer the app owns: a tip shows 2 seconds after it is asked for, and the
 * dead-server banner shows after its third failed probe. A fixed `wait` guesses how long that
 * takes; this reads the page.
 */
export const waitFor = (selector: string): SceneStep => ({ kind: 'waitFor', selector });

/**
 * Type into the query editor the way a keyboard does.
 *
 * Monaco owns a hidden textarea and a view model that a `.value =` assignment knows nothing
 * about, so the only honest way to put characters in it is the editor's own `type` command —
 * which is what the keyboard reaches too, and what makes the completion widget fire on its own.
 */
export const typeInEditor = (text: string): SceneStep => ({ kind: 'editorType', text });

/**
 * Type into the editor as keyboard input, so a trigger character opens the completion list. Monaco
 * fires trigger characters only for typing whose source is `keyboard`; `typeInEditor` types as
 * `scene`, and a later `suggest()` is an explicit invoke that the stage editor answers with nothing
 * after a `.`.
 */
export const typeKeys = (text: string): SceneStep => ({ kind: 'editorKeys', text });

/**
 * Put the caret somewhere before typing, so a scene can show a completion deep inside a pipeline.
 * `column` is 1-based, as Monaco counts; `Infinity` means the end of the line.
 */
export const caret = (lineNumber: number, column: number): SceneStep => ({
  kind: 'editorCaret',
  lineNumber,
  column
});

/**
 * Select a span of the editor, from `[line, column]` to `[line, column]`, as Monaco counts (both
 * 1-based); a column of `Infinity` is the end of its line. A scene of a selection Run uses it.
 */
export const select = (from: [number, number], to: [number, number]): SceneStep => ({
  kind: 'editorSelect',
  from,
  to
});

/** Run one of Monaco's own actions, e.g. `editor.action.triggerSuggest`. */
export const editorAction = (action: string): SceneStep => ({ kind: 'editorAction', action });

/** Open the completion list where the caret is. */
export const suggest = (): SceneStep => editorAction('editor.action.triggerSuggest');

/*
 * Lowered at module scope, which is the part that matters. Storybook stamps `sb-show-main` when it
 * hands the story to React, not when React commits it, so a flag lowered in a component can still
 * be `undefined` when the shot tool checks, and `undefined !== false` reads as "no scene". Only the
 * story catalog imports this module. `Scene` lowers it again for a story swap without a reload.
 */
if (typeof window !== 'undefined') window.__SCENE_READY__ = false;

export function Scene({
  steps = [],
  expectEditor = false,
  detachedTabId,
  expectedErrors = []
}: {
  steps?: SceneStep[];
  /** The console errors this scene makes on purpose (`fixtures/expectedErrors.ts`). */
  expectedErrors?: readonly string[];
  /** Draw a detached window of this tab, not the main window. */
  detachedTabId?: string;
  /**
   * Whether this scene's active tab is a query tab, and so whether to wait for Monaco. Told rather
   * than sniffed: polling cannot tell "no editor" from "not mounted yet". `story.tsx` derives it
   * from the workspace fixture.
   */
  expectEditor?: boolean;
}): React.JSX.Element {
  /*
   * Lowered again for this story, during the first render, for a story swap without a page load. It
   * cannot replace the module-scope lower, which is the only one early enough for a fresh load.
   */
  useState(() => {
    window.__SCENE_READY__ = false;
    return null;
  });
  // A layout effect, so it is in place before the director's steps start.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a story's expected errors are fixed for its life; a new array each render must not swap the filter.
  useLayoutEffect(() => expectConsoleErrors(expectedErrors), []);

  return (
    <>
      {detachedTabId ? <DetachedWindow tabId={detachedTabId} /> : <App />}
      <Director steps={steps} expectEditor={expectEditor} />
    </>
  );
}

/**
 * Renders nothing; runs the steps once, after the app's first paint.
 *
 * Mounted as a SIBLING of `App` rather than around it so it sits inside the same provider stack
 * without adding a node to the layout — the drawers and the workspace measure their own heights,
 * and a wrapper div between them and the root is a layout change the app never has.
 */
function Director({ steps, expectEditor }: { steps: SceneStep[]; expectEditor: boolean }): null {
  const { openModal } = useModals();
  const { openDrawer } = useDrawer();
  const { executeCommand } = useKeybindings();
  const confirmFn = useConfirm();
  const showReview = useMutationReview();
  const ran = useRef(false);
  const unmounted = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: mount-only, deliberately — the steps are a SCRIPT that runs once, and re-running them on a re-render would re-open a modal a later step (or a person) has just closed. `openModal`/`openDrawer`/`executeCommand` are read at run time and `ran` guards StrictMode's double-invoke, so the empty array is the whole intent rather than an oversight.
  useEffect(() => {
    // StrictMode unmounts and mounts again, so a mount clears the mark its cleanup set.
    unmounted.current = false;
    const markUnmounted = () => {
      unmounted.current = true;
    };
    if (ran.current) return markUnmounted;
    ran.current = true;

    void runSteps(steps, {
      openModal,
      openDrawer,
      executeCommand,
      confirm: confirmFn,
      mutationReview: showReview
    })
      .then(() => settleEditor(expectEditor))
      /*
       * A rejection is dropped only when the scene or the document has gone, which is test
       * teardown: a step still waiting for an element then finds none. A rejection while the scene
       * is mounted is a broken scene and is rethrown, so `bun run shot` reports it.
       */
      .catch((error: unknown) => {
        if (unmounted.current || typeof document === 'undefined') return;
        throw error;
      })
      .finally(setReady);
    return markUnmounted;
  }, []);

  return null;
}

type Runner = {
  openModal: ReturnType<typeof useModals>['openModal'];
  openDrawer: (id: DrawerId) => void;
  executeCommand: (id: CommandId) => boolean;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  mutationReview: (view: MutationReviewView) => Promise<MutationReviewChoice>;
};

/**
 * Load every window that loads on its first open, so a step that opens one, by
 * `modal()` or by a click, shows it at once. The shot is taken when the steps end, and a window
 * still on its load would be missing from it. `document-diff` has no controller, so the scene's
 * own `modal()` ids are loaded too.
 */
async function loadWindows(steps: SceneStep[]): Promise<void> {
  const ids = new Set<string>(Object.keys(MODAL_CONTROLLER_LOADERS));
  for (const step of steps) if (step.kind === 'modal') ids.add(step.id);
  await Promise.all([...ids].map((id) => loadRegistryModal(id)));
}

async function runSteps(steps: SceneStep[], runner: Runner): Promise<void> {
  // The app's first paint is not its settled state: the shell renders, then the tab controllers
  // resolve, then the tab body mounts. A step that opens a modal about a tab has to come after
  // that, and this is the cheapest gate that reliably clears it.
  await Promise.all([settle(), loadWindows(steps)]);

  for (const step of steps) {
    switch (step.kind) {
      case 'command':
        runner.executeCommand(step.id);
        break;
      case 'modal':
        // The cast is what the overload cannot express: `SceneStep` has erased the pairing that
        // `modal()` checked at the call site, and re-parameterising the step union over every
        // modal id would make every list of steps generic for nothing.
        (runner.openModal as (id: string, props: Record<string, unknown>) => void)(
          step.id,
          step.props
        );
        break;
      case 'confirm':
        // Not awaited — see `confirm()` above.
        void runner.confirm(step.options);
        break;
      case 'mutationReview':
        // Not awaited, as `confirm` above.
        void runner.mutationReview(step.view);
        break;
      case 'drawer':
        runner.openDrawer(step.id);
        break;
      case 'waitFor':
        await waitForElement(step.selector);
        break;
      case 'click':
        await clickWhenEnabled(await waitForElement(step.selector), step.selector);
        break;
      case 'doubleClick': {
        const element = await waitForElement(step.selector);
        const { left, top, width, height } = element.getBoundingClientRect();
        const clientX = Math.round(left + width / 2);
        const clientY = Math.round(top + height / 2);
        const init = { bubbles: true, cancelable: true, clientX, clientY };
        element.dispatchEvent(new MouseEvent('mousedown', init));
        element.dispatchEvent(new MouseEvent('mouseup', init));
        element.dispatchEvent(new MouseEvent('click', init));
        element.dispatchEvent(new MouseEvent('mousedown', { ...init, detail: 2 }));
        element.dispatchEvent(new MouseEvent('mouseup', { ...init, detail: 2 }));
        element.dispatchEvent(new MouseEvent('click', { ...init, detail: 2 }));
        element.dispatchEvent(new MouseEvent('dblclick', { ...init, detail: 2 }));
        break;
      }
      case 'rightClick': {
        const element = await waitForElement(step.selector);
        const { left, top, width, height } = element.getBoundingClientRect();
        // Real coordinates: the menu positions itself at `clientX/clientY`, so a 0,0 event puts
        // it in the window's corner instead of beside the row it belongs to. A browser sends the
        // right button's mousedown and mouseup first, and a row that selects on mousedown must
        // see them.
        const init = {
          bubbles: true,
          cancelable: true,
          button: 2,
          buttons: 2,
          clientX: Math.round(left + Math.min(width / 2, 120)),
          clientY: Math.round(top + height / 2)
        };
        element.dispatchEvent(new MouseEvent('mousedown', init));
        element.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
        element.dispatchEvent(new MouseEvent('contextmenu', init));
        break;
      }
      case 'hover':
        dispatchHover(await waitForElement(step.selector));
        break;
      case 'focus':
        (await waitForElement(step.selector)).focus();
        break;
      case 'press':
        (await waitForElement(step.selector)).dispatchEvent(
          new KeyboardEvent('keydown', {
            key: step.key,
            shiftKey: step.shiftKey,
            altKey: step.altKey,
            bubbles: true,
            cancelable: true
          })
        );
        break;
      case 'scrollTo':
        (await waitForElement(step.selector)).scrollIntoView({
          block: 'center',
          behavior: 'instant'
        });
        break;
      case 'fill':
        setInputValue(await waitForElement<HTMLInputElement>(step.selector), step.value);
        break;
      case 'editorType':
        await withEditor((editor) => {
          editor.focus();
          editor.trigger('scene', 'type', { text: step.text });
        });
        break;
      case 'editorKeys':
        await withEditor((editor) => {
          editor.focus();
          editor.trigger('keyboard', 'type', { text: step.text });
        });
        break;
      case 'editorCaret':
        await withEditor((editor) => {
          editor.focus();
          const model = editor.getModel();
          const column =
            step.column === Number.POSITIVE_INFINITY && model
              ? model.getLineMaxColumn(step.lineNumber)
              : step.column;
          editor.setPosition({ lineNumber: step.lineNumber, column });
          editor.revealLineInCenterIfOutsideViewport(step.lineNumber);
        });
        break;
      case 'editorSelect':
        await withEditor((editor) => {
          editor.focus();
          const model = editor.getModel();
          const columnOf = ([line, column]: [number, number]) =>
            column === Number.POSITIVE_INFINITY && model ? model.getLineMaxColumn(line) : column;
          editor.setSelection({
            startLineNumber: step.from[0],
            startColumn: columnOf(step.from),
            endLineNumber: step.to[0],
            endColumn: columnOf(step.to)
          });
          editor.revealLineInCenterIfOutsideViewport(step.to[0]);
        });
        break;
      case 'editorAction':
        await withEditor((editor) => {
          editor.focus();
          editor.trigger('scene', step.action, null);
        });
        break;
      case 'wait':
        await delay(step.ms);
        break;
    }
    await settle();
  }
}

/**
 * Wait for the query editor to be finished, not merely present: Monaco's TypeScript worker takes
 * about a second to load the schema types, and a shot of the "IntelliSense loading…" badge looks
 * like a bug. First wait for the editor to exist, then for the badge to go; checking only for the
 * badge passes before anything is drawn. Bounded and never fails: a broken worker is shot with its
 * badge.
 */
async function settleEditor(expectEditor: boolean): Promise<void> {
  if (!expectEditor) return;

  /*
   * Both loops stop when the document goes. happy-dom removes the globals when a test file
   * finishes, and a loop that outlives its file throws `ReferenceError` into an unawaited chain,
   * which fails the vitest run. In a browser the guard never fires.
   */
  const deadline = Date.now() + 20_000;
  const alive = (): boolean => typeof document !== 'undefined';

  while (Date.now() < deadline && alive() && !document.querySelector('.monaco-editor')) {
    await delay(100);
  }

  let gone = 0;
  while (Date.now() < deadline && alive()) {
    if (document.querySelector('[data-testid="intellisense-status"]')) gone = 0;
    else if (++gone >= 4) return;
    await delay(100);
  }
}

/**
 * Reach the query editor's Monaco instance. `monaco-editor` is imported dynamically, so stories
 * that never open an editor do not load 3.7 MB; by the time an editor step runs, the app has loaded
 * it. `getEditors()[0]` is the first panel's editor, which is what a story means.
 */
async function withEditor(
  fn: (editor: {
    focus: () => void;
    trigger: (source: string, id: string, payload: unknown) => void;
    setPosition: (position: { lineNumber: number; column: number }) => void;
    setSelection: (range: {
      startLineNumber: number;
      startColumn: number;
      endLineNumber: number;
      endColumn: number;
    }) => void;
    revealLineInCenterIfOutsideViewport: (lineNumber: number) => void;
    getModel: () => { getLineMaxColumn: (lineNumber: number) => number } | null;
  }) => void
): Promise<void> {
  await waitForElement('.monaco-editor');
  const monaco = await import('monaco-editor');
  const editor = monaco.editor.getEditors()[0];
  if (!editor) throw new Error('Scene: no Monaco editor to drive');
  fn(editor);
}

async function waitForElement<T extends HTMLElement = HTMLElement>(selector: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const element = document.querySelector<T>(selector);
    if (element) return element;
    if (Date.now() > deadline) throw new Error(`Scene: nothing matched ${selector}`);
    await delay(50);
  }
}

function dispatchHover(element: HTMLElement): void {
  for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter'] as const) {
    element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
  }
}

/**
 * Set a controlled input's value the way React will notice.
 *
 * Assigning `.value` updates the DOM node and nothing else — React's onChange never fires,
 * because React tracks the last value it wrote on the node itself and sees no change. Going
 * through the prototype's setter is what clears that tracker.
 */
function setInputValue(input: HTMLInputElement, value: string): void {
  const prototype = Object.getPrototypeOf(input) as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Two frames plus a macrotask: enough for React to commit and for effects to have run. */
function settle(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => resolve(), 0)));
  });
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

declare global {
  interface Window {
    /** `false` while a scene's steps are running. See the header. */
    __SCENE_READY__?: boolean;
  }
}

/**
 * One more frame after the last step, so a modal's entry transition has finished rather than
 * being half-way through when the screenshot lands.
 */
function setReady(): void {
  /*
   * Both guards are for happy-dom. This runs from a `.finally` that can settle after the test
   * file's window is gone, where a bare `requestAnimationFrame` throws `ReferenceError` into an
   * unawaited promise and fails the run. The inner guard covers a frame queued while the window was
   * alive.
   */
  if (typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => {
    if (typeof window !== 'undefined') window.__SCENE_READY__ = true;
  });
}
