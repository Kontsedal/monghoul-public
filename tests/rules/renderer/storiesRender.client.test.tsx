import * as commandPaletteStories from '@renderer/stories/commandPalette.stories';
import * as drawerStories from '@renderer/stories/drawers.stories';
import * as modalStories from '@renderer/stories/modals.stories';
import * as queryTabStories from '@renderer/stories/queryTab.stories';
import * as redisConsoleStories from '@renderer/stories/redisConsole.stories';
import * as sidebarStories from '@renderer/stories/sidebar.stories';
import * as startupStories from '@renderer/stories/startup.stories';
import * as tabViewStories from '@renderer/stories/tabViews.stories';
import { THEME_STORY_IDS } from '@renderer/stories/themes.stories';
import * as workflowStories from '@renderer/stories/workflows.stories';
import * as workspaceStories from '@renderer/stories/workspace.stories';
import { MODAL_CONTROLLER_LOADERS } from '@renderer/workspace/modals/controllerCatalog';
import { loadRegistryModal } from '@renderer/workspace/modals/registry';
import { getBuiltInThemes } from '@shared/theme/defaults';
import { composeStories, setProjectAnnotations } from '@storybook/react';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as previewAnnotations from '../../../.storybook/preview';

/**
 * The one thing Storybook's own config does that vitest does not: `.storybook/main.ts` swaps
 * `@renderer/platform/client` for the mock transport, because the real client builds its links from
 * `getTrpcUrl()`, which throws until `initBridge()` has run and exposes no seam to inject a
 * different one. Reproduced here rather than worked around: without it every scene dies with
 * "Bridge not initialized", which is the mock link missing rather than anything wrong with the
 * story. The four Tauri aliases are the same list, for the same reason: a story that reaches a
 * native API would otherwise fail on an undefined `invoke`.
 *
 * **This mock is why the vitest gate cannot catch a transport bug in Storybook's wiring.**
 * `vi.mock` installs the same module by a different route, so these tests stay green even when
 * Storybook's own `@renderer/platform/client` alias is shadowed and every app-level story renders
 * Storybook's error panel. Rendering a story here proves the STORY, not Storybook's wiring.
 * `bun run shot` against a COLD Storybook is what proves that: cold because a running dev server's
 * HMR can re-transform the module correctly after a config edit and hide the failure.
 */
vi.mock('@renderer/platform/client', () => import('../../../.storybook/mocks/client'));
vi.mock('@tauri-apps/api/window', () => import('../../../.storybook/mocks/tauri'));
vi.mock('@tauri-apps/api/webviewWindow', () => import('../../../.storybook/mocks/tauri'));
vi.mock('@tauri-apps/plugin-dialog', () => import('../../../.storybook/mocks/tauri-dialog'));
vi.mock('@tauri-apps/plugin-opener', () => import('../../../.storybook/mocks/tauri-opener'));
vi.mock('@tauri-apps/api/event', () => import('../../../.storybook/mocks/tauri-runtime'));
vi.mock('@tauri-apps/plugin-process', () => import('../../../.storybook/mocks/tauri-runtime'));
vi.mock('@tauri-apps/plugin-updater', () => import('../../../.storybook/mocks/tauri-runtime'));
// The detached window reaches the window API through this one module; under Vitest a dynamic
// import of the API itself can resolve to the real module (`platform/tauriWindow.ts`).
vi.mock('@renderer/platform/tauriWindow', async () => {
  const tauri = await import('../../../.storybook/mocks/tauri');
  return { currentWindow: async () => tauri.getCurrentWindow() };
});

// Monaco cannot draw in happy-dom: an editor that finishes loading after its scene's test throws
// from its overview ruler and its workers, and vitest then exits 1 with every test green. The
// Redis review scenes made this file run long enough for that. No scene here
// asserts an editor, so every lazy editor is a plain element and nothing warms Monaco.
// happy-dom's user agent names AppleWebKit and no Chrome, so Monaco takes the window for a WebKit
// web view and puts a clipboard workaround on every body click; a scene's second click then
// rejects the first click's promise with nothing to catch it. A Chrome agent, set before any
// import loads Monaco, keeps the workaround off.
vi.hoisted(() => {
  Object.defineProperty(globalThis.navigator, 'userAgent', {
    value: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0',
    configurable: true
  });
});

