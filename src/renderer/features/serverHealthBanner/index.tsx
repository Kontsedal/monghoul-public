import { useRoot, useValue } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import { useMemo, useState } from 'react';
import { ServerHealthBannerView } from './serverHealthBanner.view';
import type { ServerHealthBannerController } from './serverHealthBanner.view.types';

/** The persistent child's api, derived from the root accessor (no controller import). */
type ServerHealthBannerApi = ReturnType<AppApi['ensureServerHealthBanner']>;

/**
 * Mounted unconditionally by `main.tsx` inside the providers but outside `App`, so every window,
 * detached ones too, has its own probe loop. It attaches to the root's persistent child
 * (`ensureServerHealthBanner()`, which both root controllers expose, so the `useRoot<AppApi>()`
 * cast holds), returned synchronously.
 */
export function ServerHealthBanner(): React.JSX.Element {
  const root = useRoot<AppApi>();
  const [api] = useState(() => root.ensureServerHealthBanner());
  return <ServerHealthBannerBound api={api} />;
}

/**
 * Split out so the hooks below are never called conditionally.
 *
 * No `*.bridge.ts` file: the contract is three booleans and two commands, so a separate module
 * would be the "don't split a 30-line chunk into its own folder" mistake
 * `.wiki/guides/client-architecture.md` warns about. `onReload` is a plain method on the api (not a
 * signal setter), so passing the reference is safe.
 */
function ServerHealthBannerBound({ api }: { api: ServerHealthBannerApi }) {
  const isDead = useValue(api.isDead);
  const isStopped = useValue(api.isStopped);
  const isReloading = useValue(api.isReloading);

  const controller = useMemo<ServerHealthBannerController>(
    () => ({ isDead, isStopped, isReloading, onReload: api.onReload, onRestart: api.onRestart }),
    [api, isDead, isStopped, isReloading]
  );

  return <ServerHealthBannerView controller={controller} />;
}
