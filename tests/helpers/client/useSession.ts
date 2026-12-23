/**
 * Gives a React component a controller instance whose lifetime matches the component's: created
 * on mount, disposed on unmount.
 *
 * ## TEST-ONLY — zero production call sites
 *
 * Every controller in the app is owned by the tree, and a mount point ATTACHES (`attachOnce` /
 * `attachWhen` / a collection member / `useModalApi`) rather than constructing. Nothing under
 * `src/` calls this, and a new production call site is a mistake — see
 * `.wiki/guides/client-architecture.md`'s "Entry Point" section for the four shapes.
 *
 * It is kept, rather than deleted, because it is a thin wrapper over
 * `appController.attachFeature` → `ctx.attach`, and tests use it to stand in for the
 * parent that owns a child: a bridge test wants a real controller under a real root without
 * building the whole parent (`resultViewer.bridge.client.test.tsx` is the pattern).
 *
 * Everything below therefore applies in tests.
 *
 * ## Why a layout effect and not a ref
 *
 * The obvious `useRef` + create-during-render breaks under StrictMode: React runs effects mount →
 * cleanup → mount, so the cleanup disposes the instance and nothing recreates it (creation lived
 * in render, which does not re-run). The app root gets away with a ref only because it is never
 * disposed.
 *
 * Creating inside `useLayoutEffect` and holding the api in state survives that cycle — the second
 * mount constructs a fresh instance. Layout (not passive) effect so the state update lands before
 * paint: a modal never shows an empty frame while its controller is being built.
 *
 * ## Props are read once
 *
 * `props` is captured at construction and deliberately NOT re-applied when it changes, matching
 * `ctx.collection`'s semantics. Anything that must stay live should flow through a signal or a
 * query the controller reads — not through props. For modals this is a non-issue: their props are
 * fixed for the modal's lifetime.
 */
import type { ControllerDef } from '@kontsedal/olas-core';
import { useRoot } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import { useLayoutEffect, useRef, useState } from 'react';

export function useSession<Props, Api>(def: ControllerDef<Props, Api>, props: Props): Api | null {
  const root = useRoot<AppApi>();
  const [api, setApi] = useState<Api | null>(null);

  // Read once — see "Props are read once" above. Kept in a ref so `props` does
  // not have to be a stable reference for the effect to stay mount-only.
  const propsRef = useRef(props);

  useLayoutEffect(() => {
    const { api: instance, dispose } = root.attachFeature(def, propsRef.current);
    setApi(instance);
    return () => {
      dispose();
      setApi(null);
    };
  }, [root, def]);

  return api;
}