vi.mock('@renderer/editor/lazy', async () => {
  const { createElement } = await import('react');
  const stub =
    (testId: string) =>
    ({ code, value }: { code?: string; value?: string }) =>
      createElement('div', { 'data-testid': testId }, code ?? value ?? '');
  return {
    LazyMonacoViewer: stub('monaco-viewer'),
    LazyEditor: stub('editor'),
    LazySqlEditor: stub('sql-editor'),
    LazyRedisEditor: stub('redis-editor'),
    LazyStageEditor: stub('stage-editor'),
    LazyCodePreviewPanel: stub('code-preview'),
    warmEditorChunks: () => {}
  };
});
// `app.tsx` also loads Monaco's languages at idle. On a slow runner that load outlived this file,
// and vitest exited 1 on it with every test green.
vi.mock('@renderer/editor/monacoSetup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/editor/monacoSetup')>()),
  warmMonacoLanguages: () => {}
}));

/** A scene's wait under the full suite's load, not alone. See the TreeView case. */
const SCENE_UNDER_LOAD_MS = 5000;
/** A scene whose own steps wait over a second before its subject shows. */
const STEPPED_SCENE_MS = 12_000;

/**
 * Give a scene's `waitFor` step one more poll after the test saw what the step waits for. A test
 * that ends first unmounts the app, and the step, which polls every 50 ms, then fails ten seconds
 * later outside any test. The steps start within a few frames of the mount, long before a tip
 * shows or a banner turns dead, so the step is already polling when this runs. `sceneDone` cannot
 * serve here: the stub editor never appears, so a scene on a query tab waits 20 s for it.
 */
const stepPolled = () => new Promise((resolve) => setTimeout(resolve, 200));

/** The tip shows 2 s after the window mounts, so its case waits longer than the others. */
const TIP_WAIT_MS = 10_000;
const TIP_TEST_MS = 15_000;

/**
 * Scenes, RENDERED.
 *
 * `bun run storybook:build` catches import rot (an unresolved import is a build failure), but it
 * does not tell whether a story puts anything on screen. A story can render an empty root behind a
 * green build, for example when a provider moves or the workspace shell grows a field the fixture
 * lacks.
 *
 * `composeStories` closes that gap without a browser. It applies the preview's own decorators, so
 * what runs here is the same provider stack a story gets in Storybook: `TRPCProvider` (carrying
 * `OlasProvider` + `ServiceBridge`) with a fresh `createAppRoot()` per story, over the mock link.
 *
 * **`setProjectAnnotations` needs `preview.composed`, not the preview object.** `definePreview`
 * returns `{_tag, input, composed, type, meta}`; passing the wrapper (or the module) leaves the
 * decorators unapplied, and the failure is a confusing one: "useRoot() called outside
 * OlasProvider" from inside the component, as if the story itself were wrong.
 *
 * Each assertion names something only that scene's own subject renders, so a scene that mounts an
 * empty root fails rather than passing on a decorator's wrapper div. What is NOT asserted here is
 * appearance: these prove the scenes mount and reach their data. Whether they LOOK right is what
 * `bun run shot` is for.
 */
beforeAll(async () => {
  const preview = previewAnnotations.default as unknown as { composed: unknown };
  setProjectAnnotations([preview.composed as never]);
  /*
   * The code the scenes load on their first use, loaded before the first scene. Each tab view is
   * `React.lazy` (`surfacePresentation.tsx`), and a scene with steps first loads every window that
   * loads on its first open (`loadWindows` in `.storybook/scene.tsx`). So the first scene of a tab
   * type, and the first scene with steps, loaded and transformed that code inside its own wait:
   * alone with a cold transform cache, 1.1 s of a 1 s wait for the first PostgreSQL draft, 2.9 s
   * for the first Redis console and 2.5 s for the Command Palette, and past 5 s under the full
   * suite's load. The load is setup; a scene's wait covers its render and its data.
   */
  await Promise.all([
    import('@renderer/features/mongodbQuery'),
    import('@renderer/features/sqlQuery'),
    import('@renderer/features/redis'),
    import('@renderer/features/markdownViewer'),
    // The two parts the PostgreSQL draft and the Redis console load on their own first use.
    import('@renderer/features/sqlQuery/menus/providerQuery.filterPlan'),
    import('@renderer/features/redis/console/redisConsole.analysis'),
    ...Object.keys(MODAL_CONTROLLER_LOADERS).map((id) => loadRegistryModal(id))
  ]);
}, 120_000);

