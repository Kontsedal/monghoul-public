/**
 * ZoomControl's mount point, on the root's zoom child (`app.ensureZoom()`), not the Footer's: zoom
 * is app-global, so ctrl+scroll works with this segment hidden (`features/footer/components/zoom/zoom.controller.ts`).
 * The App bridge's `useZoom()` shares the instance. The view mounts and unmounts with the
 * `footer.zoom` toggle; the controller does not.
 */
import { useRoot } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import { useState } from 'react';
import { useZoomBridge } from './zoom.bridge';
import { ZoomView } from './zoom.view';

/** The child's api, derived from the root accessor (no controller import). */
type ZoomApi = ReturnType<AppApi['ensureZoom']>;

export function ZoomControl(): React.JSX.Element {
  const app = useRoot<AppApi>();
  const [api] = useState(() => app.ensureZoom());
  return <ZoomBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function ZoomBound({ api }: { api: ZoomApi }) {
  const controller = useZoomBridge(api);
  return <ZoomView controller={controller} />;
}
