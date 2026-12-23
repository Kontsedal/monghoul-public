/**
 * Footer — attaches the view to the persistent Footer controller.
 *
 * `app.view.tsx` mounts this in **both** branches of its layout ternary, and the `hasConnections`
 * branch flip remounts it. A controller owned by the mounted view would be disposed and rebuilt,
 * losing the task popover's expanded flag and the MCP unread dot; as a persistent `ctx.attach`
 * child of the root (`app.ensureFooter()`) it survives the flip.
 *
 * `ensureFooter()` returns the api synchronously, so there is no null first frame.
 */
import { useRoot } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import { useState } from 'react';
import { useFooterBridge } from './footer.bridge';
import { FooterView } from './footer.view';

/** The persistent Footer child's api, derived from the root accessor (no controller import). */
type FooterApi = ReturnType<AppApi['ensureFooter']>;

export function Footer(): React.JSX.Element {
  const app = useRoot<AppApi>();
  const [api] = useState(() => app.ensureFooter());
  return <FooterBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally past the guard. */
function FooterBound({ api }: { api: FooterApi }) {
  const controller = useFooterBridge(api);
  return <FooterView controller={controller} />;
}
