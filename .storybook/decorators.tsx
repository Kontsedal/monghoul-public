/**
 * Storybook decorators: every story renders inside the app's own `TRPCProvider` stack
 * (`OlasProvider`, the imperative-UI providers and `ServiceBridge`, as `main.tsx` uses it), so the
 * stack cannot drift from the app's.
 *
 * `createAppRoot()` subscribes the shell queries when constructed, so `setMockWorld` runs first,
 * then the root, then the render; a `useState` initialiser gives that order and a fresh root per
 * story. The root reaches the sidecar through `@renderer/platform/client`, redirected to `mocks/client.ts`.
 *
 * Stories declare their data as a whole world:
 *   parameters: { world: world(DEFAULT_WORKSPACE, { 'themes.getActiveThemeId': 'monghoul-light' }) }
 */
import type React from 'react';
import { useState } from 'react';
import { ServerHealthBanner } from '../src/renderer/features/serverHealthBanner';
import type { AppDeps } from '../src/renderer/platform/deps';
import { type KeyValueService, platformService } from '../src/renderer/platform/services/platform';
import { createAppRoot, createDetachedRoot } from '../src/renderer/root';
import { TRPCProvider } from '../src/renderer/trpc';
import { HEALTHY, type HealthFixture } from './fixtures/health';
import { setMockWorld } from './mocks/client';
import type { MockWorld } from './mocks/trpc';
import { resolveThemeId, ThemeSync } from './theme-toolbar';

/**
 * An in-memory `kv` per story. The real one is `localStorage`, shared by every story in the
 * browser: the sidebar persists its filter through `kv`, so one story that typed into it left every
 * later story with a filtered tree. `createAppRoot(depsOverrides)` is the seam.
 */
function memoryKv(): KeyValueService {
  const store = new Map<string, string>();
  return {
    get: (key) => store.get(key) ?? null,
    set: (key, value) => {
      if (value === null) store.delete(key);
      else store.set(key, value);
    }
  };
}

/**
 * The `health` and `platform` deps of a story's root, from the world's `HealthFixture`.
 *
 * Every story gets them, healthy unless the scene says otherwise. Without the override the real
 * probe would run: it asks `getTrpcUrl()`, which throws before `initBridge()`, so it would answer
 * `false` three times and draw the banner in every story that stays open for 20 seconds. The fake
 * `reload` and `relaunch` do nothing, so a scene that presses a restart keeps its page.
 */
function healthDeps(health: HealthFixture): Pick<AppDeps, 'health' | 'platform'> {
  return {
    health: {
      ping: async () => health.alive,
      onServerStopped: (listener) => {
        if (health.stopped) listener();
        return () => {};
      },
      ...(health.cadence ? { cadence: health.cadence } : {})
    },
    platform: { ...platformService, reload: () => {}, relaunch: async () => {} }
  };
}

/**
 * The root of the story on screen. Olas 1.x refuses an unbound query operation once two live
 * roots have touched that query, so a new story's root disposes the previous one first: one live
 * root, as in the app.
 *
 * This runs in `useState`'s initialiser, which relies on Storybook not rendering under
 * StrictMode (its default): a double-invoked initialiser would dispose the root React keeps.
 */
let liveRoot: ReturnType<typeof createAppRoot> | ReturnType<typeof createDetachedRoot> | null =
  null;

function StorybookProviders({
  children,
  world,
  health,
  themeId,
  detachedTabId,
  fullscreen
}: {
  children: React.ReactNode;
  world: MockWorld;
  health: HealthFixture;
  themeId: string;
  /** A detached window's tab: its own minimal root, as `main.tsx` builds it. */
  detachedTabId: string | undefined;
  /** A whole-app scene (`layout: 'fullscreen'`): it gets the page's `#root` box, see below. */
  fullscreen: boolean;
}) {
  // Both inside the initialiser, and in this order: the root's construction is what fires the
  // queries, so the world has to be in place before it exists.
  const [root] = useState(() => {
    liveRoot?.dispose();
    setMockWorld(world);
    const deps = { kv: memoryKv(), ...healthDeps(health) };
    liveRoot = detachedTabId
      ? createDetachedRoot({ tabId: detachedTabId, deps })
      : createAppRoot(deps);
    return liveRoot;
  });

  return (
    <TRPCProvider root={root}>
      <ThemeSync themeId={themeId}>
        {/*
          What `main.tsx` mounts above the route view, so a scene shows the banner as the app does,
          in the same box: `index.html`'s `#root` is a full-size flex column, the banner takes its
          own height and the route view the rest (`flex: 1; min-height: 0`). A whole-app scene gets
          that column here. A component story keeps its bare layout, which centres or pads it.
        */}
        <div
          style={
            fullscreen
              ? { width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }
              : { display: 'contents' }
          }
        >
          <ServerHealthBanner />
          {children}
        </div>
      </ThemeSync>
    </TRPCProvider>
  );
}

/**
 * Wraps every story. Reads `parameters.world` for the story's data.
 *
 * The `key` is what makes the root per STORY rather than per session: without it React reuses the
 * component instance across story switches, `useState`'s initialiser never runs again, and story
 * two renders against story one's root and world.
 */
export function withProviders(
  Story: React.ComponentType,
  context: {
    id: string;
    globals: Record<string, unknown>;
    parameters: Record<string, unknown>;
  }
) {
  const world = (context.parameters['world'] as MockWorld) ?? {};
  const detachedTabId = context.parameters['detachedTabId'] as string | undefined;
  const health = (context.parameters['health'] as HealthFixture | undefined) ?? HEALTHY;
  return (
    <StorybookProviders
      key={context.id}
      world={world}
      health={health}
      themeId={resolveThemeId(context)}
      detachedTabId={detachedTabId}
      fullscreen={context.parameters['layout'] === 'fullscreen'}
    >
      <Story />
    </StorybookProviders>
  );
}
