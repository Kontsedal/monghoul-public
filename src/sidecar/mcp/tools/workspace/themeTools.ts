import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { DARK_LUMINANCE, luminanceOf, parseCssColor } from '@shared/theme/colorParse';
import { THEME_HARMONIES, THEME_STYLES, THEME_TEMPERATURES } from '@shared/theme/types';
import { z } from 'zod';
import { broadcastEvent } from '../../../platform/eventBus';
import type { MCPToolContext } from '../../mcpToolContext';
import { THEME_SCHEMA_DOC } from './themeSchemaDoc';

/**
 * The palette with the editor's words, each checked against `ThemePalette`'s lists. Zod strips
 * unnamed keys. `highContrast` accepts `false`; only `true` is stored.
 */
export const paletteSchema = z.object({
  brand: z.string().describe('Primary accent color (hex)'),
  brandAlt: z.string().optional().describe('Secondary accent (hex)'),
  background: z.string().describe('Background color (hex)'),
  foreground: z.string().describe('Foreground/text color (hex)'),
  neutral: z.string().optional(),
  error: z.string().optional(),
  warning: z.string().optional(),
  success: z.string().optional(),
  info: z.string().optional(),
  style: z.enum(THEME_STYLES).optional().describe('Generation style. Absent means "balanced".'),
  harmony: z
    .enum(THEME_HARMONIES)
    .optional()
    .describe('Where the accent sits relative to the brand. Absent means "auto".'),
  accent: z.string().optional().describe('A hand-picked accent color (hex). It beats harmony.'),
  temperature: z
    .enum(THEME_TEMPERATURES)
    .optional()
    .describe('The hue the surfaces lean toward. Absent means "brand".'),
  highContrast: z
    .boolean()
    .optional()
    .describe('true raises every contrast target to AAA (7:1). Absent means the standard targets.')
});

/** Core colours without a palette; with one, they are derived, since explicit colours win. */
const CORE_COLOR_DEFAULTS = {
  primary: '#2cba7a',
  secondary: '#259d67',
  background: '#18181c',
  foreground: '#e1e4e8'
};

/** `theme_update`'s palette: any subset, merged into the stored one. */
export const paletteUpdateSchema = paletteSchema.partial();

/** Merge a palette update. `highContrast` is kept only as `true`, as the editor stores it. */
export function mergePalette(
  existing: Record<string, unknown> | undefined,
  update: z.infer<typeof paletteUpdateSchema>
): Record<string, unknown> {
  const { highContrast, ...rest } = { ...existing, ...update };
  return highContrast === true ? { ...rest, highContrast } : rest;
}

/** By the renderer's parser and threshold; an unreadable colour counts as dark. */
export function isDarkColorText(color: string): boolean {
  const rgba = parseCssColor(color);
  return rgba === null || luminanceOf(rgba) < DARK_LUMINANCE;
}

/**
 * The editor base for a ground colour: `vs` when the ground is not dark, `vs-dark` when it is
 * dark, unreadable or missing. `theme_create` and `theme_update` both use it.
 */
export function editorBaseOf(ground: unknown): 'vs' | 'vs-dark' {
  return typeof ground === 'string' && !isDarkColorText(ground) ? 'vs' : 'vs-dark';
}

/** `theme_create`'s arguments, as its input schema parses them. */
interface CreateThemeArgs {
  name: string;
  palette?: z.infer<typeof paletteSchema> | undefined;
  colors?: Record<string, unknown> | undefined;
  chartColors?: string[] | undefined;
  mongoTypes?: Record<string, string> | undefined;
  fonts?: Record<string, unknown> | undefined;
  monaco?: Record<string, unknown> | undefined;
}

/** The theme config `theme_create` stores. A pure function, so the colour rule has unit tests. */
export function createdThemeConfig(
  id: string,
  { name, palette, colors, chartColors, mongoTypes, fonts, monaco }: CreateThemeArgs
): Record<string, unknown> {
  const core: Partial<typeof CORE_COLOR_DEFAULTS> = palette ? {} : CORE_COLOR_DEFAULTS;
  const editorBackground = colors?.['background'] || core.background;
  const editorForeground = colors?.['foreground'] || core.foreground;
  // The editor base follows the ground the theme shows. It was always `vs-dark`, so a light
  // palette opened in the theme editor as a dark theme.
  const editorBase = editorBaseOf(editorBackground ?? palette?.background);
  return {
    id,
    name,
    isBuiltIn: false,
    version: 2,
    ...(palette ? { palette: mergePalette(undefined, palette) } : {}),
    colors: {
      ...core,
      ...(colors || {}),
      ...(chartColors ? { chartColors } : {}),
      ...(mongoTypes ? { mongoTypes } : {})
    },
    ...(fonts
      ? { fonts }
      : {
          fonts: {
            family: '\'IBM Plex Sans\', -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
            sizes: {
              xs: '10px',
              sm: '12px',
              base: '14px',
              lg: '16px',
              xl: '18px',
              '2xl': '20px',
              '3xl': '24px'
            },
            weights: { normal: 400, medium: 500, semibold: 600, bold: 700 },
            lineHeights: { tight: '1.25', normal: '1.5', relaxed: '1.75' }
          }
        }),
    monaco: monaco || {
      source: 'custom',
      custom: {
        base: editorBase,
        inherit: true,
        rules: [],
        // The same rule as the core colours. With a palette and no explicit colour,
        // `registerMonacoTheme` sets the editor's ground and text from the derived ones.
        colors: {
          ...(editorBackground ? { 'editor.background': editorBackground } : {}),
          ...(editorForeground ? { 'editor.foreground': editorForeground } : {})
        }
      }
    }
  };
}

