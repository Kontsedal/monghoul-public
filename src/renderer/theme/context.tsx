/** The theme context: theme state and management for the React tree. */

import { useQuery } from '@kontsedal/olas-react';
import { trpcClient } from '@renderer/platform/client';
import { logger } from '@renderer/utils/logger';
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { isDarkColor } from './colors';
import { DEFAULT_THEME_VALUES, getDefaultTheme } from './defaults';
import { applyThemeReported } from './reportedApply';
import { validateTheme } from './resolver';
import type { ThemeConfig } from './types';
import { useThemeReads } from './useThemeReads';

interface ThemeContextValue {
  currentTheme: ThemeConfig;
  themes: Array<{ id: string; name: string; isBuiltIn: boolean }>;
  isLoading: boolean;
  setActiveTheme: (themeId: string) => Promise<void>;
  refreshThemes: () => Promise<void>;
  /** Preview a theme locally without persisting to DB. Suppresses auto-apply from DB refetches. */
  previewTheme: (theme: ThemeConfig | null) => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

/**
 * Report the applied theme as telemetry context, on a real apply only: the live preview would send
 * one per drag frame. Fire-and-forget.
 */
function reportThemeContext(theme: ThemeConfig): void {
  // The resolved background, read back from the document variable just written.
  const bg =
    typeof document === 'undefined'
      ? ''
      : getComputedStyle(document.documentElement).getPropertyValue('--color-background').trim();
  if (!bg) return;
  /* `try` around the call too: a mocked client without the route throws synchronously, which
     must not fail the theme. */
  try {
    void trpcClient.telemetry.setThemeContext
      .mutate({ theme: theme.id, mode: isDarkColor(bg) ? 'dark' : 'light' })
      .catch(() => {});
  } catch {
    // Reporting is best-effort. A theme that applied is not a failure because nobody counted it.
  }
}

export function ThemeProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [currentTheme, setCurrentTheme] = useState<ThemeConfig>(DEFAULT_THEME_VALUES);
  const currentThemeJSONRef = useRef('');
  const [isLoading, setIsLoading] = useState(true);
  // When true, the auto-apply effect skips overwriting CSS variables.
  // Used by the theme editor panel to prevent DB refetches from clobbering live edits.
  const previewActiveRef = useRef(false);
  /** Bumped when a preview ends, to re-run the resolve effect; a ref change renders nothing. */
  const [previewEndedTick, setPreviewEndedTick] = useState(0);
  /** One-shot latch for the first-boot `setActive` write — see the effect below. */
  const defaultPersistedRef = useRef(false);

  // The three theme reads come off the root's `theme` subscriptions, shared by the main and
  // detached roots.
  const reads = useThemeReads();
  const themesQuery = useQuery(reads.all);
  const activeThemeIdQuery = useQuery(reads.activeId);
  const activeThemeQuery = useQuery(reads.active);

  /**
   * Determine and apply the theme. Not listed as deps: `currentTheme.id`, which this effect sets,
   * and the two `refetch` handles. `previewEndedTick` re-runs it after a preview.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: see the comment above — the data this resolves from is listed; the guard read and the two refetch handles are deliberately not.
  useEffect(() => {
    if (activeThemeIdQuery.isLoading || themesQuery.isLoading) return;
    // Skip auto-apply while the theme editor panel is doing live preview
    if (previewActiveRef.current) return;

    try {
      let theme: ThemeConfig | null = null;
      // Respect system dark/light preference when no theme has been explicitly set
      const systemPrefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
      const defaultThemeId = systemPrefersDark ? 'monghoul-dark' : 'monghoul-light';
      const activeThemeId = activeThemeIdQuery.data || defaultThemeId;

      /**
       * Nothing persisted: save the OS-derived choice, or the theme would follow the OS at every
       * launch. Applied in this pass; the ref makes the write one-shot.
       */
      if (!activeThemeIdQuery.data && !defaultPersistedRef.current) {
        defaultPersistedRef.current = true;
        void trpcClient.themes.setActive
          .mutate(defaultThemeId)
          .then(() => Promise.all([activeThemeIdQuery.refetch(), activeThemeQuery.refetch()]))
          .catch((error) => {
            // Let a later pass try again — a failed write must not leave the choice unrecorded
            // forever, and applying the theme below is unaffected either way.
            defaultPersistedRef.current = false;
            logger.error('Failed to set default theme', error);
          });
      }

