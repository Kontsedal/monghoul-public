/** Built-in theme definitions. */

import type { FontConfig, ThemeConfig } from './types';

const SHARED_FONTS: FontConfig = {
  family:
    '\'IBM Plex Sans Variable\', \'IBM Plex Sans\', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen, Ubuntu, Cantarell, "Fira Sans", "Droid Sans", "Helvetica Neue", sans-serif',
  sizes: {
    xs: '10px',
    sm: '12px',
    base: '14px',
    lg: '16px',
    xl: '18px',
    '2xl': '20px',
    '3xl': '24px'
  },
  weights: {
    normal: 400,
    medium: 500,
    semibold: 600,
    bold: 700
  },
  lineHeights: {
    tight: '1.25',
    normal: '1.5',
    relaxed: '1.75'
  }
};

const MONACO_FONT = {
  family:
    '"JetBrains Mono Variable", "JetBrains Mono", "Fira Code", "Cascadia Code", Consolas, monospace',
  size: 13,
  lineHeight: 20
};

export const DEFAULT_THEME_VALUES: ThemeConfig = {
  id: 'default',
  name: 'Default',
  isBuiltIn: true,
  version: 2,
  colors: {
    primary: '#2cba7a',
    secondary: '#26a36b',
    accent: '#26a36b',
    background: '#18181c',
    foreground: '#e1e4e8',
    backgroundSecondary: '#1f1f25',
    backgroundTertiary: '#282830',
    foregroundSecondary: '#8b929e',
    foregroundTertiary: '#88909d',
    border: '#32323c',
    borderHover: '#44444f',
    borderFocus: '#2cba7a',
    error: '#e66767',
    warning: '#e1a745',
    success: '#24b258',
    info: '#5a8fe4',
    action: '#2cba7a',
    actionText: '#000000',
    selection: '#2a3548',
    hover: '#24242c',
    active: '#16161a',
    disabled: '#5c6370',
    chartColors: [
      '#30b378',
      '#9496e3',
      '#c99336',
      '#dd80af',
      '#33acc1',
      '#de8484',
      '#b68ae0',
      '#d48e5c',
      '#789edb',
      '#de8291',
      '#30b360',
      '#d07edd'
    ]
  },
  fonts: SHARED_FONTS,
  monaco: {
    source: 'custom',
    custom: {
      base: 'vs-dark',
      inherit: true,
      rules: [],
      colors: {
        'editor.background': '#18181c',
        'editor.foreground': '#E1E4E8'
      }
    }
  }
};

const MONGHOUL_DARK_THEME: ThemeConfig = {
  id: 'monghoul-dark',
  name: 'Monghoul Dark',
  isBuiltIn: true,
  version: 2,
  palette: {
    brand: '#2cba7a',
    brandAlt: '#259d67',
    background: '#18181c',
    foreground: '#e1e4e8',
    error: '#e45858',
    warning: '#e1a745',
    success: '#24b258',
    info: '#4d86e2'
  },
  colors: {
    // Core
    primary: '#2cba7a',
    secondary: '#26a36b',
    accent: '#26a36b',
    background: '#18181c',
    foreground: '#e1e4e8',

    // Surfaces
    backgroundSecondary: '#1f1f25',
    backgroundTertiary: '#282830',
    foregroundSecondary: '#8b929e',
    foregroundTertiary: '#88909d',

    // Borders
    border: '#32323c',
    borderHover: '#44444f',
    borderFocus: '#2cba7a',

    // Semantics
    error: '#e66767',
    warning: '#e1a745',
    success: '#24b258',
    info: '#5a8fe4',

    // Interaction
    action: '#2cba7a',
    actionText: '#000000',
    selection: '#2a3548',
    hover: '#24242c',
    active: '#16161a',
    disabled: '#5c6370',

    // Chart series — 12 hues, each fitted to about 6:1 on both content surfaces so no
    // series shouts over another. Saturation is held near 58%.
    chartColors: [
      '#30b378',
      '#9496e3',
      '#c99336',
      '#dd80af',
      '#33acc1',
      '#de8484',
      '#b68ae0',
      '#d48e5c',
      '#789edb',
      '#de8291',
      '#30b360',
      '#d07edd'
    ],

    // MongoDB types — hue carries the meaning, and every value is fitted to about 6:1
    // on `background`. Saturation is held near 55% so a dense table of mixed types
    // reads as one surface. See `.wiki/decisions/the-brand-themes-are-fitted-not-picked.md`.
    mongoTypes: {
      string: '#31aa82', // green    — natural data
      number: '#7197d6', // blue     — numeric precision
      boolean: '#b082db', // purple   — binary logic
      objectId: '#c08e38', // amber    — identity/reference
      date: '#35a4b8', // cyan     — temporal
      long: '#8e90de', // indigo   — numeric family
      int32: '#8e90de', // indigo   — numeric family
      double: '#8e90de', // indigo   — numeric family
      decimal128: '#8e90de', // indigo   — numeric family
      binary: '#d777a7', // pink     — raw data
      timestamp: '#35a4b8', // cyan     — temporal
      uuid: '#a288dd', // violet   — identity
      regexp: '#cd8551', // orange   — patterns
      object: '#cd8551', // orange   — structure
      array: '#d97b8a', // rose     — collections
      null: '#9197a1', // muted gray   — absence
      undefined: '#9197a1', // muted gray   — absence
      minKey: '#9197a1', // muted gray   — boundary
      maxKey: '#9197a1', // muted gray   — boundary
      symbol: '#cb77d7', // fuchsia  — special
      code: '#31aa74', // green    — executable
      dbRef: '#d97b7b', // red      — reference
      interval: '#35a4b8', // PostgreSQL's interval, beside the temporal ones
      other: '#cb77d7' // the other PostgreSQL types
    },

    // Section overrides — fine-tuned per UI area
    sections: {
      resultViewer: {
        headerBackground: '#1f1f25',
        headerBorder: '#32323c',
        headerText: '#e1e4e8',
        rowHoverBackground: '#282830',
        rowAlternateBackground: '#1c1c22',
        editingOverlayBackground: '#1f1f25',
        editingInputBackground: '#282830',
        editingInputBorder: '#32323c',
        editingInputFocus: '#26a36b',
        cellPadding: '#18181c',
        tableHeaderBackground: '#1f1f25',
        tableHeaderBorder: '#32323c',
        paginationBackground: '#1f1f25',
        paginationBorder: '#32323c',
        emptyStateBackground: '#1c1c22',
        emptyStateIcon: '#44444f',
        loadingBackground: '#18181c',
        jsonKeyColor: '#b6a7e2', // violet   — keys stand out
        jsonStringColor: '#ceac6c', // warm gold — comfortable string reading
        jsonNumberColor: '#4dc498', // green    — numeric
        jsonBooleanColor: '#a7ade2', // indigo   — logic values
        jsonNullColor: '#8b929e', // mid-gray    — de-emphasized null
        treeExpanderColor: '#8b929e',
        treeExpanderHover: '#2cba7a'
      },
      indexes: {
        uniqueBadgeBackground: '#1a3a2a',
        uniqueBadgeText: '#41c371',
        sparseBadgeBackground: '#3a2e1a',
        sparseBadgeText: '#c6a34b',
        backgroundBadgeBackground: '#1a2a3a',
        backgroundBadgeText: '#79a2d5',
        partialBadgeBackground: '#2a3a1a',
        partialBadgeText: '#43c485',
        sizeBadgeBackground: '#2a2a32',
        sizeBadgeText: '#8b929e'
      }
    }
  },
  fonts: SHARED_FONTS,
  monaco: {
    source: 'custom',
    custom: {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '798191', fontStyle: 'italic' },
        { token: 'keyword', foreground: '47C588' },
        { token: 'string', foreground: 'CFAB68' },
        { token: 'number', foreground: '47C597' },
        { token: 'regexp', foreground: 'D7A67F' },
        { token: 'type', foreground: '91B3DC' },
        { token: 'class', foreground: 'B7A8E3' },
        { token: 'function', foreground: '91B3DC' },
        { token: 'variable', foreground: 'E1E4E8' },
        { token: 'constant', foreground: 'E1A0A0' },
        { token: 'operator', foreground: '47C588' },
        { token: 'string.key.json', foreground: '91B3DC' },
        { token: 'string.value.json', foreground: 'CFAB68' },
        { token: 'number.json', foreground: '47C597' },
        { token: 'keyword.json', foreground: 'B7A8E3' }
      ],
      colors: {
        'editor.background': '#18181c',
        'editor.foreground': '#E1E4E8',
        'editor.selectionBackground': '#2a3548',
        'editorCursor.foreground': '#47c588',
        'editorLineNumber.foreground': '#44444f',
        'editorLineNumber.activeForeground': '#8b929e',
        'editor.selectionHighlightBackground': '#2a3548',
        'editorBracketMatch.background': '#47c58810',
        'editorBracketMatch.border': '#47c58830',
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': '#32323c80',
        'scrollbarSlider.hoverBackground': '#44444f80',
        'scrollbarSlider.activeBackground': '#5c6370',
        'editorOverviewRuler.border': '#00000000',
        'editorOverviewRuler.errorForeground': '#00000000',
        'editorOverviewRuler.warningForeground': '#00000000',
        'editorOverviewRuler.infoForeground': '#00000000',
        'editorOverviewRuler.bracketMatchForeground': '#00000000'
      },
      font: MONACO_FONT
    }
  }
};

