/**
 * Test helpers for code that reaches the olas root from React.
 *
 * A hook or component calling `useAppEvents()` needs an `<OlasProvider>` above
 * it, so `renderHook(fn)` on its own throws
 * `[olas] useRoot() called outside <OlasProvider>`. Rather than repeat the
 * provider wiring in every controller test, wrap with `wrapper()`:
 *
 *     const { result } = renderHook(() => useFooController(), {
 *       wrapper: wrapper()
 *     });
 *
 * Each call builds a fresh root, so tests stay isolated — no shared emitter
 * state leaking between cases. `testSetup.ts` disposes it after the test, so
 * one root is live at a time, as olas 1.x needs for unbound query operations.
 * `emittedEvents()` is the counterpart for asserting on what a controller
 * published.
 */
import { OlasProvider } from '@kontsedal/olas-react';
import type { AppEvents } from '@renderer/platform/events';
import { createAppRoot } from '@renderer/root';
import type { ReactNode } from 'react';

export interface TestHarness {
  wrapper: ({ children }: { children: ReactNode }) => React.JSX.Element;
  root: ReturnType<typeof createAppRoot>;
  events: AppEvents;
}

/**
 * Full harness: the wrapper plus the root and its event bus, for tests that
 * need to emit into a controller or assert what it emitted.
 */
export function testHarness(): TestHarness {
  const root = createAppRoot();
  return {
    root,
    events: root.api.events,
    wrapper: ({ children }: { children: ReactNode }) => (
      <OlasProvider root={root}>{children}</OlasProvider>
    )
  };
}

/** Just the wrapper, for tests that only need the provider to exist. */
export function wrapper(): TestHarness['wrapper'] {
  return testHarness().wrapper;
}
