/**
 * Unwraps `userModalController`'s signals into the plain-value
 * `UserModalController` shape the view expects.
 *
 * Reading every signal at the top means the whole view re-renders on any change.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useQuery, useValue } from '@kontsedal/olas-react';
import type { userModalController } from '@renderer/features/modals/users/userModal/userModal.controller';
import type { UserModalController } from '@renderer/features/modals/users/userModal/userModal.types';
import { useMemo } from 'react';

type Api = CtrlApi<typeof userModalController>;

/**
 * The five field setters go through `api.form.fields.x.set`, not `useField().set`: `useField` makes
 * a new setter each render, and naming one in the memo would defeat it. Rooted at `api`, the
 * dependency never moves.
 */
export function useUserModalBridge(api: Api): UserModalController {
  const f = api.form.fields;
  const username = useField(f.username);
  const authDb = useField(f.authDb);
  const password = useField(f.password);
  const description = useField(f.description);
  const deleteAfterDate = useField(f.deleteAfterDate);

  const revealPassword = useValue(api.revealPassword);
  const roles = useValue(api.roles);
  const availableRoles = useQuery(api.availableRoles);
  const isAtlas = useValue(api.isAtlas);
  const atlasClusterName = useValue(api.atlasClusterName);
  const scopes = useValue(api.scopes);
  const hasSpecialChars = useValue(api.hasSpecialChars);
  const shellCommand = useValue(api.shellCommand);
  const canSubmit = useValue(api.canSubmit);
  const roleDiff = useValue(api.roleDiff);
  const isPending = useValue(api.isPending);

  return useMemo(
    () => ({
      mode: api.mode,
      connectionName: api.connectionName,
      modalId: api.modalId,
      closeModal: api.closeModal,

      username: username.value,
      setUsername: (value: string) => api.form.fields.username.set(value),
      authDb: authDb.value,
      setAuthDb: (value: string) => api.form.fields.authDb.set(value),
      password: password.value,
      setPassword: (value: string) => api.form.fields.password.set(value),
      revealPassword,
      setRevealPassword: (value) => api.revealPassword.set(value),
      generatePassword: api.generatePassword,
      hasSpecialChars,
      shellCommand,
      copyShellCommand: () => {
        void api.copyShellCommand();
      },

      roles,
      setRoles: (value) => api.roles.set(value),
      availableRoles: availableRoles.data ?? [],
      rolesLoading: availableRoles.isLoading,
      rolesError: availableRoles.status === 'error',
      wantsRoles: api.wantsRoles,
      roleDiff,

      isAtlas,
      description: description.value,
      setDescription: (value: string) => api.form.fields.description.set(value),
      deleteAfterDate: deleteAfterDate.value,
      setDeleteAfterDate: (value: string) => api.form.fields.deleteAfterDate.set(value),

      scopes,
      addScope: api.addScope,
      removeScope: api.removeScope,
      setScope: api.setScope,
      atlasClusterName,

      canSubmit,
      isPending,
      submit: api.submit
    }),
    [
      api,
      username.value,
      authDb.value,
      password.value,
      description.value,
      deleteAfterDate.value,
      scopes,
      atlasClusterName,
      revealPassword,
      roles,
      availableRoles.data,
      availableRoles.isLoading,
      availableRoles.status,
      isAtlas,
      hasSpecialChars,
      shellCommand,
      canSubmit,
      roleDiff,
      isPending
    ]
  );
}