const MONGHOUL_LIGHT_THEME: ThemeConfig = {
  id: 'monghoul-light',
  name: 'Monghoul Light',
  isBuiltIn: true,
  version: 2,
  palette: {
    brand: '#0D7A4F',
    brandAlt: '#15A06A',
    background: '#fafaf8',
    foreground: '#1c2421',
    error: '#d72323',
    warning: '#a75c05',
    success: '#11803a',
    info: '#2563eb'
  },
  colors: {
    // Core
    primary: '#0d754c',
    secondary: '#107750',
    accent: '#107750',
    background: '#fafaf8',
    foreground: '#1c2421',

    // Surfaces — warm sage undertone instead of cold blue-gray
    backgroundSecondary: '#f1f3ef',
    backgroundTertiary: '#e5e9e2',
    foregroundSecondary: '#3e4d45',
    foregroundTertiary: '#5f6b63',

    // Borders — warm, matches surfaces
    border: '#d6dbd1',
    borderHover: '#bdc5b7',
    borderFocus: '#0D7A4F',

    // Semantics
    error: '#ca2121',
    warning: '#9b5505',
    success: '#107736',
    info: '#1c5cea',

    // Interaction — green-branded hover and selection
    action: '#0D7A4F',
    actionText: '#ffffff',
    selection: '#d2ece2',
    hover: '#ecf0e8',
    active: '#dce3d6',
    disabled: '#95a39b',

    chartColors: [
      '#0D7A4F',
      '#4338ca',
      '#b45309',
      '#be185d',
      '#0e7490',
      '#b91c1c',
      '#7e22ce',
      '#c2410c',
      '#1d4ed8',
      '#be123c',
      '#16a149',
      '#a21caf'
    ],

    // MongoDB types — 700-shade for good contrast on light background
    mongoTypes: {
      string: '#047857',
      number: '#1d4ed8',
      boolean: '#7e22ce',
      objectId: '#af5109',
      date: '#0e7490',
      long: '#4338ca',
      int32: '#4338ca',
      double: '#4338ca',
      decimal128: '#4338ca',
      binary: '#be185d',
      timestamp: '#0e7490',
      uuid: '#6d28d9',
      regexp: '#c0400c',
      object: '#c0400c',
      array: '#be123c',
      null: '#626f67',
      undefined: '#626f67',
      minKey: '#626f67',
      maxKey: '#626f67',
      symbol: '#a21caf',
      code: '#0D7A4F',
      dbRef: '#b91c1c',
      interval: '#0e7490', // PostgreSQL's interval, beside the temporal ones
      other: '#a21caf' // the other PostgreSQL types
    },

    sections: {
      resultViewer: {
        headerBackground: '#f1f3ef',
        headerBorder: '#d6dbd1',
        headerText: '#1c2421',
        rowHoverBackground: '#ecf0e8',
        rowAlternateBackground: '#f5f6f3',
        editingOverlayBackground: '#f1f3ef',
        editingInputBackground: '#ffffff',
        editingInputBorder: '#d6dbd1',
        editingInputFocus: '#0D7A4F',
        cellPadding: '#fafaf8',
        tableHeaderBackground: '#f1f3ef',
        tableHeaderBorder: '#d6dbd1',
        paginationBackground: '#f1f3ef',
        paginationBorder: '#d6dbd1',
        emptyStateBackground: '#f5f6f3',
        emptyStateIcon: '#b8c2b4',
        loadingBackground: '#fafaf8',
        jsonKeyColor: '#6d28d9',
        jsonStringColor: '#b91c1c',
        jsonNumberColor: '#047857',
        jsonBooleanColor: '#4338ca',
        jsonNullColor: '#66736a',
        treeExpanderColor: '#6d7b72',
        treeExpanderHover: '#0D7A4F'
      },
      indexes: {
        uniqueBadgeBackground: '#dcfce7',
        uniqueBadgeText: '#166534',
        sparseBadgeBackground: '#fef3c7',
        sparseBadgeText: '#92400e',
        backgroundBadgeBackground: '#dbeafe',
        backgroundBadgeText: '#1e40af',
        partialBadgeBackground: '#ecfccb',
        partialBadgeText: '#3f6212',
        sizeBadgeBackground: '#eef2eb',
        sizeBadgeText: '#33413a'
      }
    }
  },
  fonts: SHARED_FONTS,
  monaco: {
    source: 'custom',
    custom: {
      base: 'vs',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '69776E', fontStyle: 'italic' },
        { token: 'keyword', foreground: '0D7A4F' },
        { token: 'string', foreground: 'B91C1C' },
        { token: 'number', foreground: '047857' },
        { token: 'regexp', foreground: 'C2410C' },
        { token: 'type', foreground: '1D4ED8' },
        { token: 'class', foreground: '6D28D9' },
        { token: 'function', foreground: '1D4ED8' },
        { token: 'variable', foreground: '1C2421' },
        { token: 'constant', foreground: 'BE123C' },
        { token: 'operator', foreground: '0D7A4F' },
        { token: 'string.key.json', foreground: '1D4ED8' },
        { token: 'string.value.json', foreground: 'B91C1C' },
        { token: 'number.json', foreground: '047857' },
        { token: 'keyword.json', foreground: '6D28D9' }
      ],
      colors: {
        'editor.background': '#fafaf8',
        'editor.foreground': '#1c2421',
        'editor.selectionBackground': '#d2ece2',
        'editorCursor.foreground': '#0D7A4F',
        'editorLineNumber.foreground': '#95a39b',
        'editorLineNumber.activeForeground': '#6d7b72',
        'editor.selectionHighlightBackground': '#e0f0e8',
        'editorBracketMatch.background': '#0D7A4F10',
        'editorBracketMatch.border': '#0D7A4F30',
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': '#b8c2b470',
        'scrollbarSlider.hoverBackground': '#95a39b80',
        'scrollbarSlider.activeBackground': '#6d7b72',
        'editorOverviewRuler.border': '#00000000',
        'editorOverviewRuler.errorForeground': '#00000000',
        'editorOverviewRuler.warningForeground': '#00000000',
        'editorOverviewRuler.infoForeground': '#00000000',
        'editorOverviewRuler.bracketMatchForeground': '#00000000'
      },
      font: MONACO_FONT
    }
  }
};

// Midnight Ocean: deep navy with electric cyan accents.

const MIDNIGHT_OCEAN_THEME: ThemeConfig = {
  id: 'midnight-ocean',
  name: 'Midnight Ocean',
  isBuiltIn: true,
  version: 2,
  palette: {
    brand: '#22d3ee',
    brandAlt: '#06b6d4',
    background: '#0b1221',
    foreground: '#c8d6e5',
    error: '#f87171',
    warning: '#fbbf24',
    success: '#34d399',
    info: '#60a5fa'
  },
  colors: {
    primary: '#22d3ee',
    secondary: '#06b6d4',
    accent: '#06b6d4',
    background: '#0b1221',
    foreground: '#c8d6e5',

    backgroundSecondary: '#111d32',
    backgroundTertiary: '#172742',
    foregroundSecondary: '#7e8fa6',
    foregroundTertiary: '#798fac',

    border: '#1c3050',
    borderHover: '#26415e',
    borderFocus: '#22d3ee',

    error: '#f87171',
    warning: '#fbbf24',
    success: '#34d399',
    info: '#60a5fa',

    action: '#22d3ee',
    actionText: '#0b1221',
    selection: '#164e63',
    hover: '#132440',
    active: '#091525',
    disabled: '#4a5e78',

    chartColors: [
      '#22d3ee',
      '#c084fc',
      '#fbbf24',
      '#f472b6',
      '#34d399',
      '#f87171',
      '#818cf8',
      '#fb923c',
      '#60a5fa',
      '#fb7185',
      '#6ee7b7',
      '#e879f9'
    ],

    mongoTypes: {
      string: '#34d399',
      number: '#60a5fa',
      boolean: '#c084fc',
      objectId: '#fbbf24',
      date: '#22d3ee',
      long: '#818cf8',
      int32: '#818cf8',
      double: '#818cf8',
      decimal128: '#818cf8',
      binary: '#f472b6',
      timestamp: '#22d3ee',
      uuid: '#a78bfa',
      regexp: '#fb923c',
      object: '#fb923c',
      array: '#fb7185',
      null: '#7a90ac',
      undefined: '#7a90ac',
      minKey: '#7a90ac',
      maxKey: '#7a90ac',
      symbol: '#e879f9',
      code: '#06b6d4',
      dbRef: '#f87171',
      interval: '#22d3ee', // PostgreSQL's interval, beside the temporal ones
      other: '#e879f9' // the other PostgreSQL types
    },

    sections: {
      resultViewer: {
        headerBackground: '#111d32',
        headerBorder: '#1c3050',
        headerText: '#c8d6e5',
        rowHoverBackground: '#172742',
        rowAlternateBackground: '#0e1829',
        editingOverlayBackground: '#111d32',
        editingInputBackground: '#172742',
        editingInputBorder: '#1c3050',
        editingInputFocus: '#1399be',
        cellPadding: '#0b1221',
        tableHeaderBackground: '#111d32',
        tableHeaderBorder: '#1c3050',
        paginationBackground: '#111d32',
        paginationBorder: '#1c3050',
        emptyStateBackground: '#0e1829',
        emptyStateIcon: '#26415e',
        loadingBackground: '#0b1221',
        jsonKeyColor: '#67e8f9',
        jsonStringColor: '#fde68a',
        jsonNumberColor: '#6ee7b7',
        jsonBooleanColor: '#a5b4fc',
        jsonNullColor: '#7e8fa6',
        treeExpanderColor: '#7e8fa6',
        treeExpanderHover: '#22d3ee'
      },
      indexes: {
        uniqueBadgeBackground: '#0d3331',
        uniqueBadgeText: '#5eead4',
        sparseBadgeBackground: '#362a10',
        sparseBadgeText: '#fcd34d',
        backgroundBadgeBackground: '#152747',
        backgroundBadgeText: '#93c5fd',
        partialBadgeBackground: '#0f3a3a',
        partialBadgeText: '#67e8f9',
        sizeBadgeBackground: '#162030',
        sizeBadgeText: '#7e8fa6'
      }
    }
  },
  fonts: SHARED_FONTS,
  monaco: {
    source: 'custom',
    custom: {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '657FA0', fontStyle: 'italic' },
        { token: 'keyword', foreground: '22D3EE' },
        { token: 'string', foreground: 'FDE68A' },
        { token: 'number', foreground: '6EE7B7' },
        { token: 'regexp', foreground: 'FB923C' },
        { token: 'type', foreground: '60A5FA' },
        { token: 'class', foreground: 'C084FC' },
        { token: 'function', foreground: '67E8F9' },
        { token: 'variable', foreground: 'C8D6E5' },
        { token: 'constant', foreground: 'F87171' },
        { token: 'operator', foreground: '22D3EE' },
        { token: 'string.key.json', foreground: '67E8F9' },
        { token: 'string.value.json', foreground: 'FDE68A' },
        { token: 'number.json', foreground: '6EE7B7' },
        { token: 'keyword.json', foreground: 'C084FC' }
      ],
      colors: {
        'editor.background': '#0b1221',
        'editor.foreground': '#c8d6e5',
        'editor.selectionBackground': '#164e63',
        'editorCursor.foreground': '#22d3ee',
        'editorLineNumber.foreground': '#26415e',
        'editorLineNumber.activeForeground': '#7e8fa6',
        'editor.selectionHighlightBackground': '#164e6380',
        'editorBracketMatch.background': '#22d3ee10',
        'editorBracketMatch.border': '#22d3ee30',
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': '#1c305080',
        'scrollbarSlider.hoverBackground': '#26415e80',
        'scrollbarSlider.activeBackground': '#4a5e78',
        'editorOverviewRuler.border': '#00000000',
        'editorOverviewRuler.errorForeground': '#00000000',
        'editorOverviewRuler.warningForeground': '#00000000',
        'editorOverviewRuler.infoForeground': '#00000000',
        'editorOverviewRuler.bracketMatchForeground': '#00000000'
      },
      font: MONACO_FONT
    }
  }
};