/** `theme_update`'s arguments, as its input schema parses them. */
interface UpdateThemeArgs {
  name?: string | undefined;
  colors?: Record<string, unknown> | undefined;
  mongoTypes?: Record<string, string> | undefined;
  palette?: z.infer<typeof paletteUpdateSchema> | undefined;
  fonts?: Record<string, unknown> | undefined;
  monaco?: Record<string, unknown> | undefined;
}

/** The parts of a stored theme's `config` an update merges into. */
interface StoredThemeConfig {
  [key: string]: unknown;
  colors?: { mongoTypes?: Record<string, unknown> };
  palette?: Record<string, unknown>;
  fonts?: Record<string, unknown>;
  monaco?: { source?: string; custom?: Record<string, unknown> };
}

/**
 * The stored config; the editor base follows the ground only for a palette or background change.
 */
export function updatedThemeConfig(
  existingConfig: StoredThemeConfig,
  { name, colors, mongoTypes, palette, fonts, monaco }: UpdateThemeArgs
): Record<string, unknown> {
  const existingColors = existingConfig['colors'] || {};
  const updated: Record<string, unknown> = {
    ...existingConfig,
    ...(name ? { name } : {}),
    ...(palette ? { palette: mergePalette(existingConfig['palette'], palette) } : {}),
    colors: {
      ...existingColors,
      ...(colors || {}),
      ...(mongoTypes ? { mongoTypes: { ...existingColors.mongoTypes, ...mongoTypes } } : {})
    },
    ...(fonts ? { fonts: { ...existingConfig['fonts'], ...fonts } } : {}),
    ...(monaco ? { monaco: { ...existingConfig['monaco'], ...monaco } } : {})
  };
  const storedMonaco = existingConfig['monaco'];
  const ground =
    (updated['colors'] as Record<string, unknown>)['background'] ||
    (updated['palette'] as Record<string, unknown> | undefined)?.['background'];
  const touchesGround = palette !== undefined || colors?.['background'] !== undefined;
  if (touchesGround && !monaco && storedMonaco?.source === 'custom' && typeof ground === 'string') {
    updated['monaco'] = {
      ...storedMonaco,
      custom: { ...storedMonaco.custom, base: editorBaseOf(ground) }
    };
  }
  return updated;
}

