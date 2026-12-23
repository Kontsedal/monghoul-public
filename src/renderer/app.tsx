// Names both modal catalogs (static maps — see `workspace/modals/install.tsx` for why they are static
// and why they are named here rather than in `trpc.tsx`, which every window awaits before its
// first paint).
import '@renderer/workspace/modals/install';
import { AppView } from './app.view';
import { useAppController } from './useAppController';

/**
 * Start fetching the query tab's chunk now, without rendering it. The tab views are `React.lazy`,
 * which fetches on first render, after `workspace.getShell` resolves; this module evaluates while
 * that round trip is in flight, so warming here overlaps the two. The later `lazy()` finds the
 * module already resolved.
 *
 * Eager rather than idle-deferred like Monaco below: it is about 250 KB on the path to what the
 * user waits for. A dynamic import, so it stays off the boot budget's static closure
 * (`scripts/checks/boot-budget.ts`). The `.catch` keeps a failed warm from becoming an unhandled rejection
 * (under vitest it can settle after teardown); the real `lazy()` call has the error boundary.
 */
function preWarmTabContent(): void {
  void import('@renderer/features/mongodbQuery').catch(() => {});
}

/**
 * Pre-warm Monaco and its workers once the shell is idle. A static import at module scope would
 * make the shell's chunk wait for 3.7 MB of Monaco to parse. It also warms `editor/lazy`'s two
 * surfaces, because the module `LazyEditor` awaits must be resolved for the editor to commit
 * without a placeholder frame. `requestIdleCallback` is missing in some WebViews (WKWebView), hence
 * the timeout fallback.
 */
function preWarmMonaco(): void {
  // Both `.catch`ed for the same reason as `preWarmTabContent` above: a pre-warm is best-effort
  // by definition, and a floating rejection here has nowhere to go.
  /* v8 ignore start -- Monaco cannot load in happy-dom, so no test runs the warm. */
  const warm = () => {
    void import('@renderer/editor/monacoSetup')
      .then((m) => {
        m.initializeMonaco();
        // The language tokenizers are a second lazy layer under Monaco's own. See the function.
        m.warmMonacoLanguages();
      })
      .catch(() => {});
    void import('@renderer/editor/lazy').then((m) => m.warmEditorChunks()).catch(() => {});
  };
  /* v8 ignore stop */
  if (typeof requestIdleCallback === 'function') requestIdleCallback(warm, { timeout: 2000 });
  else setTimeout(warm, 1000);
}

preWarmTabContent();
preWarmMonaco();

function App(): React.JSX.Element {
  const controller = useAppController();
  return <AppView controller={controller} />;
}

export default App;
