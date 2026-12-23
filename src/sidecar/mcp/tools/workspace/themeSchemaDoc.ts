/** The theme's structure as `theme_schema_get` tells it to an assistant. */
import { THEME_HARMONIES, THEME_STYLES, THEME_TEMPERATURES } from '@shared/theme/types';

/** `"a" | "b" | "c"`, for the schema text an assistant reads. */
const oneOf = (values: readonly string[]): string => values.map((v) => `"${v}"`).join(' | ');

export const THEME_SCHEMA_DOC = {
  description:
    'Monghoul theme structure. The theme uses a three-layer cascade: Palette (seed colors) → Global Colors → Section Overrides. You can provide just a palette to auto-generate everything, or specify individual colors for full control.',
  structure: {
    id: 'string — unique theme ID (e.g. "my-dark-theme")',
    name: 'string — display name (e.g. "My Dark Theme")',
    isBuiltIn: 'boolean — always false for custom themes',
    version: 'number — always 2',
    palette: {
      description:
        'Optional seed colors and generation words. If provided, global colors will be auto-derived from these. You can then override specific colors in the colors section.',
      fields: {
        brand: 'string (hex) — required — primary accent color',
        brandAlt: 'string (hex) — optional — secondary accent, defaults to darker brand',
        background: 'string (hex) — required — main background color',
        foreground: 'string (hex) — required — main text color',
        neutral: 'string (hex) — optional — neutral gray, auto-derived from bg/fg',
        error: 'string (hex) — optional — defaults to red',
        warning: 'string (hex) — optional — defaults to amber',
        success: 'string (hex) — optional — defaults to green',
        info: 'string (hex) — optional — defaults to blue',
        style: `${oneOf(THEME_STYLES)} — optional — the generation style, defaults to "balanced"`,
        harmony: `${oneOf(THEME_HARMONIES)} — optional — where the accent sits relative to the brand, defaults to "auto" (accent equals secondary)`,
        accent: 'string (hex) — optional — a hand-picked accent, beats harmony',
        temperature: `${oneOf(THEME_TEMPERATURES)} — optional — the hue the surfaces lean toward, defaults to "brand"`,
        highContrast:
          'boolean — optional — true raises every contrast target to AAA (7:1), defaults to the standard targets'
      }
    },
    colors: {
      core: {
        primary: 'Main accent/brand color',
        secondary: 'Secondary accent color',
        background: 'App background',
        foreground: 'Main text color'
      },
      surfaces: {
        backgroundSecondary: 'Panel/card backgrounds',
        backgroundTertiary: 'Elevated/nested surfaces',
        foregroundSecondary: 'Secondary text',
        foregroundTertiary: 'Muted/tertiary text'
      },
      borders: {
        border: 'Default border color',
        borderHover: 'Border on hover',
        borderFocus: 'Border on focus (usually primary)'
      },
      semantic: {
        error: 'Error/danger red',
        warning: 'Warning amber',
        success: 'Success green',
        info: 'Info blue'
      },
      interaction: {
        action: 'Action button background (usually primary)',
        actionText: 'Text on action buttons',
        selection: 'Selected item background',
        highlight:
          'Search match background. Distinct from selection so a match inside a selected row stays readable. Defaults to the warning colour.',
        hover: 'Hover state background',
        active: 'Active/pressed state',
        disabled: 'Disabled state color'
      },
      chartColors: {
        description:
          'Array of 12 hex color strings for chart series. Auto-derived from brand hue when using palette. Override to customize chart colors.',
        example: '["#30b378", "#9496e3", "#c99336", ...]'
      },
      mongoTypes: {
        description:
          'Colors for the value types the result viewer shows, for MongoDB and PostgreSQL alike: a PostgreSQL integer takes int32, bigint long, numeric decimal128, real and double precision double, json and jsonb object, bytea binary; interval and other are PostgreSQL only',
        types: [
          'string',
          'number',
          'boolean',
          'objectId',
          'date',
          'long',
          'int32',
          'double',
          'decimal128',
          'binary',
          'timestamp',
          'uuid',
          'regexp',
          'object',
          'array',
          'null',
          'undefined',
          'minKey',
          'maxKey',
          'symbol',
          'code',
          'dbRef',
          'interval',
          'other'
        ],
        example: '{ "string": "#10b981", "number": "#3b82f6", "boolean": "#a855f7" }'
      },
      sections: {
        resultViewer: {
          description: 'Override colors specifically for the query result viewer',
          fields: [
            'headerBackground',
            'headerBorder',
            'headerText',
            'rowHoverBackground',
            'rowAlternateBackground',
            'jsonKeyColor',
            'jsonStringColor',
            'jsonNumberColor',
            'jsonBooleanColor',
            'jsonNullColor',
            'treeExpanderColor',
            'treeExpanderHover'
          ]
        },
        indexes: {
          description: 'Badge colors for index properties',
          fields: [
            'uniqueBadgeBackground',
            'uniqueBadgeText',
            'sparseBadgeBackground',
            'sparseBadgeText',
            'backgroundBadgeBackground',
            'backgroundBadgeText',
            'partialBadgeBackground',
            'partialBadgeText',
            'sizeBadgeBackground',
            'sizeBadgeText'
          ]
        }
      }
    },
    fonts: {
      family: 'Font family string (e.g. "IBM Plex Sans, sans-serif")',
      sizes: { xs: '10px', sm: '12px', base: '14px', lg: '16px', xl: '18px' },
      weights: { normal: 400, medium: 500, semibold: 600, bold: 700 },
      lineHeights: { tight: '1.25', normal: '1.5', relaxed: '1.75' }
    },
    monaco: {
      source: '"custom" for custom theme, "preset" for built-in VS Code themes',
      custom: {
        base: '"vs-dark", "vs", or "hc-black"',
        inherit: true,
        rules: '[{token, foreground, background, fontStyle}]',
        colors: 'Record<string, string> — editor color overrides',
        font: '{ family, size, lineHeight }'
      }
    }
  },
  tips: [
    'Start with palette (brand, background, foreground) and let colors auto-derive',
    'Override specific colors only where the auto-derived values do not look right',
    'Use theme_get to inspect a working theme as a reference',
    'Dark themes: background < #303030, foreground > #c0c0c0',
    'Light themes: background > #e0e0e0, foreground < #404040',
    'Type colors should be distinct from each other for readability',
    'Export themes from the UI editor via JSON for sharing'
  ]
};
