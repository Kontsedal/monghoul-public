/**
 * ATTACH, not construct: the controller belongs to the root's modal child, keyed by the ID this
 * modal opened with.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type {
  CreateTableModalProps,
  createTableModalController
} from '@renderer/features/modals/sql/createTableModal/createTableModal.controller';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useCreateTableBridge } from './createTableModal.bridge';
import { CreateTableView } from './createTableModal.view';

export function CreateTableModal(_props: CreateTableModalProps) {
  const api = useModalApi<CtrlApi<typeof createTableModalController>>();
  if (api === null) return null;
  return <CreateTableBound api={api} />;
}

function CreateTableBound({ api }: { api: CtrlApi<typeof createTableModalController> }) {
  const model = useCreateTableBridge(api);
  return <CreateTableView model={model} />;
}
