/**
 * Unwraps `redisFormController`'s signals into the plain values its view reads, and owns the
 * form event, which is React's concern.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { redisFormController } from '@renderer/features/modals/system/connectionModal/redis/redisForm.controller';
import type { RedisFormModel } from '@renderer/features/modals/system/connectionModal/redis/redisForm.types';
import { useMemo } from 'react';

export type RedisFormApi = CtrlApi<typeof redisFormController>;

export function useRedisFormBridge(api: RedisFormApi): RedisFormModel {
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

  return useMemo(
    () => ({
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
      browseFile: (field) => void api.browseFile(field),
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
      reloadProfile: () => void api.reloadProfile()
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
      profileDeleted
    ]
  );
}
