/**
 * Unwraps `noConnectionsController`'s signals into the plain-value controller. Telemetry is
 * controller-owned; this only moves its computed across the memo boundary and pushes the Sidebar's
 * `onAddConnection` as a command, because construction reads props once. `useDrawer` is read here:
 * a context read is a bridge's job. Every write the view reaches is a controller function.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import { useDrawer } from '@renderer/contexts/drawerContext';
import type { noConnectionsController } from '@renderer/features/sidebar/components/noConnections/noConnections.controller';
import { useCallback, useEffect, useMemo } from 'react';
import type { NoConnectionsController } from './noConnections.view.types';

type Api = CtrlApi<typeof noConnectionsController>;

export function useNoConnectionsBridge(
  api: Api,
  onAddConnection: () => void
): NoConnectionsController {
  // The Sidebar's callback, pushed in as a command. This re-pushes when its identity moves;
  // `mutate`-style stability is not assumed.
  useEffect(() => {
    api.onAddConnectionCommand.set(onAddConnection);
  }, [api, onAddConnection]);

  const telemetryChecked = useValue(api.telemetryEnabled);
  const { openDrawer } = useDrawer();

  const onOpenSettings = useCallback(() => openDrawer('app-menu'), [openDrawer]);

  return useMemo(
    () => ({
      telemetry: { checked: telemetryChecked, onToggle: api.onToggleTelemetry },
      onAddConnection: api.onAddConnection,
      onOpenSettings
    }),
    [api, telemetryChecked, onOpenSettings]
  );
}