describe('the story catalog renders', () => {
  it('Workspace/Default shows the sidebar, the tab strip and the footer', async () => {
    const { Default } = composeStories(workspaceStories);
    const { container } = render(<Default />);
    await waitFor(() => expect(container.querySelector('[role="main"]')).toBeInTheDocument());
    await waitFor(() => expect(container.querySelector('footer')).toBeInTheDocument());
    // The tab TITLE, from the shell's `tabMeta` — the field whose absence once emptied the strip
    // behind a green suite.
    await waitFor(() => expect(container.textContent).toContain('orders · find'));
  });

  it('Workspace/FirstRun replaces the workspace with the sidebar empty state', async () => {
    const { FirstRun } = composeStories(workspaceStories);
    const { container } = render(<FirstRun />);
    await waitFor(() =>
      expect(container.querySelector('[data-testid="sidebar-content"]')).toBeInTheDocument()
    );
    expect(container.querySelector('[role="main"]')).not.toBeInTheDocument();
  });

  /**
   * The dead-server banner needs three failed probes. The scene gives the loop 50 ms waits, so
   * real timers reach it here in about 150 ms. Without the scene's cadence the real loop would
   * take 20 s, which is why no scene showed the banner before. The cases do not prove the banner's
   * place on the page: happy-dom computes no layout, so `bun run shot` shows that.
   */
  it('Workspace/ServerDown draws the banner with Restart App, and the healthy scene does not', async () => {
    const { Default, ServerDown } = composeStories(workspaceStories);
    const healthy = render(<Default />);
    await waitFor(() =>
      expect(healthy.container.querySelector('[role="main"]')).toBeInTheDocument()
    );
    expect(healthy.container.querySelector('[data-testid="server-health-banner"]')).toBeNull();
    healthy.unmount();
    const { container } = render(<ServerDown />);
    const banner = await waitFor(
      () => {
        const found = container.querySelector('[data-testid="server-health-banner"]');
        expect(found).not.toBeNull();
        return found as HTMLElement;
      },
      { timeout: SCENE_UNDER_LOAD_MS }
    );
    expect(banner.textContent).toContain('Server connection lost');
    expect(banner.querySelector('button')?.textContent).toContain('Restart App');
    await stepPolled();
  });

  it('Workspace/ServerRestarting disables the button and keeps the page', async () => {
    const { ServerRestarting } = composeStories(workspaceStories);
    const { container } = render(<ServerRestarting />);
    await waitFor(
      () =>
        expect(
          container.querySelector('[data-testid="server-health-banner"] button')?.textContent
        ).toContain('Restarting...'),
      { timeout: SCENE_UNDER_LOAD_MS }
    );
    expect(container.querySelector('[data-testid="server-health-banner"] button')).toBeDisabled();
  });

  /** The bar portals to `document.body` and shows 2 s after the connection list arrives. */
  it(
    'Workspace/TipShown shows the first-connection tip',
    async () => {
      const { TipShown } = composeStories(workspaceStories);
      render(<TipShown />);
      await waitFor(
        () =>
          expect(document.querySelector('[data-testid="tip-bar"]')?.textContent).toContain(
            'Expand your connection'
          ),
        { timeout: TIP_WAIT_MS }
      );
      await stepPolled();
    },
    TIP_TEST_MS
  );

  /**
   * The scene takes about 430ms alone. Under the full suite's load it passed the default 1s wait
   * in two of five runs on an idle machine (2026-09-30), and passed every run of this file alone,
   * so the wait is the load's, not the scene's. Hence the longer timeout.
   */
  it('Query Tab/TreeView reaches its result', async () => {
    const { TreeView } = composeStories(queryTabStories);
    const { container } = render(<TreeView />);
    await waitFor(
      () =>
        expect(container.querySelector('[data-testid="tree-view-container"]')).toBeInTheDocument(),
      { timeout: SCENE_UNDER_LOAD_MS }
    );
    // The HEADER's count, not a row. The tree is virtualised, and happy-dom gives every element a
    // zero height, so the row window is empty and no document is ever rendered — asserting on a
    // cell here would be asserting on the environment. Whether the type column says `ObjectId`
    // rather than `String` (it should: the fixtures are EJSON) is a question for `bun run shot`.
    await waitFor(() => expect(container.textContent).toContain('5 results'), {
      timeout: SCENE_UNDER_LOAD_MS
    });
  });

  /**
   * The explain view's scene. The COLLSCAN one rather than the indexed one: its warnings and its
   * index offer only exist on a bad plan, so it is the story that mounts the most of the plan view.
   */
  it('Query Tab/ExplainCollectionScan reaches its plan', async () => {
    const { ExplainCollectionScan } = composeStories(queryTabStories);
    const { container } = render(<ExplainCollectionScan />);
    await waitFor(
      () => expect(container.querySelector('[data-testid="plan-tree"]')).toBeInTheDocument(),
      { timeout: SCENE_UNDER_LOAD_MS }
    );
    // The finding's words, not the examined count, whose separators a runner's locale could set.
    expect(container.textContent).toMatch(/COLLSCAN examined [0-9,]+ documents of shop.orders/);
  });

  it('Query Tab/QueryFailed shows the error where the results would be', async () => {
    const { QueryFailed } = composeStories(queryTabStories);
    const { container } = render(<QueryFailed />);
    await waitFor(() =>
      expect(container.querySelector('[data-testid="result-error"]')).toBeInTheDocument()
    );
  });

  it('Sidebar/Default shows all three sections', async () => {
    const { Default } = composeStories(sidebarStories);
    const { container } = render(<Default />);
    for (const section of ['favorites', 'pinned', 'connections']) {
      await waitFor(() =>
        expect(
          container.querySelector(`[data-testid="sidebar-section-${section}"]`)
        ).toBeInTheDocument()
      );
    }
  });

  it('Command Palette/Default opens the palette through its keybinding', async () => {
    const { Default } = composeStories(commandPaletteStories);
    const { container } = render(<Default />);
    // The whole app renders, then the keybinding opens the palette: a scene under load, like the
    // cases above (it failed three full coverage runs in a row on the default second).
    await waitFor(
      () => expect(container.querySelector('[data-testid="command-palette"]')).toBeInTheDocument(),
      { timeout: SCENE_UNDER_LOAD_MS }
    );
  });

  it('Modals/CreateIndex opens a registry modal over the app', async () => {
    const { CreateIndex } = composeStories(modalStories);
    render(<CreateIndex />);
    // Modals portal to `document.body`, so the render container is the wrong place to look.
    await waitFor(() => expect(document.body.textContent).toContain('orders'));
  });

  it('Modals/ConnectionOidc shows the OIDC method and its fields', async () => {
    const { ConnectionOidc } = composeStories(modalStories);
    render(<ConnectionOidc />);
    await waitFor(() =>
      expect(document.querySelector('[data-testid="connection-oidc-redirect-uri"]')).not.toBeNull()
    );
    expect(document.querySelector('[data-testid="connection-oidc-trust-needed"]')).not.toBeNull();
    expect(document.body.textContent).toContain('It stores no password.');
  });

  it("Modals/ConnectionOidcWaiting shows the footer's wait for the browser sign-in", async () => {
    const { ConnectionOidcWaiting } = composeStories(modalStories);
    render(<ConnectionOidcWaiting />);
    await waitFor(
      () =>
        expect(
          document.querySelector('[data-testid="connection-sign-in-waiting"]')?.textContent
        ).toBe('Waiting for sign-in in your browser… Sign in at login.corp.example.'),
      { timeout: 5000 }
    );
    expect(document.querySelector('[data-testid="connection-sign-in-open-again"]')).not.toBeNull();
  });

  it('Workspace/OidcSignInWaiting shows the waiting toast over the workspace', async () => {
    const { OidcSignInWaiting } = composeStories(workspaceStories);
    render(<OidcSignInWaiting />);
    await waitFor(
      () => expect(document.querySelector('[data-testid="toast-secondary-action"]')).not.toBeNull(),
      { timeout: 5000 }
    );
    expect(document.body.textContent).toContain(
      'Waiting for sign-in in your browser… Sign in to Production at login.corp.example.'
    );
    expect(document.querySelector('[data-testid="toast-action"]')?.textContent).toBe(
      'Open the page again'
    );
  });

  it('Drawers/ThemeEditor docks beside the workspace rather than covering it', async () => {
    const { ThemeEditor } = composeStories(drawerStories);
    const { container } = render(<ThemeEditor />);
    await waitFor(() => expect(container.querySelector('[role="main"]')).toBeInTheDocument());
  });

  /**
   * A segment inside a `rounded-md border overflow-hidden` group must draw NO edge of its own: a
   * border, a ring or an outset shadow lands directly on top of the group's own border, on three
   * sides, plus a stub at the seam where two segments meet (for example an
   * `inset 0 0 0 1px var(--color-primary)` on the chosen side of the theme editor's Base group).
   * Selection is carried by the wash alone.
   *
   * The group is a `SegmentedGroup`, so the assertion reads the CLASS LIST: happy-dom computes no
   * styles. It reads the tokens rather than a substring, because the one shadow in the recipe is an
   * `[input:focus-visible+&]:` focus ring and `--color-border-focus` contains the word "border".
   *
   * Checked on `paper`, the theme where the wash has the least room to work with.
   */
  it('Drawers/ThemeEditorLight draws no ring inside the Base group', async () => {
    const { ThemeEditorLight } = composeStories(drawerStories);
    const { container } = render(<ThemeEditorLight />);
    // The generate form sits behind New theme since the library rework; the group is inside it.
    const newThemeButton = await waitFor(() => {
      const found = container.querySelector<HTMLButtonElement>('[data-testid="theme-new"]');
      expect(found).not.toBeNull();
      return found as HTMLButtonElement;
    });
    fireEvent.click(newThemeButton);
    const seg = async (label: string) =>
      await waitFor(() => {
        const found = container.querySelector<HTMLInputElement>(
          `input[type="radio"][aria-label="${label}"]`
        );
        expect(found).not.toBeNull();
        return found as HTMLInputElement;
      });
    const dark = await seg('Dark');
    const light = await seg('Light');
    const bases = [light, await seg('Dim'), dark, await seg('Black')];
    /** The visible box is the label beside the input — see `primitives/form/segmentedGroup`. */
    const box = (input: HTMLInputElement) => input.nextElementSibling as HTMLElement;

    expect((dark.parentElement as HTMLElement).className).toContain('overflow-hidden');

    /*
     * EVERY state, driven by a click — not whichever one the environment happens to start in.
     * The base seeds off `prefers-color-scheme`, which happy-dom answers `false` to, so a version
     * of this test that only read the initial render inspected the UNSELECTED Dark segment and
     * passed with a ring sitting on the selected one. Checked by putting the ring back.
     */
    for (const chosen of bases) {
      fireEvent.click(chosen);
      await waitFor(() => expect(chosen).toBeChecked());
      for (const input of bases) {
        const edges = box(input)
          .className.split(/\s+/)
          .filter(
            (token) =>
              token === 'border' ||
              token.startsWith('border-') ||
              token.startsWith('ring') ||
              token.startsWith('shadow')
          );
        expect(edges).toEqual([]);
        expect(box(input).style.boxShadow).toBe('');
        expect(box(input).style.outline).toBe('');
      }
      // Chosen vs not is a real difference, not two names for one surface.
      for (const other of bases.filter((input) => input !== chosen)) {
        expect(box(chosen).className).not.toBe(box(other).className);
      }
    }
  });

  /**
   * The SQL result states: the mock's app code reaches the controllers as a sidecar refusal does,
   * and Load more brings the next page into the cache.
   */
  it('Sidebar/Postgresql States shows each line, and More loads the next page', async () => {
    const { PostgresqlStates } = composeStories(sidebarStories);
    const { container } = render(<PostgresqlStates />);
    await waitFor(() => expect(container.textContent).toContain('No access'), {
      timeout: SCENE_UNDER_LOAD_MS
    });
    expect(container.textContent).toContain('3 loaded');
    const more = () => container.querySelector<HTMLButtonElement>('button[title="Load more"]');
    // The first More starts the server listing; the second brings its next page.
    fireEvent.click(more()!);
    await waitFor(() => expect(more()).toBeEnabled());
    await new Promise((resolve) => setTimeout(resolve, 150));
    fireEvent.click(more()!);
    await waitFor(() => expect(container.textContent).toContain('refund_number'), {
      timeout: SCENE_UNDER_LOAD_MS
    });
    await waitFor(() => expect(more()).toBeNull());
  });

  it('Modals/Postgresql Details and Details Refused reach their description and refusal', async () => {
    const { PostgresqlDetails, PostgresqlDetailsRefused } = composeStories(modalStories);
    const shown = render(<PostgresqlDetails />);
    await waitFor(
      () => expect(shown.container.ownerDocument.body.textContent).toContain('orders_pkey'),
      {
        timeout: SCENE_UNDER_LOAD_MS
      }
    );
    shown.unmount();
    const refused = render(<PostgresqlDetailsRefused />);
    const problem = () =>
      refused.container.ownerDocument.querySelector('[data-testid="postgresql-details-problem"]');
    await waitFor(() => expect(problem()?.textContent).toContain('may not read this object'), {
      timeout: SCENE_UNDER_LOAD_MS
    });
    expect(problem()?.textContent).toContain('permission denied for table orders');
  });

  /**
   * The two PostgreSQL plan scenes: the read's ANALYZE plan draws as a tree-table with the join and
   * its two inputs and the selected Seq Scan's panel, and the UPDATE's plain plan says its rows to
   * change.
   */
  it('Tab Views/Postgresql Draft Plan and Plan Write reach their plan tables', async () => {
    const { PostgresqlDraftPlan, PostgresqlDraftPlanWrite } = composeStories(tabViewStories);
    const read = render(<PostgresqlDraftPlan />);
    const tree = () => read.container.querySelector('[data-testid="plan-tree"]');
    await waitFor(() => expect(tree()).toBeInTheDocument(), { timeout: SCENE_UNDER_LOAD_MS });
    expect(
      [...tree()!.querySelectorAll('[role="row"][aria-level]')].map((row) =>
        row.getAttribute('aria-level')
      )
    ).toEqual(['1', '2', '3', '3', '4']);
    expect(read.container.querySelector('[data-testid="plan-readout"]')?.textContent).toContain(
      'Execution'
    );
    expect(read.container.textContent).toContain('Hash Join');
    read.unmount();
    const write = render(<PostgresqlDraftPlanWrite />);
    await waitFor(
      () => expect(write.container.querySelector('[data-testid="plan-tree"]')).toBeInTheDocument(),
      { timeout: SCENE_UNDER_LOAD_MS }
    );
    expect(write.container.textContent).toContain('Rows to change');
    expect(
      write.container.querySelector('[data-testid="plan-readout"]')?.textContent
    ).not.toContain('Execution');
  });

  /**
   * The two Redis review scenes open the panel's card: the write's reason shows as plain text, and
   * the protected card holds Approve off until the override is ticked.
   */
  it('Redis Console/Under Review Write shows the reason on the card, with nothing to press', async () => {
    const { UnderReviewWrite } = composeStories(redisConsoleStories);
    const { container } = render(<UnderReviewWrite />);
    const card = await waitFor(
      () => {
        const found = container.querySelector('[data-testid="mcp-approval-card"]');
        expect(found).not.toBeNull();
        return found as HTMLElement;
      },
      { timeout: SCENE_UNDER_LOAD_MS }
    );
    expect(card.textContent).toContain('DEL or UNLINK of more than one key');
    expect(card.textContent).toContain('Run a write (DEL) on Sessions / 0');
    expect(card.querySelector('[data-testid^="mcp-approval-hint-"]')).toBeNull();
    // The banner names it Permanent, because it has a hint.
    expect(container.querySelector('[data-testid="review-banner"]')?.textContent).toContain(
      'Permanent'
    );
  });

  it('Redis Console/Under Review Edited says the user edited the command', async () => {
    const { UnderReview, UnderReviewEdited } = composeStories(redisConsoleStories);
    const bannerOf = async (container: HTMLElement, edited: string) =>
      waitFor(
        () => {
          const found = container.querySelector('[data-testid="review-banner"]');
          expect(found?.getAttribute('data-edited')).toBe(edited);
          return found as HTMLElement;
        },
        { timeout: SCENE_UNDER_LOAD_MS }
      );
    const edited = render(<UnderReviewEdited />);
    expect((await bannerOf(edited.container, 'true')).textContent).toContain(
      'You edited this command'
    );
    edited.unmount();
    const plain = render(<UnderReview />);
    expect((await bannerOf(plain.container, 'false')).textContent).not.toContain('You edited');
  });

  /**
   * The card shows only after the scene's own steps: 800 ms, a click on Review, 600 ms. With the
   * console's first render that is near the 5 s scene wait on a loaded machine, and it passed it.
   * The steps are the scene's script for its picture, so the case waits for them longer.
   */
  it(
    'Redis Console/Under Review Protected holds Approve off until the override is ticked',
    async () => {
      const { UnderReviewProtected } = composeStories(redisConsoleStories);
      const { container } = render(<UnderReviewProtected />);
      const approve = await waitFor(
        () => {
          const found = container.querySelector<HTMLButtonElement>(
            '[data-testid="mcp-approval-approve"]'
          );
          expect(found).not.toBeNull();
          return found as HTMLButtonElement;
        },
        { timeout: STEPPED_SCENE_MS }
      );
      const notice = container.querySelector('[data-testid="mcp-approval-write-protection"]');
      expect(notice?.textContent).toContain('Sessions is write-protected');
      expect(approve).toBeDisabled();
      const banner = container.querySelector('[data-testid="review-banner"]');
      expect(banner?.textContent).toContain('Write-protected');
      expect(banner?.textContent).not.toContain('Permanent');
      const tick = notice?.querySelector<HTMLInputElement>('input[type="checkbox"]');
      expect(tick).toBeTruthy();
      fireEvent.click(tick as HTMLInputElement);
      await waitFor(() => expect(approve).toBeEnabled());
    },
    STEPPED_SCENE_MS + 5000
  );

  it('Tab Views/Markdown renders its document', async () => {
    const { Markdown } = composeStories(tabViewStories);
    const { container } = render(<Markdown />);
    await waitFor(() => expect(container.textContent).toContain('Incident runbook'));
  });

  it('Workflows/ConnectionUnavailable shows the bar over the kept query', async () => {
    const { ConnectionUnavailable } = composeStories(workflowStories);
    const { container } = render(<ConnectionUnavailable />);
    await waitFor(
      () =>
        expect(container.textContent).toContain('Connection unavailable. This query cannot run.'),
      { timeout: SCENE_UNDER_LOAD_MS }
    );
  });

  it('Workflows/DetachedQuery draws a detached window, not the main one', async () => {
    const { DetachedQuery } = composeStories(workflowStories);
    const { container, findByLabelText } = render(<DetachedQuery />);
    expect(await findByLabelText('Merge back to main window')).toBeInTheDocument();
    await waitFor(() => expect(container.textContent).toContain('Staging • shop'));
    // The main window's sidebar is not there.
    expect(container.querySelector('[data-testid="sidebar-content"]')).toBeNull();
  });

  it('Workspace/FooterVerdicts shows Unknown outcome, Cancelled and Failed, each with a shape', async () => {
    const { FooterVerdicts } = composeStories(workspaceStories);
    render(<FooterVerdicts />);
    const badge = (status: string) =>
      document.querySelector(`[data-testid="operation-verdict-${status}"]`);
    await waitFor(
      () => {
        for (const status of ['unknown', 'cancelled', 'failed'])
          expect(badge(status)).not.toBeNull();
      },
      { timeout: SCENE_UNDER_LOAD_MS }
    );
    expect(badge('unknown')?.textContent).toBe('Unknown outcome');
    expect(badge('unknown')?.querySelector('svg')).not.toBeNull();
    await stepPolled();
  });

  it('Modals/LogsCountLoading lists the rows and shows no count while it loads', async () => {
    const { Logs, LogsCountLoading } = composeStories(modalStories);
    const count = () => document.querySelector('[data-testid="logs-count"]');
    // The same window with its count answered shows one, so its absence below is the loading.
    const counted = render(<Logs />);
    await waitFor(() => expect(count()).not.toBeNull(), { timeout: SCENE_UNDER_LOAD_MS });
    counted.unmount();
    render(<LogsCountLoading />);
    await waitFor(
      () => expect(document.querySelector('[data-testid="logs-list"]')).not.toBeNull(),
      {
        timeout: SCENE_UNDER_LOAD_MS
      }
    );
    await stepPolled();
    expect(count()).toBeNull();
  });

  it('Tab Views/PostgresqlDraftPinned keeps status pinned at the left', async () => {
    const { PostgresqlDraftPinned } = composeStories(tabViewStories);
    const { container } = render(<PostgresqlDraftPinned />);
    const header = await waitFor(
      () => {
        const found = container.querySelector('[data-testid="table-header-c2"]');
        expect(found).not.toBeNull();
        return found as HTMLElement;
      },
      { timeout: SCENE_UNDER_LOAD_MS }
    );
    expect(header.className).toContain('tv-header-cell--sticky');
  });

  it('Tab Views/PostgresqlPreviousResultHeaderMenu writes the reason under an off row', async () => {
    const { PostgresqlPreviousResultHeaderMenu } = composeStories(tabViewStories);
    render(<PostgresqlPreviousResultHeaderMenu />);
    const reason = await waitFor(
      () => {
        const found = document.querySelector('[role="menu"] [data-testid^="menu-reason-"]');
        expect(found).not.toBeNull();
        return found as HTMLElement;
      },
      { timeout: SCENE_UNDER_LOAD_MS }
    );
    expect(reason.textContent?.length).toBeGreaterThan(0);
    await stepPolled();
  });

  it('Query Tab/StoppedWrite says the write may be saved and what to do', async () => {
    const { StoppedWrite } = composeStories(queryTabStories);
    const { container } = render(<StoppedWrite />);
    await waitFor(
      () => expect(container.textContent).toContain('Check the database before you run it again.'),
      { timeout: SCENE_UNDER_LOAD_MS }
    );
  });

  it('Startup/StageFailed shows the reason and the restore steps', async () => {
    const { StageFailed } = composeStories(startupStories);
    const { container } = render(<StageFailed />);
    await waitFor(() => expect(container.textContent).toContain('Monghoul could not start'));
    expect(container.textContent).toContain('To go back to Monghoul 2.0.0:');
    expect(container.querySelectorAll('li')).toHaveLength(4);
  });

  /**
   * The guard on `themes.stories.tsx`, which lists one export per built-in theme by hand.
   *
   * Storybook indexes named exports statically, so a loop would leave every story called
   * `Theme 3` in the sidebar and in `--list` — the list has to be written out. This is what stops
   * a theme added to the app from quietly never being looked at: adding one turns this red in the
   * same commit.
   */
  it('there is a theme story for every built-in theme', () => {
    expect([...THEME_STORY_IDS].sort()).toEqual(
      getBuiltInThemes()
        .map((t) => t.id)
        .sort()
    );
  });
});
