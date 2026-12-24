import { broadcastEvent } from '../../../../platform/eventBus';
import type { WaitOperations } from './oidcBrowserWait';
import { createOidcFlow } from './oidcFlow';
import { OidcSignIns } from './oidcSignIns';
import type { OidcStoredSignIns } from './oidcStoredSignIns';

/**
 * The runtime's one token store: the real flow, the event bus, the operations' progress text, and
 * the sign-ins kept between starts when the runtime has them.
 */
export function createOidcSignIns(
  operations: WaitOperations,
  stored?: OidcStoredSignIns
): OidcSignIns {
  return new OidcSignIns({
    flow: createOidcFlow(),
    broadcast: broadcastEvent,
    operations,
    ...(stored ? { stored } : {})
  });
}