export function registerThemeTools(server: MCPServer, deps: MCPToolContext) {
  const { themesModel } = deps;

  server.tool(
    'theme_list',
    'List all available UI themes with their IDs and names. Use theme_activate to switch, theme_get to inspect full config, or theme_schema_get to learn the structure for creating new themes.',
    {},
    async () => {
      const allThemes = await themesModel.getAll();
      const summary = allThemes.map((t) => ({
        id: t.id,
        name: t.name,
        isBuiltIn: t.isBuiltIn
      }));
      return { content: [{ type: 'text', text: JSON.stringify(summary) }] };
    }
  );

  server.tool(
    'theme_activate',
    'Set the active UI theme by ID. Use theme_list to see available theme IDs.',
    { themeId: z.string().nullable().describe('Theme ID to activate, or null to use default') },
    async ({ themeId }) => {
      /*
       * An id naming nothing is refused: stored, it would leave no resolvable theme. `null` resets.
       */
      if (themeId !== null) {
        const theme = await themesModel.getById(themeId);
        if (!theme) {
          return {
            content: [
              {
                type: 'text',
                text: `No theme with id "${themeId}". Call theme_list for the available ids, or pass null to reset to the default.`
              }
            ],
            isError: true
          };
        }
      }
      await themesModel.setActiveThemeId(themeId);
      broadcastEvent({ type: 'themes:invalidate' });
      return {
        content: [
          {
            type: 'text',
            text: themeId ? `Theme "${themeId}" activated` : 'Theme reset to default'
          }
        ]
      };
    }
  );

  server.tool(
    'theme_get',
    'Get the currently active theme with its full config (all colors, fonts, monaco editor settings). Use this to inspect theme structure before creating new themes.',
    {},
    async () => {
      const activeId = await themesModel.getActiveThemeId();
      if (!activeId)
        return { content: [{ type: 'text', text: 'No active theme (using default)' }] };
      const theme = await themesModel.getById(activeId);
      return { content: [{ type: 'text', text: JSON.stringify(theme) }] };
    }
  );

  server.tool(
    'theme_schema_get',
    `Get the complete theme structure documentation so you can create or modify themes. Returns the full schema with all color groups, type colors (MongoDB and PostgreSQL values), section overrides, font config, and Monaco editor settings. Use this BEFORE theme_create.`,
    {},
    async () => {
      return { content: [{ type: 'text', text: JSON.stringify(THEME_SCHEMA_DOC) }] };
    }
  );

  server.tool(
    'theme_create',
    'Create a new custom UI theme. Does NOT apply it — call theme_activate afterwards if the user wants to see it. Use theme_schema_get first to understand the structure. Provide a name and a palette to derive every color from it, or explicit colors.primary/secondary/background/foreground. Colors given next to a palette override the derived ones.',
    {
      name: z.string().min(1).describe('Display name for the theme'),
      palette: paletteSchema
        .optional()
        .describe(
          'Seed colors and generation words (style, harmony, accent, temperature, highContrast). Every color is derived from it, primary, secondary, background and foreground included, unless colors names it.'
        ),
      colors: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          'Explicit color overrides. Keys: primary, secondary, background, foreground, backgroundSecondary, etc. See theme_schema_get for full list. They beat the colors a palette derives. Without a palette, a core color left out gets a default.'
        ),
      chartColors: z
        .array(z.string())
        .optional()
        .describe(
          'Array of 12 hex color strings for chart series. Auto-derived from brand when using palette.'
        ),
      mongoTypes: z
        .record(z.string(), z.string())
        .optional()
        .describe(
          'Type colors of MongoDB and PostgreSQL values. Keys: string, number, boolean, objectId, interval, other, etc.'
        ),
      fonts: z.record(z.string(), z.unknown()).optional().describe('Font configuration override'),
      monaco: z.record(z.string(), z.unknown()).optional().describe('Monaco editor theme override')
    },
    async (args) => {
      try {
        const id = `custom-${Date.now().toString(36)}`;
        const config = createdThemeConfig(id, args);

        /*
         * Created, not applied: `theme_activate` does that, so a create cannot repaint the app
         * unasked.
         */
        await themesModel.create({ id, name: args.name, config });
        broadcastEvent({ type: 'themes:invalidate' });

        return {
          content: [
            {
              type: 'text',
              text: `Theme "${args.name}" created (id: ${id}). It is NOT active — creating a theme does not change what the user is looking at. Call theme_activate({themeId: "${id}"}) to apply it.`
            }
          ]
        };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Failed to create theme: ${(error as Error).message}` }],
          isError: true
        };
      }
    }
  );

  server.tool(
    'theme_update',
    'Update an existing custom theme. Cannot modify built-in themes. Provide only the fields you want to change.',
    {
      themeId: z.string().describe('ID of the theme to update'),
      name: z.string().optional().describe('New display name'),
      colors: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Color updates to merge into existing colors'),
      mongoTypes: z
        .record(z.string(), z.string())
        .optional()
        .describe('Type color updates to merge (MongoDB and PostgreSQL values)'),
      palette: paletteUpdateSchema
        .optional()
        .describe('Palette fields to merge. highContrast: false turns high contrast off.'),
      fonts: z.record(z.string(), z.unknown()).optional(),
      monaco: z.record(z.string(), z.unknown()).optional()
    },
    async ({ themeId, name, colors, mongoTypes, palette, fonts, monaco }) => {
      try {
        const existing = await themesModel.getById(themeId);
        if (!existing) {
          return {
            content: [{ type: 'text', text: `Theme "${themeId}" not found` }],
            isError: true
          };
        }

        const updatedConfig = updatedThemeConfig((existing.config || {}) as StoredThemeConfig, {
          name,
          colors,
          mongoTypes,
          palette,
          fonts,
          monaco
        });

        await themesModel.update(themeId, {
          ...(name ? { name } : {}),
          config: updatedConfig
        });
        broadcastEvent({ type: 'themes:invalidate' });

        return {
          content: [{ type: 'text', text: `Theme "${themeId}" updated successfully` }]
        };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Failed to update theme: ${(error as Error).message}` }],
          isError: true
        };
      }
    }
  );

  server.tool(
    'theme_delete',
    'Delete a custom theme. Cannot delete built-in themes.',
    { themeId: z.string().describe('ID of the theme to delete') },
    async ({ themeId }) => {
      try {
        const activeId = await themesModel.getActiveThemeId();
        await themesModel.delete(themeId);
        if (activeId === themeId) {
          /* Cleared, so the renderer derives the theme from the OS preference. */
          await themesModel.setActiveThemeId(null);
        }
        broadcastEvent({ type: 'themes:invalidate' });
        return { content: [{ type: 'text', text: `Theme "${themeId}" deleted` }] };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Failed to delete theme: ${(error as Error).message}` }],
          isError: true
        };
      }
    }
  );
}
