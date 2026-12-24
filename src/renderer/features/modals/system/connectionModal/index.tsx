/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried. It is the shell, which holds the engine form.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type {
  ConnectionModalShellProps,
  connectionModalShellController
} from '@renderer/features/modals/system/connectionModal/connectionModalShell.controller';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { ConnectionModalShellView } from './connectionModalShell.view';

export type ConnectionModalProps = DistributiveOmit<ConnectionModalShellProps, 'modalId'>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export function ConnectionModal(_props: ConnectionModalProps): React.JSX.Element | null {
  const api = useModalApi<CtrlApi<typeof connectionModalShellController>>();
  if (api === null) return null;
  return <ConnectionModalShellView api={api} />;
}