// ---------------------------------------------------------------------------
// Rose Pine — soft, muted elegance with rose and gold
// Colours from Rosé Pine, https://github.com/rose-pine/rose-pine-theme, MIT licence.
// The licence text is in THIRD_PARTY_NOTICES.md.
// ---------------------------------------------------------------------------

const ROSE_PINE_THEME: ThemeConfig = {
  id: 'rose-pine',
  name: 'Rose Pine',
  isBuiltIn: true,
  version: 2,
  palette: {
    brand: '#eb6f92',
    brandAlt: '#f6c177',
    background: '#191724',
    foreground: '#e0def4',
    error: '#eb6f92',
    warning: '#f6c177',
    success: '#9ccfd8',
    info: '#c4a7e7'
  },
  colors: {
    primary: '#eb6f92',
    secondary: '#f6c177',
    accent: '#f6c177',
    background: '#191724',
    foreground: '#e0def4',

    backgroundSecondary: '#1f1d2e',
    backgroundTertiary: '#26233a',
    foregroundSecondary: '#908caa',
    foregroundTertiary: '#8d89a2',

    border: '#393552',
    borderHover: '#4a4560',
    borderFocus: '#eb6f92',

    error: '#eb6f92',
    warning: '#f6c177',
    success: '#9ccfd8',
    info: '#c4a7e7',

    action: '#eb6f92',
    actionText: '#191724',
    selection: '#312e47',
    hover: '#231f34',
    active: '#15131f',
    disabled: '#6e6a86',

    chartColors: [
      '#eb6f92',
      '#9ccfd8',
      '#f6c177',
      '#c4a7e7',
      '#56949f',
      '#ebbcba',
      '#31748f',
      '#ea9a97',
      '#3e8fb0',
      '#d4937c',
      '#908caa',
      '#e0def4'
    ],

    /*
     * `date` and `timestamp` take Rose Pine's rose, not the `string` hex, so the four types a grid
     * compares (string, number, date, objectId) stay distinct at 189° / 267° / 11° / 35°. Pine
     * (`#31748f`) is 3.38:1 on this background, under the 4.5:1 floor `themeContrast.client.test.ts`
     * holds value text to. Rose is 10.45:1, and `uuid` shares it because a temporal value and a
     * UUID never sit in one column comparison.
     */
    mongoTypes: {
      string: '#9ccfd8',
      number: '#c4a7e7',
      boolean: '#eb6f92',
      objectId: '#f6c177',
      date: '#ebbcba',
      long: '#c4a7e7',
      int32: '#c4a7e7',
      double: '#c4a7e7',
      decimal128: '#c4a7e7',
      binary: '#eb6f92',
      timestamp: '#ebbcba',
      uuid: '#ebbcba',
      regexp: '#f6c177',
      object: '#f6c177',
      array: '#eb6f92',
      null: '#6e6a86',
      undefined: '#6e6a86',
      minKey: '#6e6a86',
      maxKey: '#6e6a86',
      symbol: '#c4a7e7',
      code: '#31748f',
      dbRef: '#eb6f92',
      interval: '#ebbcba', // PostgreSQL's interval, beside the temporal ones
      other: '#c4a7e7' // the other PostgreSQL types
    },

    sections: {
      resultViewer: {
        headerBackground: '#1f1d2e',
        headerBorder: '#393552',
        headerText: '#e0def4',
        rowHoverBackground: '#26233a',
        rowAlternateBackground: '#1c1a29',
        editingOverlayBackground: '#1f1d2e',
        editingInputBackground: '#26233a',
        editingInputBorder: '#393552',
        editingInputFocus: '#b4637a',
        cellPadding: '#191724',
        tableHeaderBackground: '#1f1d2e',
        tableHeaderBorder: '#393552',
        paginationBackground: '#1f1d2e',
        paginationBorder: '#393552',
        emptyStateBackground: '#1c1a29',
        emptyStateIcon: '#4a4560',
        loadingBackground: '#191724',
        jsonKeyColor: '#ebbcba',
        jsonStringColor: '#f6c177',
        jsonNumberColor: '#9ccfd8',
        jsonBooleanColor: '#c4a7e7',
        jsonNullColor: '#908caa',
        treeExpanderColor: '#908caa',
        treeExpanderHover: '#eb6f92'
      },
      indexes: {
        uniqueBadgeBackground: '#1a2a2e',
        uniqueBadgeText: '#9ccfd8',
        sparseBadgeBackground: '#2e2418',
        sparseBadgeText: '#f6c177',
        backgroundBadgeBackground: '#221e33',
        backgroundBadgeText: '#c4a7e7',
        partialBadgeBackground: '#2a1c28',
        partialBadgeText: '#ebbcba',
        sizeBadgeBackground: '#232030',
        sizeBadgeText: '#908caa'
      }
    }
  },
  fonts: SHARED_FONTS,
  monaco: {
    source: 'custom',
    custom: {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '827E99', fontStyle: 'italic' },
        { token: 'keyword', foreground: 'EB6F92' },
        { token: 'string', foreground: 'F6C177' },
        { token: 'number', foreground: '9CCFD8' },
        { token: 'regexp', foreground: 'EBBCBA' },
        { token: 'type', foreground: 'C4A7E7' },
        { token: 'class', foreground: 'EBBCBA' },
        { token: 'function', foreground: 'C4A7E7' },
        { token: 'variable', foreground: 'E0DEF4' },
        { token: 'constant', foreground: 'EB6F92' },
        { token: 'operator', foreground: '908CAA' },
        { token: 'string.key.json', foreground: 'EBBCBA' },
        { token: 'string.value.json', foreground: 'F6C177' },
        { token: 'number.json', foreground: '9CCFD8' },
        { token: 'keyword.json', foreground: 'C4A7E7' }
      ],
      colors: {
        'editor.background': '#191724',
        'editor.foreground': '#e0def4',
        'editor.selectionBackground': '#312e47',
        'editorCursor.foreground': '#eb6f92',
        'editorLineNumber.foreground': '#4a4560',
        'editorLineNumber.activeForeground': '#908caa',
        'editor.selectionHighlightBackground': '#312e4780',
        'editorBracketMatch.background': '#eb6f9210',
        'editorBracketMatch.border': '#eb6f9230',
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': '#39355280',
        'scrollbarSlider.hoverBackground': '#4a456080',
        'scrollbarSlider.activeBackground': '#6e6a86',
        'editorOverviewRuler.border': '#00000000',
        'editorOverviewRuler.errorForeground': '#00000000',
        'editorOverviewRuler.warningForeground': '#00000000',
        'editorOverviewRuler.infoForeground': '#00000000',
        'editorOverviewRuler.bracketMatchForeground': '#00000000'
      },
      font: MONACO_FONT
    }
  }
};

// ---------------------------------------------------------------------------
// Nord Aurora — arctic cool with aurora borealis accents
// Colours from Nord, https://github.com/nordtheme/nord, MIT licence, modified.
// The licence text is in THIRD_PARTY_NOTICES.md.
// ---------------------------------------------------------------------------

