/* v8 ignore file -- the entry boots the app into the webview's document on import, which no test can load. */
import '@fontsource-variable/ibm-plex-sans';
import '@fontsource-variable/jetbrains-mono';
import './assets/main.css';
import 'simplebar-react/dist/simplebar.min.css';
import { DETACHED_ROUTE } from '@shared/detachedWindow';
import { Component, type ReactNode, StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { showBootFailure } from './bootFailure';
import { installMenuKey } from './components/menu/menuKey';
import { initBridge } from './platform/bridge';
import { watchCspViolations } from './platform/cspViolations';

/**
 * The boot path. Everything this module imports statically runs before its first statement, so the
 * static imports are the irreducible set (React, the stylesheets and the small bridge) and the rest
 * loads concurrently below. `scripts/checks/boot-budget.ts` checks it, because Monaco or ECharts can enter
 * the entry's closure through the chunk graph. React is static: a dynamic `import('react')` lets
 * rolldown merge it with the 1.1 MB echarts chunk.
 *
 * The olas root is created here, not in the provider: constructing it subscribes the shell,
 * `uiState.get`, profiles, snippets and theme reads in one batched request, which then overlaps
 * loading the provider and app chunks. A root built outside React also cannot be double-constructed
 * by StrictMode (`.wiki/pitfalls/olas-strictmode-construction.md`).
 */

/** Boot timings, on demand: load with `?bootperf=1`. Absent otherwise, so production pays nothing. */
const BOOT_PERF = new URLSearchParams(window.location.search).has('bootperf');
const mark = (name: string): void => {
  if (BOOT_PERF) performance.mark(name);
};

function reportBootPerf(): void {
  if (!BOOT_PERF) return;
  const marks = performance.getEntriesByType('mark').filter((m) => m.name.startsWith('boot:'));
  const rows = marks.map((m, i) => ({
    step: m.name.replace('boot:', ''),
    at: `${Math.round(m.startTime)} ms`,
    delta: `${Math.round(m.startTime - (marks[i - 1]?.startTime ?? 0))} ms`
  }));
  console.table(rows);
}

// The app draws its own menus: the native one shows only on a text field (Cut, Copy, Paste).
// Shift+F10 and the Menu key open the focused element's menu.
installMenuKey(document);

// A Content Security Policy violation goes to `app.log`: a release build has no devtools. The
// logger loads later, with the tRPC client, so it stays off the entry's static closure.
watchCspViolations(document, (fields) => {
  void import('./utils/logger').then(({ logger }) =>
    logger.warn('Content Security Policy violation', { ...fields })
  );
});

/** Simple hash-based routing for detached windows. */
function getRoute(): { type: 'main' } | { type: 'detached'; tabId: string } {
  const hash = window.location.hash;
  if (hash.startsWith(DETACHED_ROUTE)) {
    return { type: 'detached', tabId: hash.slice(DETACHED_ROUTE.length) };
  }
  return { type: 'main' };
}

/**
 * Fade out the HTML boot loader once React has actually committed the shell.
 *
 * Fading the instant before `render()` is called, while the tree below is still a `lazy()` behind
 * a `Suspense`, makes the user watch the HTML spinner cross-fade into a second, different React
 * spinner and then into the shell. The route component is awaited with the rest of the boot
 * chunks, so there is one spinner and one hand-off, and it happens after a real commit rather
 * than hopefully before one.
 */
function BootLoaderHandoff(): null {
  useEffect(() => {
    const bootLoader = document.getElementById('boot-loader');
    if (!bootLoader) return;
    mark('boot:committed');
    reportBootPerf();
    bootLoader.style.transition = 'opacity 0.25s ease';
    bootLoader.style.opacity = '0';
    setTimeout(() => bootLoader.remove(), 250);
  }, []);
  return null;
}

/**
 * The root's last-resort boundary, not `components/errorBoundary`, which would pull diagnostics,
 * the client and UI libraries into the entry's static closure, far over the boot budget. This one
 * imports nothing: a throw above the provider stack shows a sentence and a reload instead of an
 * empty document.
 */
class RootBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        style={{
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 12,
          fontFamily: 'system-ui, sans-serif',
          fontSize: 13
        }}
      >
        <p>Monghoul could not start.</p>
        <button type="button" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}

/**
 * The boot screen's second line, shown once the sidecar reports that the store migrates. The text
 * is in `index.html`, so no module has to load for it.
 */
function showMigrating(): void {
  document.getElementById('boot-note')?.removeAttribute('hidden');
}

async function bootstrap() {
  mark('boot:start');
  const route = getRoute();

  // The root first, and as early as possible — see the header. `root` is imported
  // dynamically so the whole controller tree stays out of this module's static closure.
  const rootPromise = initBridge({ onMigrating: showMigrating }).then(async () => {
    mark('boot:bridge');
    const { createAppRoot, createDetachedRoot } = await import('./root');
    const root =
      route.type === 'detached' ? createDetachedRoot({ tabId: route.tabId }) : createAppRoot();
    mark('boot:root');
    return root;
  });

  const [root, { TRPCProvider }, { ServerHealthBanner }, routeModule] = await Promise.all([
    rootPromise,
    import('./trpc'),
    import('@renderer/features/serverHealthBanner'),
    // Only the module this window needs. Awaited rather than `lazy()`: it is on the path to a
    // usable shell either way, and awaiting it buys one uninterrupted loading state.
    route.type === 'detached' ? import('./detachedWindow') : import('./app')
  ]);
  mark('boot:chunks');

  const RouteView = routeModule.default as React.ComponentType<{ tabId?: string }>;

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      {/*
        The LAST boundary, and the only one above the provider stack. `app.view.tsx` guards the
        shell's three regions and `modalSystem.tsx` guards the modal surface; this one catches
        what is left — the providers themselves, the health banner, and anything a future mount
        adds up here. Without it those throws reach the React root, and an unguarded root throw
        unmounts the document rather than showing anything.
      */}
      <RootBoundary>
        <TRPCProvider root={root}>
          <ServerHealthBanner />
          <RouteView tabId={route.type === 'detached' ? route.tabId : undefined} />
          <BootLoaderHandoff />
        </TRPCProvider>
      </RootBoundary>
    </StrictMode>
  );
}

bootstrap().catch((err) => {
  console.error('Failed to start Monghoul:', err);
  const root = document.getElementById('root');
  if (root) void showBootFailure(root, err);
});