      // Try database theme first (covers both built-in and custom)
      if (
        !activeThemeQuery.isLoading &&
        activeThemeQuery.data?.config &&
        Object.keys(activeThemeQuery.data.config).length > 0
      ) {
        const dbTheme = activeThemeQuery.data.config as Partial<ThemeConfig>;
        if (dbTheme.id && dbTheme.name && dbTheme.id === activeThemeId) {
          theme = validateTheme(dbTheme);
        }
      }

      // Fall back to built-in defaults
      if (!theme) {
        const builtInTheme = getDefaultTheme(activeThemeId);
        if (builtInTheme && builtInTheme.id === activeThemeId) {
          theme = builtInTheme;
        }
      }

      // Last resort: a persisted id naming a theme that no longer exists (a custom theme the
      // user deleted from another window) resolves to the system default rather than nothing.
      if (!theme) {
        theme = getDefaultTheme(defaultThemeId);
      }

      const themeJSON = theme ? JSON.stringify(theme) : '';
      if (theme && themeJSON !== currentThemeJSONRef.current) {
        currentThemeJSONRef.current = themeJSON;
        setCurrentTheme(theme);
        applyThemeReported(theme);
        reportThemeContext(theme);
      }
    } catch (error) {
      logger.error('Failed to load theme', error);
      const fallbackTheme = getDefaultTheme('monghoul-dark');
      if (fallbackTheme.id !== currentTheme.id) {
        setCurrentTheme(fallbackTheme);
        applyThemeReported(fallbackTheme);
        reportThemeContext(fallbackTheme);
      }
    } finally {
      setIsLoading(false);
    }
  }, [
    activeThemeIdQuery.data,
    activeThemeQuery.data,
    activeThemeIdQuery.isLoading,
    activeThemeQuery.isLoading,
    themesQuery.isLoading,
    previewEndedTick
  ]);

  const setActiveTheme = useCallback(
    async (themeId: string) => {
      try {
        // `setActive` persists through the vanilla client, then refetches the two active
        // subscriptions the theme resolves from.
        await trpcClient.themes.setActive.mutate(themeId);
        await Promise.all([activeThemeIdQuery.refetch(), activeThemeQuery.refetch()]);
      } catch (error) {
        logger.error('Failed to set active theme', error);
        throw error;
      }
    },
    [activeThemeIdQuery, activeThemeQuery]
  );

  const refreshThemes = useCallback(async () => {
    await Promise.all([
      themesQuery.refetch(),
      activeThemeQuery.refetch(),
      activeThemeIdQuery.refetch()
    ]);
  }, [themesQuery, activeThemeQuery, activeThemeIdQuery]);

  /** Preview a theme locally. Pass null to end preview and resume normal DB-driven behaviour. */
  const previewTheme = useCallback((theme: ThemeConfig | null) => {
    if (theme) {
      previewActiveRef.current = true;
      setCurrentTheme(theme);
      applyThemeReported(theme);
    } else {
      /**
       * Ending a preview re-resolves: `currentTheme` still holds the draft, which after a rename
       * and
       * save has the old name. The JSON dedupe is cleared so that resolve is not skipped.
       */
      previewActiveRef.current = false;
      currentThemeJSONRef.current = '';
      setPreviewEndedTick((tick) => tick + 1);
    }
  }, []);

  // Build theme list from API response (built-in themes come with isBuiltIn=true from the server)
  const themes = React.useMemo(() => {
    if (!themesQuery.data || themesQuery.data.length === 0) {
      return [];
    }
    return themesQuery.data.map((t) => ({ id: t.id, name: t.name, isBuiltIn: !!t.isBuiltIn }));
  }, [themesQuery.data]);

  const value: ThemeContextValue = {
    currentTheme,
    themes,
    isLoading,
    setActiveTheme,
    refreshThemes,
    previewTheme
  };

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/** The theme context, or undefined outside a ThemeProvider. */
export function useThemeIfAny(): ThemeContextValue | undefined {
  return useContext(ThemeContext);
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