const NORD_AURORA_THEME: ThemeConfig = {
  id: 'nord-aurora',
  name: 'Nord Aurora',
  isBuiltIn: true,
  version: 2,
  palette: {
    brand: '#a3be8c',
    brandAlt: '#88c0d0',
    background: '#2e3440',
    foreground: '#eceff4',
    error: '#d89fa4',
    warning: '#ebcb8b',
    success: '#a3be8c',
    info: '#96b1cb'
  },
  colors: {
    primary: '#abc496',
    secondary: '#8fc4d3',
    accent: '#8fc4d3',
    background: '#2e3440',
    foreground: '#eceff4',

    backgroundSecondary: '#3b4252',
    backgroundTertiary: '#434c5e',
    foregroundSecondary: '#d8dee9',
    foregroundTertiary: '#b4bcca',

    border: '#4c566a',
    borderHover: '#5c6780',
    borderFocus: '#a3be8c',

    error: '#dfb1b5',
    warning: '#ebcb8b',
    success: '#abc496',
    info: '#a9bfd4',

    action: '#a3be8c',
    actionText: '#2e3440',
    selection: '#3d4a5e',
    hover: '#353d4c',
    active: '#282e39',
    disabled: '#7b88a1',

    chartColors: [
      '#a3be8c',
      '#6f8fb5',
      '#ebcb8b',
      '#b48ead',
      '#88c0d0',
      '#c7757c',
      '#81a1c1',
      '#d08770',
      '#8fbcbb',
      '#d8dee9',
      '#c5849b',
      '#9bc4a0'
    ],

    mongoTypes: {
      string: '#acc795',
      number: '#a1c1e1',
      boolean: '#d9b3d2',
      objectId: '#ebcb8b',
      date: '#8ec6d6',
      long: '#9ec1ec',
      int32: '#9ec1ec',
      double: '#9ec1ec',
      decimal128: '#9ec1ec',
      binary: '#d9b3d2',
      timestamp: '#8ec6d6',
      uuid: '#d9b3d2',
      regexp: '#f5ac95',
      object: '#f5ac95',
      array: '#ffa6ae',
      null: '#b4bcca',
      undefined: '#b4bcca',
      minKey: '#b4bcca',
      maxKey: '#b4bcca',
      symbol: '#d9b3d2',
      code: '#acc795',
      dbRef: '#ffa6ae',
      interval: '#8ec6d6', // PostgreSQL's interval, beside the temporal ones
      other: '#d9b3d2' // the other PostgreSQL types
    },

    sections: {
      resultViewer: {
        headerBackground: '#3b4252',
        headerBorder: '#4c566a',
        headerText: '#eceff4',
        rowHoverBackground: '#434c5e',
        rowAlternateBackground: '#333a47',
        editingOverlayBackground: '#3b4252',
        editingInputBackground: '#434c5e',
        editingInputBorder: '#4c566a',
        editingInputFocus: '#8aad72',
        cellPadding: '#2e3440',
        tableHeaderBackground: '#3b4252',
        tableHeaderBorder: '#4c566a',
        paginationBackground: '#3b4252',
        paginationBorder: '#4c566a',
        emptyStateBackground: '#333a47',
        emptyStateIcon: '#5c6780',
        loadingBackground: '#2e3440',
        jsonKeyColor: '#8ec6d6',
        jsonStringColor: '#ebcb8b',
        jsonNumberColor: '#acc795',
        jsonBooleanColor: '#d9b3d2',
        jsonNullColor: '#b4bcca',
        treeExpanderColor: '#949eb0',
        treeExpanderHover: '#a3be8c'
      },
      indexes: {
        uniqueBadgeBackground: '#354035',
        uniqueBadgeText: '#a3be8c',
        sparseBadgeBackground: '#3e3929',
        sparseBadgeText: '#ebcb8b',
        backgroundBadgeBackground: '#2f3d4d',
        backgroundBadgeText: '#81a1c1',
        partialBadgeBackground: '#3a3228',
        partialBadgeText: '#d08770',
        sizeBadgeBackground: '#3a404c',
        sizeBadgeText: '#7b88a1'
      }
    }
  },
  fonts: SHARED_FONTS,
  monaco: {
    source: 'custom',
    custom: {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '919CB1', fontStyle: 'italic' },
        { token: 'keyword', foreground: '81A1C1' },
        { token: 'string', foreground: 'A3BE8C' },
        { token: 'number', foreground: 'BC94B5' },
        { token: 'regexp', foreground: 'EBCB8B' },
        { token: 'type', foreground: '8FBCBB' },
        { token: 'class', foreground: '88C0D0' },
        { token: 'function', foreground: '88C0D0' },
        { token: 'variable', foreground: 'ECEFF4' },
        { token: 'constant', foreground: 'D68D76' },
        { token: 'operator', foreground: '81A1C1' },
        { token: 'string.key.json', foreground: '88C0D0' },
        { token: 'string.value.json', foreground: 'A3BE8C' },
        { token: 'number.json', foreground: 'BC94B5' },
        { token: 'keyword.json', foreground: '81A1C1' }
      ],
      colors: {
        'editor.background': '#2e3440',
        'editor.foreground': '#eceff4',
        'editor.selectionBackground': '#3d4a5e',
        'editorCursor.foreground': '#a3be8c',
        'editorLineNumber.foreground': '#4c566a',
        'editorLineNumber.activeForeground': '#7b88a1',
        'editor.selectionHighlightBackground': '#3d4a5e80',
        'editorBracketMatch.background': '#88c0d010',
        'editorBracketMatch.border': '#88c0d030',
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': '#4c566a80',
        'scrollbarSlider.hoverBackground': '#5c678080',
        'scrollbarSlider.activeBackground': '#7b88a1',
        'editorOverviewRuler.border': '#00000000',
        'editorOverviewRuler.errorForeground': '#00000000',
        'editorOverviewRuler.warningForeground': '#00000000',
        'editorOverviewRuler.infoForeground': '#00000000',
        'editorOverviewRuler.bracketMatchForeground': '#00000000'
      },
      font: MONACO_FONT
    }
  }
};

// Ember Glow: warm dark with amber and burnt orange accents.

const EMBER_GLOW_THEME: ThemeConfig = {
  id: 'ember-glow',
  name: 'Ember Glow',
  isBuiltIn: true,
  version: 2,
  palette: {
    brand: '#ff9e64',
    brandAlt: '#e8915a',
    background: '#1a1210',
    foreground: '#e8ddd4',
    error: '#f7768e',
    warning: '#e0af68',
    success: '#73daca',
    info: '#7aa2f7'
  },
  colors: {
    primary: '#ff9e64',
    secondary: '#e8915a',
    accent: '#e8915a',
    background: '#1a1210',
    foreground: '#e8ddd4',

    backgroundSecondary: '#231c18',
    backgroundTertiary: '#2d2420',
    foregroundSecondary: '#a89a8e',
    foregroundTertiary: '#9a897b',

    border: '#3d322c',
    borderHover: '#52443c',
    borderFocus: '#ff9e64',

    error: '#f7768e',
    warning: '#e0af68',
    success: '#73daca',
    info: '#7aa2f7',

    action: '#ff9e64',
    actionText: '#1a1210',
    selection: '#3b2d22',
    hover: '#271e18',
    active: '#141010',
    disabled: '#6d5f54',

    chartColors: [
      '#ff9e64',
      '#7aa2f7',
      '#e0af68',
      '#bb9af7',
      '#73daca',
      '#f7768e',
      '#7dcfff',
      '#e8915a',
      '#9ece6a',
      '#2ac3de',
      '#ff7a93',
      '#41a6b5'
    ],

    mongoTypes: {
      string: '#73daca',
      number: '#7aa2f7',
      boolean: '#bb9af7',
      objectId: '#e0af68',
      date: '#7dcfff',
      long: '#7aa2f7',
      int32: '#7aa2f7',
      double: '#7aa2f7',
      decimal128: '#7aa2f7',
      binary: '#f7768e',
      timestamp: '#7dcfff',
      uuid: '#bb9af7',
      regexp: '#ff9e64',
      object: '#ff9e64',
      array: '#f7768e',
      null: '#9b8a7d',
      undefined: '#9b8a7d',
      minKey: '#9b8a7d',
      maxKey: '#9b8a7d',
      symbol: '#bb9af7',
      code: '#e8915a',
      dbRef: '#f7768e',
      interval: '#7dcfff', // PostgreSQL's interval, beside the temporal ones
      other: '#bb9af7' // the other PostgreSQL types
    },

    sections: {
      resultViewer: {
        headerBackground: '#231c18',
        headerBorder: '#3d322c',
        headerText: '#e8ddd4',
        rowHoverBackground: '#2d2420',
        rowAlternateBackground: '#1e1714',
        editingOverlayBackground: '#231c18',
        editingInputBackground: '#2d2420',
        editingInputBorder: '#3d322c',
        editingInputFocus: '#cc7e50',
        cellPadding: '#1a1210',
        tableHeaderBackground: '#231c18',
        tableHeaderBorder: '#3d322c',
        paginationBackground: '#231c18',
        paginationBorder: '#3d322c',
        emptyStateBackground: '#1e1714',
        emptyStateIcon: '#52443c',
        loadingBackground: '#1a1210',
        jsonKeyColor: '#ff9e64',
        jsonStringColor: '#e0af68',
        jsonNumberColor: '#73daca',
        jsonBooleanColor: '#bb9af7',
        jsonNullColor: '#a89a8e',
        treeExpanderColor: '#a89a8e',
        treeExpanderHover: '#ff9e64'
      },
      indexes: {
        uniqueBadgeBackground: '#1a2e2a',
        uniqueBadgeText: '#73daca',
        sparseBadgeBackground: '#302618',
        sparseBadgeText: '#e0af68',
        backgroundBadgeBackground: '#1a2240',
        backgroundBadgeText: '#7aa2f7',
        partialBadgeBackground: '#2e2018',
        partialBadgeText: '#ff9e64',
        sizeBadgeBackground: '#282018',
        sizeBadgeText: '#a89a8e'
      }
    }
  },
  fonts: SHARED_FONTS,
  monaco: {
    source: 'custom',
    custom: {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '8D7B6C', fontStyle: 'italic' },
        { token: 'keyword', foreground: 'FF9E64' },
        { token: 'string', foreground: 'E0AF68' },
        { token: 'number', foreground: '73DACA' },
        { token: 'regexp', foreground: 'FF9E64' },
        { token: 'type', foreground: '7AA2F7' },
        { token: 'class', foreground: 'BB9AF7' },
        { token: 'function', foreground: '7AA2F7' },
        { token: 'variable', foreground: 'E8DDD4' },
        { token: 'constant', foreground: 'F7768E' },
        { token: 'operator', foreground: 'FF9E64' },
        { token: 'string.key.json', foreground: 'FF9E64' },
        { token: 'string.value.json', foreground: 'E0AF68' },
        { token: 'number.json', foreground: '73DACA' },
        { token: 'keyword.json', foreground: 'BB9AF7' }
      ],
      colors: {
        'editor.background': '#1a1210',
        'editor.foreground': '#e8ddd4',
        'editor.selectionBackground': '#3b2d22',
        'editorCursor.foreground': '#ff9e64',
        'editorLineNumber.foreground': '#3d322c',
        'editorLineNumber.activeForeground': '#a89a8e',
        'editor.selectionHighlightBackground': '#3b2d2280',
        'editorBracketMatch.background': '#ff9e6410',
        'editorBracketMatch.border': '#ff9e6430',
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': '#3d322c80',
        'scrollbarSlider.hoverBackground': '#52443c80',
        'scrollbarSlider.activeBackground': '#6d5f54',
        'editorOverviewRuler.border': '#00000000',
        'editorOverviewRuler.errorForeground': '#00000000',
        'editorOverviewRuler.warningForeground': '#00000000',
        'editorOverviewRuler.infoForeground': '#00000000',
        'editorOverviewRuler.bracketMatchForeground': '#00000000'
      },
      font: MONACO_FONT
    }
  }
};

