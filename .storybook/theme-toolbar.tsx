/**
 * Theme selection for stories: the toolbar dropdown and the one component that applies the theme.
 * Applying takes two calls: `applyThemeToDocument` writes the CSS variables, and `previewTheme`
 * tells the app's `ThemeProvider`, which Monaco and the footer read; miss one and the story is in
 * two palettes.
 *
 * One component, not a decorator plus a context consumer: Storybook applies `decorators[0]` closest
 * to the story, so the provider would end up inside the consumer and every story would render the
 * default dark theme, which hides the bug. `decorators.tsx` renders this inside `TRPCProvider`,
 * which `previewTheme` needs.
 */
import { applyThemeToDocument, getBuiltInThemes, getDefaultTheme, useTheme } from '@renderer/theme';
import { useEffect } from 'react';

const BUILT_IN_THEMES = getBuiltInThemes();

const DEFAULT_THEME_ID = 'monghoul-dark';

/** Storybook globalTypes config — defines the toolbar dropdown */
export const themeToolbarConfig = {
  theme: {
    name: 'Theme',
    description: 'Switch app theme',
    toolbar: {
      // `as const` so the literal survives: Storybook types `toolbar.icon` as a union of 205 icon
      // names, and a widened `string` does not satisfy it.
      icon: 'paintbrush' as const,
      title: 'Theme',
      items: BUILT_IN_THEMES.map((t) => ({
        value: t.id,
        title: t.name
      })),
      dynamicTitle: true
    }
  }
};

/**
 * Which theme this story is in: the toolbar's pick, else the story's own, else the default.
 *
 * The ORDER makes the toolbar an override rather than a constant, and that is the whole contract.
 * `globals.theme` is unset until a human uses the picker (or `bun run shot --theme` puts it on the
 * URL), so a story that declares `parameters.themeId` gets what it asked for and can still be
 * looked at in any other palette without a second story existing.
 */
export function resolveThemeId(context: {
  globals: Record<string, unknown>;
  parameters: Record<string, unknown>;
}): string {
  // Bracket access because both are Records: `noPropertyAccessFromIndexSignature` forbids the dot
  // form, which reads as a declared field it is not.
  const picked = context.globals['theme'] as string | undefined;
  const declared = context.parameters['themeId'] as string | undefined;
  return picked || declared || DEFAULT_THEME_ID;
}

/**
 * Applies `themeId` to the document AND to the app's theme context.
 *
 * Must be rendered inside `TRPCProvider` — `useTheme` is the app's own hook and there is no
 * provider above the root.
 */
export function ThemeSync({
  themeId,
  children
}: {
  themeId: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const { previewTheme } = useTheme();

  useEffect(() => {
    const theme = getDefaultTheme(themeId);
    applyThemeToDocument(theme);
    previewTheme(theme);
  }, [themeId, previewTheme]);

  return <>{children}</>;
}
