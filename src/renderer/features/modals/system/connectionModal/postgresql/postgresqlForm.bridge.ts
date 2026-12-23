/**
 * Unwraps `postgresqlFormController`'s signals into the plain values its view reads, and owns
 * the form event, which is React's concern.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { postgresqlFormController } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.controller';
import type { PostgresqlFormModel } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.types';
import { useMemo } from 'react';

export type PostgresqlFormApi = CtrlApi<typeof postgresqlFormController>;

export function usePostgresqlFormBridge(api: PostgresqlFormApi): PostgresqlFormModel {
  const draft = useValue(api.draft);
  const errors = useValue(api.errors);
  const formError = useValue(api.formError);
  const tlsWeaker = useValue(api.tlsWeaker);
  const activeTab = useValue(api.activeTab);
  const secrets = useValue(api.secrets);
  const recordedHostKey = useValue(api.recordedHostKey);
  const pasteUrl = useValue(api.pasteUrl);
  const appliedUrl = useValue(api.appliedUrl);
  const testState = useValue(api.testState);
  const isLoading = useValue(api.isLoading);
  const staleSave = useValue(api.staleSave);
  const reloading = useValue(api.reloading);
  const profileDeleted = useValue(api.profileDeleted);
  const tree = useValue(api.tree);

  return useMemo(
    () => ({
      engine: api.engine,
      mode: api.mode,
      draft,
      update: api.update,
      errors,
      formError,
      tlsWeaker,
      activeTab,
      setActiveTab: api.showTab,
      secrets,
      clearSecret: api.clearSecret,
      undoClearSecret: api.undoClearSecret,
      recordedHostKey,
      forgetHostKey: () => void api.forgetHostKey(),
      browseCaFile: () => void api.browseCaFile(),
      browseSshKey: () => void api.browseSshKey(),
      pasteUrl,
      openPasteUrl: api.openPasteUrl,
      setPasteUrl: api.setPasteUrl,
      cancelPasteUrl: api.cancelPasteUrl,
      applyPasteUrl: api.applyPasteUrl,
      appliedUrl,
      testState,
      testConnection: () => void api.testConnection(),
      cancelTest: api.cancelTest,
      isLoading,
      handleSubmit: (event) => void api.submit(event),
      cancel: api.cancel,
      staleSave,
      reloading,
      profileDeleted,
      reloadProfile: () => void api.reloadProfile(),
      tree,
      updateTree: api.updateTree,
      treeFilter: api.treeFilter
    }),
    [
      api,
      draft,
      errors,
      formError,
      tlsWeaker,
      activeTab,
      secrets,
      recordedHostKey,
      pasteUrl,
      appliedUrl,
      testState,
      isLoading,
      staleSave,
      reloading,
      profileDeleted,
      tree
    ]
  );
}