// ---------------------------------------------------------------------------
// Catppuccin Mocha — smooth pastels on warm dark base
// Colours from Catppuccin Mocha, https://github.com/catppuccin/catppuccin, MIT licence.
// The licence text is in THIRD_PARTY_NOTICES.md.
// ---------------------------------------------------------------------------

const CATPPUCCIN_MOCHA_THEME: ThemeConfig = {
  id: 'catppuccin-mocha',
  name: 'Catppuccin Mocha',
  isBuiltIn: true,
  version: 2,
  palette: {
    brand: '#cba6f7',
    brandAlt: '#f5c2e7',
    background: '#1e1e2e',
    foreground: '#cdd6f4',
    error: '#f38ba8',
    warning: '#fab387',
    success: '#a6e3a1',
    info: '#89b4fa'
  },
  colors: {
    primary: '#cba6f7',
    secondary: '#f5c2e7',
    accent: '#f5c2e7',
    background: '#1e1e2e',
    foreground: '#cdd6f4',

    backgroundSecondary: '#28283d',
    backgroundTertiary: '#313244',
    foregroundSecondary: '#a6adc8',
    foregroundTertiary: '#979aab',

    border: '#45475a',
    borderHover: '#585b70',
    borderFocus: '#cba6f7',

    error: '#f38ba8',
    warning: '#fab387',
    success: '#a6e3a1',
    info: '#89b4fa',

    action: '#cba6f7',
    actionText: '#1e1e2e',
    selection: '#33304a',
    hover: '#262638',
    active: '#191928',
    disabled: '#6c7086',

    chartColors: [
      '#cba6f7',
      '#a6e3a1',
      '#f38ba8',
      '#89dceb',
      '#fab387',
      '#89b4fa',
      '#f9e2af',
      '#94e2d5',
      '#f5c2e7',
      '#74c7ec',
      '#eba0ac',
      '#b4befe'
    ],

    mongoTypes: {
      string: '#a6e3a1',
      number: '#89b4fa',
      boolean: '#cba6f7',
      objectId: '#fab387',
      date: '#89dceb',
      long: '#74c7ec',
      int32: '#74c7ec',
      double: '#74c7ec',
      decimal128: '#74c7ec',
      binary: '#f38ba8',
      timestamp: '#89dceb',
      uuid: '#cba6f7',
      regexp: '#fab387',
      object: '#fab387',
      array: '#f38ba8',
      null: '#6c7086',
      undefined: '#6c7086',
      minKey: '#6c7086',
      maxKey: '#6c7086',
      symbol: '#f5c2e7',
      code: '#94e2d5',
      dbRef: '#f38ba8',
      interval: '#89dceb', // PostgreSQL's interval, beside the temporal ones
      other: '#f5c2e7' // the other PostgreSQL types
    },

    sections: {
      resultViewer: {
        headerBackground: '#28283d',
        headerBorder: '#45475a',
        headerText: '#cdd6f4',
        rowHoverBackground: '#313244',
        rowAlternateBackground: '#232336',
        editingOverlayBackground: '#28283d',
        editingInputBackground: '#313244',
        editingInputBorder: '#45475a',
        editingInputFocus: '#a88bdb',
        cellPadding: '#1e1e2e',
        tableHeaderBackground: '#28283d',
        tableHeaderBorder: '#45475a',
        paginationBackground: '#28283d',
        paginationBorder: '#45475a',
        emptyStateBackground: '#232336',
        emptyStateIcon: '#585b70',
        loadingBackground: '#1e1e2e',
        jsonKeyColor: '#89b4fa',
        jsonStringColor: '#a6e3a1',
        jsonNumberColor: '#fab387',
        jsonBooleanColor: '#cba6f7',
        jsonNullColor: '#a6adc8',
        treeExpanderColor: '#a6adc8',
        treeExpanderHover: '#cba6f7'
      },
      indexes: {
        uniqueBadgeBackground: '#1e3328',
        uniqueBadgeText: '#a6e3a1',
        sparseBadgeBackground: '#33281e',
        sparseBadgeText: '#fab387',
        backgroundBadgeBackground: '#1e2840',
        backgroundBadgeText: '#89b4fa',
        partialBadgeBackground: '#2d1e38',
        partialBadgeText: '#cba6f7',
        sizeBadgeBackground: '#2a2a3a',
        sizeBadgeText: '#a6adc8'
      }
    }
  },
  fonts: SHARED_FONTS,
  monaco: {
    source: 'custom',
    custom: {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '82859A', fontStyle: 'italic' },
        { token: 'keyword', foreground: 'CBA6F7' },
        { token: 'string', foreground: 'A6E3A1' },
        { token: 'number', foreground: 'FAB387' },
        { token: 'regexp', foreground: 'F38BA8' },
        { token: 'type', foreground: '89B4FA' },
        { token: 'class', foreground: 'F5C2E7' },
        { token: 'function', foreground: '89B4FA' },
        { token: 'variable', foreground: 'CDD6F4' },
        { token: 'constant', foreground: 'FAB387' },
        { token: 'operator', foreground: '94E2D5' },
        { token: 'string.key.json', foreground: '89B4FA' },
        { token: 'string.value.json', foreground: 'A6E3A1' },
        { token: 'number.json', foreground: 'FAB387' },
        { token: 'keyword.json', foreground: 'CBA6F7' }
      ],
      colors: {
        'editor.background': '#1e1e2e',
        'editor.foreground': '#cdd6f4',
        'editor.selectionBackground': '#33304a',
        'editorCursor.foreground': '#f5e0dc',
        'editorLineNumber.foreground': '#45475a',
        'editorLineNumber.activeForeground': '#a6adc8',
        'editor.selectionHighlightBackground': '#33304a80',
        'editorBracketMatch.background': '#cba6f710',
        'editorBracketMatch.border': '#cba6f730',
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': '#45475a80',
        'scrollbarSlider.hoverBackground': '#585b7080',
        'scrollbarSlider.activeBackground': '#6c7086',
        'editorOverviewRuler.border': '#00000000',
        'editorOverviewRuler.errorForeground': '#00000000',
        'editorOverviewRuler.warningForeground': '#00000000',
        'editorOverviewRuler.infoForeground': '#00000000',
        'editorOverviewRuler.bracketMatchForeground': '#00000000'
      },
      font: MONACO_FONT
    }
  }
};

// Sandstone: warm light theme with earthy terracotta accents.

