/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type {
  createIndexController,
  MongoCreateIndexApi,
  SqlCreateIndexApi
} from '@renderer/features/modals/collection/createIndexModal/createIndexModal.controller';
import type { CreateIndexModalProps } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useCreateIndexBridge } from './createIndexModal.bridge';
import { useSqlCreateIndexBridge } from './createIndexModal.sql.bridge';
import { CreateIndexView } from './createIndexModal.view';

export type { CreateIndexModalProps };

export function CreateIndexModal(_props: CreateIndexModalProps) {
  const api = useModalApi<CtrlApi<typeof createIndexController>>();
  if (api === null) return null;
  // A SQL table's index and MongoDB's share the view through two bridges.
  return api.kind === 'sql' ? <SqlCreateIndexBound api={api} /> : <CreateIndexBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function CreateIndexBound({ api }: { api: MongoCreateIndexApi }) {
  const controller = useCreateIndexBridge(api);
  return <CreateIndexView controller={controller} />;
}

function SqlCreateIndexBound({ api }: { api: SqlCreateIndexApi }) {
  const controller = useSqlCreateIndexBridge(api);
  return <CreateIndexView controller={controller} />;
}
