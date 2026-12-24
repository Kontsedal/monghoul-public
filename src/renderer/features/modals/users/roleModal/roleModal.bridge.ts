/**
 * Unwraps `roleModalController`'s signals into the plain-value
 * `RoleModalController` the view expects.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useQuery, useValue } from '@kontsedal/olas-react';
import type { roleModalController } from '@renderer/features/modals/users/roleModal/roleModal.controller';
import type { RoleModalController } from '@renderer/features/modals/users/roleModal/roleModal.types';
import { useMemo } from 'react';

type Api = CtrlApi<typeof roleModalController>;

export function useRoleModalBridge(api: Api): RoleModalController {
  const roleName = useValue(api.roleName);
  const db = useValue(api.db);
  const privRows = useValue(api.privRows);
  const inheritedRoles = useValue(api.inheritedRoles);
  const availableRoles = useQuery(api.availableRoles);
  const canSubmit = useValue(api.canSubmit);
  const shellCommand = useValue(api.shellCommand);
  const isPending = useValue(api.isPending);
  const isAtlasManaged = useValue(api.isAtlasManaged);

  return useMemo(
    () => ({
      mode: api.mode,
      connectionName: api.connectionName,
      isAtlasManaged,
      modalId: api.modalId,
      closeModal: api.closeModal,

      roleName,
      setRoleName: (value) => api.roleName.set(value),
      db,
      setDb: (value) => api.db.set(value),

      privRows,
      addRow: api.addRow,
      removeRow: api.removeRow,
      setRowResource: api.setRowResource,
      toggleRowAction: api.toggleRowAction,
      toggleRowGroup: api.toggleRowGroup,

      inheritedRoles,
      setInheritedRoles: (value) => api.inheritedRoles.set(value),
      availableRoles: availableRoles.data ?? [],

      canSubmit,
      shellCommand,
      copyShellCommand: () => {
        void api.copyShellCommand();
      },
      isPending,
      submit: api.submit
    }),
    [
      api,
      roleName,
      db,
      privRows,
      inheritedRoles,
      availableRoles.data,
      canSubmit,
      shellCommand,
      isPending,
      isAtlasManaged
    ]
  );
}