const SANDSTONE_THEME: ThemeConfig = {
  id: 'sandstone',
  name: 'Sandstone',
  isBuiltIn: true,
  version: 2,
  palette: {
    brand: '#b45309',
    brandAlt: '#c2410c',
    background: '#faf6f1',
    foreground: '#292524',
    error: '#d02222',
    warning: '#a15804',
    success: '#117b38',
    info: '#2060eb'
  },
  colors: {
    primary: '#a14a08',
    secondary: '#b23c0b',
    accent: '#b23c0b',
    background: '#faf6f1',
    foreground: '#292524',

    backgroundSecondary: '#f0ebe4',
    backgroundTertiary: '#e7e0d8',
    foregroundSecondary: '#57534e',
    foregroundTertiary: '#6a635f',

    border: '#d6cfc7',
    borderHover: '#bfb5a8',
    borderFocus: '#b45309',

    error: '#c32020',
    warning: '#975304',
    success: '#107234',
    info: '#1557e7',

    action: '#b45309',
    actionText: '#ffffff',
    selection: '#fde68a40',
    hover: '#f0ebe4',
    active: '#e2dbd0',
    disabled: '#a8a29e',

    chartColors: [
      '#b45309',
      '#2563eb',
      '#159c47',
      '#7e22ce',
      '#0e7490',
      '#dc2626',
      '#4338ca',
      '#cc7006',
      '#be185d',
      '#047857',
      '#a21caf',
      '#c2410c'
    ],

    mongoTypes: {
      string: '#047454',
      number: '#1d4ed8',
      boolean: '#7e22ce',
      objectId: '#a64d09',
      date: '#0d6f8a',
      long: '#4338ca',
      int32: '#4338ca',
      double: '#4338ca',
      decimal128: '#4338ca',
      binary: '#be185d',
      timestamp: '#0d6f8a',
      uuid: '#6d28d9',
      regexp: '#b63d0c',
      object: '#b63d0c',
      array: '#be123c',
      null: '#6c6562',
      undefined: '#6c6562',
      minKey: '#6c6562',
      maxKey: '#6c6562',
      symbol: '#a21caf',
      code: '#a64d09',
      dbRef: '#b91c1c',
      interval: '#0d6f8a', // PostgreSQL's interval, beside the temporal ones
      other: '#a21caf' // the other PostgreSQL types
    },

    sections: {
      resultViewer: {
        headerBackground: '#f0ebe4',
        headerBorder: '#d6cfc7',
        headerText: '#292524',
        rowHoverBackground: '#ece5dc',
        rowAlternateBackground: '#f5f0ea',
        editingOverlayBackground: '#f0ebe4',
        editingInputBackground: '#faf6f1',
        editingInputBorder: '#d6cfc7',
        editingInputFocus: '#b45309',
        cellPadding: '#faf6f1',
        tableHeaderBackground: '#f0ebe4',
        tableHeaderBorder: '#d6cfc7',
        paginationBackground: '#f0ebe4',
        paginationBorder: '#d6cfc7',
        emptyStateBackground: '#f5f0ea',
        emptyStateIcon: '#bfb5a8',
        loadingBackground: '#faf6f1',
        jsonKeyColor: '#b05109',
        jsonStringColor: '#b91c1c',
        jsonNumberColor: '#047857',
        jsonBooleanColor: '#4338ca',
        jsonNullColor: '#736c67',
        treeExpanderColor: '#78716c',
        treeExpanderHover: '#b45309'
      },
      indexes: {
        uniqueBadgeBackground: '#dcfce7',
        uniqueBadgeText: '#166534',
        sparseBadgeBackground: '#fef3c7',
        sparseBadgeText: '#92400e',
        backgroundBadgeBackground: '#dbeafe',
        backgroundBadgeText: '#1e40af',
        partialBadgeBackground: '#fed7aa',
        partialBadgeText: '#9a3412',
        sizeBadgeBackground: '#f0ebe4',
        sizeBadgeText: '#57534e'
      }
    }
  },
  fonts: SHARED_FONTS,
  monaco: {
    source: 'custom',
    custom: {
      base: 'vs',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '77706C', fontStyle: 'italic' },
        { token: 'keyword', foreground: 'B45309' },
        { token: 'string', foreground: 'B91C1C' },
        { token: 'number', foreground: '047857' },
        { token: 'regexp', foreground: 'C2410C' },
        { token: 'type', foreground: '1D4ED8' },
        { token: 'class', foreground: '6D28D9' },
        { token: 'function', foreground: '1D4ED8' },
        { token: 'variable', foreground: '292524' },
        { token: 'constant', foreground: 'BE123C' },
        { token: 'operator', foreground: 'B45309' },
        { token: 'string.key.json', foreground: 'B45309' },
        { token: 'string.value.json', foreground: 'B91C1C' },
        { token: 'number.json', foreground: '047857' },
        { token: 'keyword.json', foreground: '6D28D9' }
      ],
      colors: {
        'editor.background': '#faf6f1',
        'editor.foreground': '#292524',
        'editor.selectionBackground': '#fde68a60',
        'editorCursor.foreground': '#b45309',
        'editorLineNumber.foreground': '#a8a29e',
        'editorLineNumber.activeForeground': '#78716c',
        'editor.selectionHighlightBackground': '#fde68a40',
        'editorBracketMatch.background': '#b4530910',
        'editorBracketMatch.border': '#b4530930',
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': '#d6cfc780',
        'scrollbarSlider.hoverBackground': '#bfb5a880',
        'scrollbarSlider.activeBackground': '#78716c',
        'editorOverviewRuler.border': '#00000000',
        'editorOverviewRuler.errorForeground': '#00000000',
        'editorOverviewRuler.warningForeground': '#00000000',
        'editorOverviewRuler.infoForeground': '#00000000',
        'editorOverviewRuler.bracketMatchForeground': '#00000000'
      },
      font: MONACO_FONT
    }
  }
};

// Arctic Light: cool blue-gray light theme with steel-teal accents.

const ARCTIC_LIGHT_THEME: ThemeConfig = {
  id: 'arctic-light',
  name: 'Arctic Light',
  isBuiltIn: true,
  version: 2,
  palette: {
    brand: '#0e7490',
    brandAlt: '#0369a1',
    background: '#f7f9fb',
    foreground: '#1b2733',
    error: '#d62323',
    warning: '#a65b05',
    success: '#117f3a',
    info: '#2563eb'
  },
  colors: {
    // Core
    primary: '#0e728e',
    secondary: '#0369a1',
    accent: '#0369a1',
    background: '#f7f9fb',
    foreground: '#1b2733',

    // Surfaces — cool slate undertone, the light counterpart to Midnight Ocean
    backgroundSecondary: '#eef2f6',
    backgroundTertiary: '#e3e9f0',
    foregroundSecondary: '#3f5266',
    foregroundTertiary: '#5a6a7c',

    // Borders — cool, matches surfaces
    border: '#d3dce5',
    borderHover: '#b4c2d1',
    borderFocus: '#0e7490',

    // Semantics
    error: '#cb2121',
    warning: '#9c5605',
    success: '#107837',
    info: '#1c5cea',

    // Interaction — teal-branded hover and selection
    action: '#0e7490',
    actionText: '#ffffff',
    selection: '#cce7f0',
    hover: '#e9eef4',
    active: '#dde5ed',
    disabled: '#93a5b8',

    chartColors: [
      '#0e7490',
      '#4338ca',
      '#b45309',
      '#be185d',
      '#16a049',
      '#b91c1c',
      '#7e22ce',
      '#c2410c',
      '#1d4ed8',
      '#be123c',
      '#0f766e',
      '#a21caf'
    ],

    // MongoDB types — 700-shade for good contrast on light background
    mongoTypes: {
      string: '#047857',
      number: '#1d4ed8',
      boolean: '#7e22ce',
      objectId: '#ae5009',
      date: '#0e7490',
      long: '#4338ca',
      int32: '#4338ca',
      double: '#4338ca',
      decimal128: '#4338ca',
      binary: '#be185d',
      timestamp: '#0e7490',
      uuid: '#6d28d9',
      regexp: '#be400c',
      object: '#be400c',
      array: '#be123c',
      null: '#5c6d80',
      undefined: '#5c6d80',
      minKey: '#5c6d80',
      maxKey: '#5c6d80',
      symbol: '#a21caf',
      code: '#0e7490',
      dbRef: '#b91c1c',
      interval: '#0e7490', // PostgreSQL's interval, beside the temporal ones
      other: '#a21caf' // the other PostgreSQL types
    },

    sections: {
      resultViewer: {
        headerBackground: '#eef2f6',
        headerBorder: '#d3dce5',
        headerText: '#1b2733',
        rowHoverBackground: '#e9eef4',
        rowAlternateBackground: '#f2f5f9',
        editingOverlayBackground: '#eef2f6',
        editingInputBackground: '#ffffff',
        editingInputBorder: '#d3dce5',
        editingInputFocus: '#0e7490',
        cellPadding: '#f7f9fb',
        tableHeaderBackground: '#eef2f6',
        tableHeaderBorder: '#d3dce5',
        paginationBackground: '#eef2f6',
        paginationBorder: '#d3dce5',
        emptyStateBackground: '#f2f5f9',
        emptyStateIcon: '#b4c2d1',
        loadingBackground: '#f7f9fb',
        jsonKeyColor: '#0369a1',
        jsonStringColor: '#b91c1c',
        jsonNumberColor: '#047857',
        jsonBooleanColor: '#6d28d9',
        jsonNullColor: '#5f7184',
        treeExpanderColor: '#6b7f94',
        treeExpanderHover: '#0e7490'
      },
      indexes: {
        uniqueBadgeBackground: '#d1fae5',
        uniqueBadgeText: '#065f46',
        sparseBadgeBackground: '#fef3c7',
        sparseBadgeText: '#92400e',
        backgroundBadgeBackground: '#dbeafe',
        backgroundBadgeText: '#1e40af',
        partialBadgeBackground: '#cffafe',
        partialBadgeText: '#155e75',
        sizeBadgeBackground: '#e3e9f0',
        sizeBadgeText: '#3f5266'
      }
    }
  },
  fonts: SHARED_FONTS,
  monaco: {
    source: 'custom',
    custom: {
      base: 'vs',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '627588', fontStyle: 'italic' },
        { token: 'keyword', foreground: '0E7490' },
        { token: 'string', foreground: 'B91C1C' },
        { token: 'number', foreground: '047857' },
        { token: 'regexp', foreground: 'C2410C' },
        { token: 'type', foreground: '1D4ED8' },
        { token: 'class', foreground: '6D28D9' },
        { token: 'function', foreground: '0369A1' },
        { token: 'variable', foreground: '1B2733' },
        { token: 'constant', foreground: 'BE123C' },
        { token: 'operator', foreground: '0E7490' },
        { token: 'string.key.json', foreground: '0369A1' },
        { token: 'string.value.json', foreground: 'B91C1C' },
        { token: 'number.json', foreground: '047857' },
        { token: 'keyword.json', foreground: '6D28D9' }
      ],
      colors: {
        'editor.background': '#f7f9fb',
        'editor.foreground': '#1b2733',
        'editor.selectionBackground': '#cce7f0',
        'editorCursor.foreground': '#0e7490',
        'editorLineNumber.foreground': '#93a5b8',
        'editorLineNumber.activeForeground': '#6b7f94',
        'editor.selectionHighlightBackground': '#cce7f080',
        'editorBracketMatch.background': '#0e749010',
        'editorBracketMatch.border': '#0e749030',
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': '#d3dce580',
        'scrollbarSlider.hoverBackground': '#b4c2d180',
        'scrollbarSlider.activeBackground': '#6b7f94',
        'editorOverviewRuler.border': '#00000000',
        'editorOverviewRuler.errorForeground': '#00000000',
        'editorOverviewRuler.warningForeground': '#00000000',
        'editorOverviewRuler.infoForeground': '#00000000',
        'editorOverviewRuler.bracketMatchForeground': '#00000000'
      },
      font: MONACO_FONT
    }
  }
};

