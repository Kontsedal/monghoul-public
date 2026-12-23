import type { BeforeMount } from '@monaco-editor/react';
import { suppressMonacoWorkerNoise } from '@renderer/editor/monacoErrorFilter';
import { monaco } from '@renderer/editor/monacoSetup';
import { useAppEvents } from '@renderer/hooks/useAppEvents';
import type { MonacoFontOverrides } from '@renderer/theme';
import {
  applyMonacoFontSettings,
  monacoFontOptions,
  registerMonacoTheme,
  useTheme
} from '@renderer/theme';
import { useCallback, useEffect, useMemo, useRef } from 'react';

/**
 * Shared hook for Monaco editors: theme registration and switching, font settings and the editor
 * ref.
 *
 * There is no readiness gate: `monacoSetup` does its work at module scope and this file imports it,
 * so `initializeMonaco()` is already resolved. Keep that import static; it configures the loader.
 *
 * `fontOptions` is returned for the surface's creation `options`, because a font applied in
 * `onMount` arrives after the first paint. `applyMonacoFontSettings` is for a live editor whose
 * theme changed. `fontOverrides` keeps a surface's own font size through theme changes.
 */
export function useMonacoEditor(fontOverrides?: MonacoFontOverrides) {
  const events = useAppEvents();
  const { currentTheme } = useTheme();
  const editorRef = useRef<import('monaco-editor').editor.IStandaloneCodeEditor | null>(null);
  const themeIdRef = useRef(`theme-${currentTheme.id}`);

  // Read as primitives, so a call site can pass `editorOptions` straight in without memoising an
  // object first. The memo below then depends on three stable values rather than an identity
  // that changes every render.
  const overrideFamily = fontOverrides?.fontFamily;
  const overrideSize = fontOverrides?.fontSize;
  const overrideLineHeight = fontOverrides?.lineHeight;

  const overrides = useMemo<MonacoFontOverrides>(
    () => ({
      ...(overrideFamily !== undefined && { fontFamily: overrideFamily }),
      ...(overrideSize !== undefined && { fontSize: overrideSize }),
      ...(overrideLineHeight !== undefined && { lineHeight: overrideLineHeight })
    }),
    [overrideFamily, overrideSize, overrideLineHeight]
  );

  const fontOptions = useMemo(
    () => monacoFontOptions(currentTheme, overrides),
    [currentTheme, overrides]
  );

  // Monaco's two `Missing requestHandler` lines land during the worker handshake, so they only
  // need silencing while an editor exists. The refcount inside handles two editors.
  useEffect(() => suppressMonacoWorkerNoise(), []);

  // Re-apply theme when it changes (including font/color edits on the same theme ID)
  useEffect(() => {
    const themeId = `theme-${currentTheme.id}`;
    themeIdRef.current = themeId;

    registerMonacoTheme(themeId, currentTheme, monaco);
    if (editorRef.current) {
      editorRef.current.updateOptions({ theme: themeId });
      applyMonacoFontSettings(editorRef.current, currentTheme, overrides);
    }
  }, [currentTheme, overrides]);

  /**
   * Register the theme before the editor mounts.
   *
   * `registerMonacoTheme` is synchronous, which is what makes this work: `@monaco-editor/react`
   * creates the editor and calls `setTheme` in the same block, and Monaco answers an unknown
   * theme name with its light built-in.
   */
  const beforeMount: BeforeMount = useCallback(
    (monacoInstance) => {
      const themeId = `theme-${currentTheme.id}`;
      registerMonacoTheme(themeId, currentTheme, monacoInstance);
      themeIdRef.current = themeId;
    },
    [currentTheme]
  );

  /**
   * Keep the editor handle, and confirm the theme.
   *
   * The font is NOT written here. The creation options carry it, and writing it again from an
   * effect after the first paint is what made the text jump.
   */
  const onMount = useCallback((editor: import('monaco-editor').editor.IStandaloneCodeEditor) => {
    editorRef.current = editor;
    editor.updateOptions({ theme: themeIdRef.current });
  }, []);

  // Listen for live font changes from the theme editor panel
  useEffect(() => {
    return events.themeEditorFontChanged.on((theme) => {
      if (editorRef.current && theme?.monaco?.custom?.font) {
        applyMonacoFontSettings(editorRef.current, theme, overrides);
      }
    });
  }, [events, overrides]);

  return {
    currentTheme,
    editorRef,
    themeId: themeIdRef.current,
    fontOptions,
    beforeMount,
    onMount
  };
}
