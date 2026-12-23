/**
 * Feature visibility context, behind the UI debloater. One load-once query into
 * `ui_state.featureVisibility` and one memoized value; a feature is hidden only when explicitly
 * `false`, so nothing flash-hides while loading. The read is olas-owned
 * (`data/queries/uiState.ts`, through the root's `ui` reads); the write goes through the vanilla
 * client. The provider owns the optimistic overlay, and `deps.features` mirrors the effective map
 * into olas.
 */

import { useQuery } from '@kontsedal/olas-react';
import { useUiReads } from '@renderer/hooks/useUiReads';
import { trpcClient } from '@renderer/platform/client';
import { logger } from '@renderer/utils/logger';
import type { ReactNode } from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';

type FeatureVisibility = Record<string, boolean>;

/** Stable empty-map reference so the loading-state fallback doesn't churn identities. */
const EMPTY_VISIBILITY: FeatureVisibility = {};

export interface FeatureVisibilityContextValue {
  /** Whether the persisted map has loaded from the server. */
  isLoaded: boolean;
  /** The current overrides map (reactive — drives the debloater UI). */
  visibility: FeatureVisibility;
  /** True if the feature should render (default true; false only if explicitly hidden). */
  isVisible: (featureId: string) => boolean;
  /** Show/hide a feature and persist (optimistic). */
  setVisible: (featureId: string, visible: boolean) => void;
}

const FeatureVisibilityContext = createContext<FeatureVisibilityContextValue>({
  isLoaded: false,
  visibility: {},
  isVisible: () => true,
  setVisible: () => {}
});

export function FeatureVisibilityProvider({
  children
}: {
  children: ReactNode;
}): React.JSX.Element {
  // The read is olas-owned, off the root's `ui` subscriptions (shared by the main and detached
  // roots). The never-stale option lives on the query spec (`data/queries/uiState.ts`).
  const query = useQuery(useUiReads().featureVisibility);

  // Seed local state from the server once, then treat it as source of truth so
  // toggles feel instant (persist happens async).
  const [local, setLocal] = useState<FeatureVisibility | null>(null);
  useEffect(() => {
    if (local === null && query.data) setLocal(query.data);
  }, [query.data, local]);

  const visibility = local ?? query.data ?? EMPTY_VISIBILITY;

  // Ref so `setVisible` always builds on the LATEST map — including server data
  // that has arrived before the seed effect set `local`. Building from a stale or
  // empty `prev` would silently drop previously-persisted hidden features.
  const visibilityRef = useRef(visibility);
  visibilityRef.current = visibility;

  const setVisible = useCallback((featureId: string, visible: boolean) => {
    const next: FeatureVisibility = { ...visibilityRef.current };
    if (visible) {
      // Visible is the default — drop the override to keep the map compact.
      delete next[featureId];
    } else {
      next[featureId] = false;
    }
    setLocal(next);
    // Persist through the vanilla client. The optimistic `local` overlay above is the source of
    // truth, so nothing invalidates the read — which is also why the query is never-stale.
    trpcClient.uiState.setFeatureVisibility
      .mutate({ visibility: next })
      .catch((err: unknown) => logger.error('Failed to persist feature visibility', err));
  }, []);

  const isVisible = useCallback(
    (featureId: string) => visibility[featureId] !== false,
    [visibility]
  );

  const value = useMemo<FeatureVisibilityContextValue>(
    () => ({
      isLoaded: local !== null || query.status === 'success',
      visibility,
      isVisible,
      setVisible
    }),
    [local, query.status, visibility, isVisible, setVisible]
  );

  return (
    <FeatureVisibilityContext.Provider value={value}>{children}</FeatureVisibilityContext.Provider>
  );
}

export function useFeatureVisibility(): FeatureVisibilityContextValue {
  return useContext(FeatureVisibilityContext);
}
