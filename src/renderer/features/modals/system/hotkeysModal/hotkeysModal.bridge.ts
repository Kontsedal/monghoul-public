/**
 * Unwraps `hotkeysModalController`'s signals into the plain-value controller the
 * view expects.
 *
 * No react-query read at all: everything comes from `deps.keybindings`, which the
 * provider feeds.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type { hotkeysModalController } from '@renderer/features/modals/system/hotkeysModal/hotkeysModal.controller';
import type { HotkeysModalController } from '@renderer/features/modals/system/hotkeysModal/hotkeysModal.types';
import { useMemo } from 'react';

type Api = CtrlApi<typeof hotkeysModalController>;

export function useHotkeysModalBridge(api: Api): HotkeysModalController {
  const groups = useValue(api.groups);
  const recordingId = useValue(api.recordingId);
  const pendingChord = useValue(api.pendingChord);
  const conflicts = useValue(api.conflicts);
  const reservedConflict = useValue(api.reservedConflict);
  const customizedCount = useValue(api.customizedCount);
  const search = useField(api.search);

  return useMemo(
    () => ({
      groups,
      search: search.value,
      onSearchChange: (value: string) => api.search.set(value),
      recordingId,
      pendingChord,
      conflicts,
      reservedConflict,
      customizedCount,
      isMac: api.isMac,
      startRecording: api.startRecording,
      capturePending: api.capturePending,
      rearm: api.rearm,
      commit: api.commit,
      cancelRecording: api.cancelRecording,
      resetBinding: api.resetBinding,
      resetAll: api.resetAll
    }),
    [
      api,
      groups,
      search.value,
      recordingId,
      pendingChord,
      conflicts,
      reservedConflict,
      customizedCount
    ]
  );
}