// Plum Mist: lilac light theme with violet-plum accents. Text, brand and value colours are fitted.

const PLUM_MIST_THEME: ThemeConfig = {
  id: 'plum-mist',
  name: 'Plum Mist',
  isBuiltIn: true,
  version: 2,
  palette: {
    brand: '#682a72',
    brandAlt: '#5847c5',
    background: '#f9f5fb',
    foreground: '#231929',
    error: '#bd241f',
    warning: '#95500b',
    success: '#156f42',
    info: '#2759ce'
  },
  colors: {
    // Core
    primary: '#682a72',
    secondary: '#5847c5',
    accent: '#5847c5',
    background: '#f9f5fb',
    foreground: '#231929',

    // Surfaces — lilac on every surface
    backgroundSecondary: '#f2ecf6',
    backgroundTertiary: '#e9dfef',
    foregroundSecondary: '#55475e',
    foregroundTertiary: '#695d72',

    // Borders — lilac, matches surfaces
    border: '#dacbe4',
    borderHover: '#c3afd0',
    borderFocus: '#682a72',

    // Semantics
    error: '#bd241f',
    warning: '#95500b',
    success: '#156f42',
    info: '#2759ce',

    // Interaction — violet hover and selection
    action: '#682a72',
    actionText: '#ffffff',
    selection: '#e2d1f0',
    hover: '#eee6f3',
    active: '#e4d9ec',
    disabled: '#aa9eb3',

    chartColors: [
      '#9f3dae',
      '#177b8f',
      '#97570f',
      '#5868d0',
      '#1f754a',
      '#d0354e',
      '#834bc3',
      '#856d0f',
      '#1f6bad',
      '#c2492b',
      '#497224',
      '#c7387b'
    ],

    // MongoDB types — one contrast, at least 5.3:1 on both content surfaces
    mongoTypes: {
      string: '#136a4a',
      number: '#2e58ba',
      boolean: '#8232c8',
      objectId: '#86510c',
      date: '#106677',
      long: '#3f4ecf',
      int32: '#3f4ecf',
      double: '#3f4ecf',
      decimal128: '#3f4ecf',
      binary: '#a92a6a',
      timestamp: '#106677',
      uuid: '#6741d0',
      regexp: '#9d4113',
      object: '#9d4113',
      array: '#ad2b45',
      null: '#695d72',
      undefined: '#695d72',
      minKey: '#695d72',
      maxKey: '#695d72',
      symbol: '#a3298b',
      code: '#106677',
      dbRef: '#ad302b',
      interval: '#106677', // PostgreSQL's interval, beside the temporal ones
      other: '#a3298b' // the other PostgreSQL types
    },

    sections: {
      resultViewer: {
        headerBackground: '#f2ecf6',
        headerBorder: '#dacbe4',
        headerText: '#231929',
        rowHoverBackground: '#eee6f3',
        rowAlternateBackground: '#f6f1fa',
        editingOverlayBackground: '#f2ecf6',
        editingInputBackground: '#ffffff',
        editingInputBorder: '#dacbe4',
        editingInputFocus: '#682a72',
        cellPadding: '#f9f5fb',
        tableHeaderBackground: '#f2ecf6',
        tableHeaderBorder: '#dacbe4',
        paginationBackground: '#f2ecf6',
        paginationBorder: '#dacbe4',
        emptyStateBackground: '#f6f1fa',
        emptyStateIcon: '#c3afd0',
        loadingBackground: '#f9f5fb',
        jsonKeyColor: '#9529a5',
        jsonStringColor: '#1a684b',
        jsonNumberColor: '#2e57b8',
        jsonBooleanColor: '#914824',
        jsonNullColor: '#695d72',
        treeExpanderColor: '#877891',
        treeExpanderHover: '#682a72'
      },
      indexes: {
        uniqueBadgeBackground: '#d7f4e6',
        uniqueBadgeText: '#196b45',
        sparseBadgeBackground: '#fbeed0',
        sparseBadgeText: '#765b1c',
        backgroundBadgeBackground: '#d1ddfa',
        backgroundBadgeText: '#284fa9',
        partialBadgeBackground: '#d6f0f5',
        partialBadgeText: '#1b6574',
        sizeBadgeBackground: '#e9dfef',
        sizeBadgeText: '#55475e'
      }
    }
  },
  fonts: SHARED_FONTS,
  monaco: {
    source: 'custom',
    custom: {
      base: 'vs',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '695D72', fontStyle: 'italic' },
        { token: 'keyword', foreground: '682A72' },
        { token: 'string', foreground: '1A684B' },
        { token: 'number', foreground: '2E57B8' },
        { token: 'regexp', foreground: '914824' },
        { token: 'type', foreground: '216385' },
        { token: 'class', foreground: '7039CE' },
        { token: 'function', foreground: '5847C5' },
        { token: 'variable', foreground: '231929' },
        { token: 'constant', foreground: '914824' },
        { token: 'operator', foreground: '55475E' },
        { token: 'string.key.json', foreground: '9529A5' },
        { token: 'string.value.json', foreground: '1A684B' },
        { token: 'number.json', foreground: '2E57B8' },
        { token: 'keyword.json', foreground: '914824' }
      ],
      colors: {
        'editor.background': '#f9f5fb',
        'editor.foreground': '#231929',
        'editor.selectionBackground': '#e2d1f0',
        'editorCursor.foreground': '#682a72',
        'editorLineNumber.foreground': '#aa9eb3',
        'editorLineNumber.activeForeground': '#877891',
        'editor.selectionHighlightBackground': '#e2d1f080',
        'editorBracketMatch.background': '#682a7210',
        'editorBracketMatch.border': '#682a7230',
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': '#dacbe480',
        'scrollbarSlider.hoverBackground': '#c3afd080',
        'scrollbarSlider.activeBackground': '#877891',
        'editorOverviewRuler.border': '#00000000',
        'editorOverviewRuler.errorForeground': '#00000000',
        'editorOverviewRuler.warningForeground': '#00000000',
        'editorOverviewRuler.infoForeground': '#00000000',
        'editorOverviewRuler.bracketMatchForeground': '#00000000'
      },
      font: MONACO_FONT
    }
  }
};

const INK_THEME: ThemeConfig = {
  id: 'ink',
  name: 'Ink',
  isBuiltIn: true,
  version: 2,
  palette: {
    brand: '#ffffff',
    brandAlt: '#b0b0b0',
    background: '#000000',
    foreground: '#ffffff',
    error: '#ff4040',
    warning: '#ffcc00',
    success: '#40ff40',
    info: '#ffffff'
  },
  colors: {
    // Core — pure black and white
    primary: '#ffffff',
    secondary: '#b0b0b0',
    accent: '#b0b0b0',
    background: '#000000',
    foreground: '#ffffff',

    // Surfaces — near-black steps
    backgroundSecondary: '#0a0a0a',
    backgroundTertiary: '#151515',
    foregroundSecondary: '#b0b0b0',
    foregroundTertiary: '#808080',

    // Borders — high visibility
    border: '#505050',
    borderHover: '#808080',
    borderFocus: '#ffffff',

    // Semantics — vivid against black for maximum readability
    error: '#ff4040',
    warning: '#ffcc00',
    success: '#40ff40',
    info: '#ffffff',

    // Interaction
    action: '#ffffff',
    actionText: '#000000',
    selection: '#404040',
    hover: '#181818',
    active: '#080808',
    disabled: '#505050',

    // Chart series — pure grayscale ramp
    chartColors: [
      '#ffffff',
      '#c4c4c4',
      '#898989',
      '#e2e2e2',
      '#a7a7a7',
      '#6c6c6c',
      '#d3d3d3',
      '#989898',
      '#b5b5b5',
      '#7a7a7a',
      '#f0f0f0',
      '#5d5d5d'
    ],

    // MongoDB types — all same brightness, no color coding
    mongoTypes: {
      string: '#c0c0c0',
      number: '#c0c0c0',
      boolean: '#c0c0c0',
      objectId: '#c0c0c0',
      date: '#c0c0c0',
      long: '#c0c0c0',
      int32: '#c0c0c0',
      double: '#c0c0c0',
      decimal128: '#c0c0c0',
      binary: '#c0c0c0',
      timestamp: '#c0c0c0',
      uuid: '#c0c0c0',
      regexp: '#c0c0c0',
      object: '#c0c0c0',
      array: '#c0c0c0',
      null: '#818181',
      undefined: '#818181',
      minKey: '#818181',
      maxKey: '#818181',
      symbol: '#c0c0c0',
      code: '#c0c0c0',
      dbRef: '#c0c0c0',
      interval: '#c0c0c0', // PostgreSQL's interval, beside the temporal ones
      other: '#c0c0c0' // the other PostgreSQL types
    },

    // Section overrides
    sections: {
      resultViewer: {
        headerBackground: '#0a0a0a',
        headerBorder: '#505050',
        headerText: '#ffffff',
        rowHoverBackground: '#181818',
        rowAlternateBackground: '#060606',
        editingOverlayBackground: '#0a0a0a',
        editingInputBackground: '#151515',
        editingInputBorder: '#505050',
        editingInputFocus: '#ffffff',
        cellPadding: '#000000',
        tableHeaderBackground: '#0a0a0a',
        tableHeaderBorder: '#505050',
        paginationBackground: '#0a0a0a',
        paginationBorder: '#505050',
        emptyStateBackground: '#060606',
        emptyStateIcon: '#505050',
        loadingBackground: '#000000',
        jsonKeyColor: '#ffffff',
        jsonStringColor: '#b0b0b0',
        jsonNumberColor: '#d0d0d0',
        jsonBooleanColor: '#b0b0b0',
        jsonNullColor: '#787878',
        treeExpanderColor: '#808080',
        treeExpanderHover: '#ffffff'
      },
      indexes: {
        uniqueBadgeBackground: '#151515',
        uniqueBadgeText: '#d0d0d0',
        sparseBadgeBackground: '#151515',
        sparseBadgeText: '#b0b0b0',
        backgroundBadgeBackground: '#151515',
        backgroundBadgeText: '#b0b0b0',
        partialBadgeBackground: '#151515',
        partialBadgeText: '#b0b0b0',
        sizeBadgeBackground: '#151515',
        sizeBadgeText: '#808080'
      }
    }
  },
  fonts: SHARED_FONTS,
  monaco: {
    source: 'custom',
    custom: {
      base: 'hc-black',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '757575', fontStyle: 'italic' },
        { token: 'keyword', foreground: 'FFFFFF', fontStyle: 'bold' },
        { token: 'string', foreground: 'B0B0B0' },
        { token: 'number', foreground: 'D0D0D0' },
        { token: 'regexp', foreground: 'A0A0A0' },
        { token: 'type', foreground: 'E0E0E0' },
        { token: 'class', foreground: 'E0E0E0' },
        { token: 'function', foreground: 'E0E0E0' },
        { token: 'variable', foreground: 'FFFFFF' },
        { token: 'constant', foreground: 'D0D0D0' },
        { token: 'operator', foreground: 'FFFFFF' },
        { token: 'string.key.json', foreground: 'FFFFFF' },
        { token: 'string.value.json', foreground: 'B0B0B0' },
        { token: 'number.json', foreground: 'D0D0D0' },
        { token: 'keyword.json', foreground: 'D0D0D0' }
      ],
      colors: {
        'editor.background': '#000000',
        'editor.foreground': '#FFFFFF',
        'editor.selectionBackground': '#404040',
        'editorCursor.foreground': '#FFFFFF',
        'editorLineNumber.foreground': '#606060',
        'editorLineNumber.activeForeground': '#b0b0b0',
        'editor.selectionHighlightBackground': '#303030',
        'editorBracketMatch.background': '#ffffff15',
        'editorBracketMatch.border': '#ffffff40',
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': '#50505080',
        'scrollbarSlider.hoverBackground': '#80808080',
        'scrollbarSlider.activeBackground': '#b0b0b0',
        'editorOverviewRuler.border': '#00000000',
        'editorOverviewRuler.errorForeground': '#00000000',
        'editorOverviewRuler.warningForeground': '#00000000',
        'editorOverviewRuler.infoForeground': '#00000000',
        'editorOverviewRuler.bracketMatchForeground': '#00000000'
      },
      font: MONACO_FONT
    }
  }
};

