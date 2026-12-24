/**
 * The `uiState` read subscriptions a React provider or hook owns, held by whichever root a window
 * builds (`appController` or `detachedController`, both under `ui`). The providers
 * (`FeatureVisibilityContext`, `KeybindingProvider`, `TipProvider`) and hooks (`useAutoUpdater`,
 * `useSyncDateDisplayFormat`) serve both roots and read these through `useUiReads()` and
 * `useQuery`, because olas has no standalone subscription API. A read a controller owns stays a
 * plain `createQuery` there; olas dedupes by `queryId`, so both share one fetch. A plain `ctx`
 * factory like `themeReads(ctx)`: the lifetime is the root's.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { createQuery } from '@kontsedal/olas-core';
import {
  getAutoUpdateEnabledQuery,
  getDateDisplayFormatQuery,
  getDismissedTipsQuery,
  getFeatureVisibilityQuery,
  getKeybindingOverridesQuery,
  getTipsEnabledQuery
} from './queries/uiState';

export function uiReads(ctx: Ctx) {
  return {
    /** `FeatureVisibilityContext`'s read. */
    featureVisibility: createQuery(ctx, getFeatureVisibilityQuery, { key: () => [] }),
    /** `KeybindingProvider`'s read. */
    keybindingOverrides: createQuery(ctx, getKeybindingOverridesQuery, { key: () => [] }),
    /** `useAutoUpdater`'s read. */
    autoUpdateEnabled: createQuery(ctx, getAutoUpdateEnabledQuery, { key: () => [] }),
    /** `useSyncDateDisplayFormat`'s read. */
    dateDisplayFormat: createQuery(ctx, getDateDisplayFormatQuery, { key: () => [] }),
    /** `TipProvider`'s enable gate. */
    tipsEnabled: createQuery(ctx, getTipsEnabledQuery, { key: () => [] }),
    /** `TipProvider`'s server-dismissed set. */
    dismissedTips: createQuery(ctx, getDismissedTipsQuery, { key: () => [] })
  };
}

export type UiReads = ReturnType<typeof uiReads>;
