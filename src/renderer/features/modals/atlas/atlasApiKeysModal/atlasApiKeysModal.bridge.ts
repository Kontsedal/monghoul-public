/**
 * Unwraps `atlasApiKeysController`'s signals into the plain-value
 * `AtlasApiKeysController` the view expects.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useQuery, useValue } from '@kontsedal/olas-react';
import type { atlasApiKeysController } from '@renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.controller';
import type { AtlasApiKeysController } from '@renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.types';
import { useMemo } from 'react';

type Api = CtrlApi<typeof atlasApiKeysController>;

const MS_PER_DAY = 86_400_000;

/** Whole days from now until an ISO date, or `null` when there is no usable date. */
function daysUntil(iso: string | undefined): number | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  return Math.floor((time - Date.now()) / MS_PER_DAY);
}

export function useAtlasApiKeysBridge(api: Api): AtlasApiKeysController {
  const config = useQuery(api.config);
  const authType = useValue(api.authType);
  const publicKey = useField(api.publicKey);
  const privateKey = useField(api.privateKey);
  const clientId = useField(api.clientId);
  const clientSecret = useField(api.clientSecret);
  const projectId = useField(api.projectId);
  const revealPrivate = useValue(api.revealPrivate);
  const detected = useValue(api.detected);
  const canSubmit = useValue(api.canSubmit);
  const isPending = useValue(api.isPending);

  return useMemo(
    () => ({
      connectionName: api.connectionName,
      modalId: api.modalId,
      closeModal: api.closeModal,

      configured: config.data?.configured ?? false,
      existingProjectId: config.data?.projectId,
      existingClusterName: config.data?.clusterName,
      existingAuthType: config.data?.authType,
      existingSecretExpiresAt: config.data?.secretExpiresAt,
      // Derived HERE, not in the controller: it depends on the current time, so a controller-side
      // computed would be a value that goes stale without anything invalidating it. The view
      // re-renders when the config changes, which is when this can meaningfully change.
      secretExpiresInDays: daysUntil(config.data?.secretExpiresAt),

      authType,
      setAuthType: (value) => api.authType.set(value),

      publicKey: publicKey.value,
      // Setters come off `api`, not off the `useField` results: those are stable
      // for the controller's lifetime, so the memo only recomputes on a value
      // change rather than on every render.
      setPublicKey: (value) => api.publicKey.set(value),
      privateKey: privateKey.value,
      setPrivateKey: (value) => api.privateKey.set(value),
      clientId: clientId.value,
      setClientId: (value) => api.clientId.set(value),
      clientSecret: clientSecret.value,
      setClientSecret: (value) => api.clientSecret.set(value),
      revealPrivate,
      setRevealPrivate: (value) => api.revealPrivate.set(value),
      projectId: projectId.value,
      setProjectId: (value) => api.projectId.set(value),

      detected,
      autoDetect: api.autoDetect,
      submit: api.submit,
      disconnect: api.disconnect,
      canSubmit,
      isPending
    }),
    [
      api,
      config.data,
      authType,
      publicKey.value,
      privateKey.value,
      clientId.value,
      clientSecret.value,
      projectId.value,
      revealPrivate,
      detected,
      canSubmit,
      isPending
    ]
  );
}