// Paper: high-contrast monochrome light.

const PAPER_THEME: ThemeConfig = {
  id: 'paper',
  name: 'Paper',
  isBuiltIn: true,
  version: 2,
  palette: {
    brand: '#000000',
    brandAlt: '#404040',
    background: '#ffffff',
    foreground: '#000000',
    error: '#cc0000',
    warning: '#806000',
    success: '#006600',
    info: '#000000'
  },
  colors: {
    // Core — pure white and black
    primary: '#000000',
    secondary: '#404040',
    accent: '#404040',
    background: '#ffffff',
    foreground: '#000000',

    // Surfaces
    backgroundSecondary: '#f5f5f5',
    backgroundTertiary: '#eaeaea',
    foregroundSecondary: '#505050',
    foregroundTertiary: '#696969',

    // Borders — high visibility
    border: '#b0b0b0',
    borderHover: '#707070',
    borderFocus: '#000000',

    // Semantics — deep tones for maximum contrast against white
    error: '#cc0000',
    warning: '#806000',
    success: '#006600',
    info: '#000000',

    // Interaction
    action: '#000000',
    actionText: '#ffffff',
    selection: '#d0d0d0',
    hover: '#f0f0f0',
    active: '#e0e0e0',
    disabled: '#b0b0b0',

    // Chart series — pure grayscale ramp
    chartColors: [
      '#000000',
      '#343434',
      '#676767',
      '#1a1a1a',
      '#4d4d4d',
      '#818181',
      '#272727',
      '#5a5a5a',
      '#414141',
      '#747474',
      '#0d0d0d',
      '#8e8e8e'
    ],

    // MongoDB types — all same, no color coding
    mongoTypes: {
      string: '#404040',
      number: '#404040',
      boolean: '#404040',
      objectId: '#404040',
      date: '#404040',
      long: '#404040',
      int32: '#404040',
      double: '#404040',
      decimal128: '#404040',
      binary: '#404040',
      timestamp: '#404040',
      uuid: '#404040',
      regexp: '#404040',
      object: '#404040',
      array: '#404040',
      null: '#6c6c6c',
      undefined: '#6c6c6c',
      minKey: '#6c6c6c',
      maxKey: '#6c6c6c',
      symbol: '#404040',
      code: '#404040',
      dbRef: '#404040',
      interval: '#404040', // PostgreSQL's interval, beside the temporal ones
      other: '#404040' // the other PostgreSQL types
    },

    // Section overrides
    sections: {
      resultViewer: {
        headerBackground: '#f5f5f5',
        headerBorder: '#b0b0b0',
        headerText: '#000000',
        rowHoverBackground: '#f0f0f0',
        rowAlternateBackground: '#fafafa',
        editingOverlayBackground: '#f5f5f5',
        editingInputBackground: '#eaeaea',
        editingInputBorder: '#b0b0b0',
        editingInputFocus: '#000000',
        cellPadding: '#ffffff',
        tableHeaderBackground: '#f5f5f5',
        tableHeaderBorder: '#b0b0b0',
        paginationBackground: '#f5f5f5',
        paginationBorder: '#b0b0b0',
        emptyStateBackground: '#fafafa',
        emptyStateIcon: '#b0b0b0',
        loadingBackground: '#ffffff',
        jsonKeyColor: '#000000',
        jsonStringColor: '#505050',
        jsonNumberColor: '#303030',
        jsonBooleanColor: '#505050',
        jsonNullColor: '#727272',
        treeExpanderColor: '#808080',
        treeExpanderHover: '#000000'
      },
      indexes: {
        uniqueBadgeBackground: '#eaeaea',
        uniqueBadgeText: '#303030',
        sparseBadgeBackground: '#eaeaea',
        sparseBadgeText: '#505050',
        backgroundBadgeBackground: '#eaeaea',
        backgroundBadgeText: '#505050',
        partialBadgeBackground: '#eaeaea',
        partialBadgeText: '#505050',
        sizeBadgeBackground: '#eaeaea',
        sizeBadgeText: '#808080'
      }
    }
  },
  fonts: SHARED_FONTS,
  monaco: {
    source: 'custom',
    custom: {
      base: 'vs',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '767676', fontStyle: 'italic' },
        { token: 'keyword', foreground: '000000', fontStyle: 'bold' },
        { token: 'string', foreground: '505050' },
        { token: 'number', foreground: '303030' },
        { token: 'regexp', foreground: '606060' },
        { token: 'type', foreground: '202020' },
        { token: 'class', foreground: '202020' },
        { token: 'function', foreground: '202020' },
        { token: 'variable', foreground: '000000' },
        { token: 'constant', foreground: '303030' },
        { token: 'operator', foreground: '000000' },
        { token: 'string.key.json', foreground: '000000' },
        { token: 'string.value.json', foreground: '505050' },
        { token: 'number.json', foreground: '303030' },
        { token: 'keyword.json', foreground: '303030' }
      ],
      colors: {
        'editor.background': '#ffffff',
        'editor.foreground': '#000000',
        'editor.selectionBackground': '#d0d0d0',
        'editorCursor.foreground': '#000000',
        'editorLineNumber.foreground': '#a0a0a0',
        'editorLineNumber.activeForeground': '#505050',
        'editor.selectionHighlightBackground': '#e0e0e0',
        'editorBracketMatch.background': '#00000010',
        'editorBracketMatch.border': '#00000030',
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': '#b0b0b060',
        'scrollbarSlider.hoverBackground': '#80808080',
        'scrollbarSlider.activeBackground': '#505050',
        'editorOverviewRuler.border': '#00000000',
        'editorOverviewRuler.errorForeground': '#00000000',
        'editorOverviewRuler.warningForeground': '#00000000',
        'editorOverviewRuler.infoForeground': '#00000000',
        'editorOverviewRuler.bracketMatchForeground': '#00000000'
      },
      font: MONACO_FONT
    }
  }
};

const BUILT_IN_THEMES: ThemeConfig[] = [
  MONGHOUL_DARK_THEME,
  MONGHOUL_LIGHT_THEME,
  MIDNIGHT_OCEAN_THEME,
  ROSE_PINE_THEME,
  NORD_AURORA_THEME,
  EMBER_GLOW_THEME,
  CATPPUCCIN_MOCHA_THEME,
  SANDSTONE_THEME,
  ARCTIC_LIGHT_THEME,
  PLUM_MIST_THEME,
  INK_THEME,
  PAPER_THEME
];

const THEMES_BY_ID = new Map(BUILT_IN_THEMES.map((t) => [t.id, t]));

export function getDefaultTheme(themeId: string): ThemeConfig {
  return THEMES_BY_ID.get(themeId) || DEFAULT_THEME_VALUES;
}

export function getBuiltInThemes(): ThemeConfig[] {
  return BUILT_IN_THEMES;
}
