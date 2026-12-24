/**
 * Theme types: palette, then global colours, then section overrides; only palette and core colours
 * are required.
 */

export type ColorValue =
  | string
  | {
      ref: string;
      opacity?: number;
      brightness?: number;
      saturation?: number;
    };

/** A generated theme's register; absent means `balanced`. Parameters live in `theme/styles.ts`. */
export const THEME_STYLES = ['balanced', 'vibrant', 'soft', 'tonal', 'mono'] as const;
export type ThemeStyle = (typeof THEME_STYLES)[number];

/** The New theme form's depth; not stored, since the background hex carries it. */
export type ThemeBase = 'light' | 'dim' | 'dark' | 'black';

/** `accent`'s place on the wheel; `auto` makes it equal `secondary`. */
export const THEME_HARMONIES = ['auto', 'analogous', 'complementary', 'triadic'] as const;
export type ThemeHarmony = (typeof THEME_HARMONIES)[number];

/** `brand` tints surfaces with the brand hue; the others use the background's own. */
export const THEME_TEMPERATURES = ['brand', 'warm', 'cool', 'neutral'] as const;
export type ThemeTemperature = (typeof THEME_TEMPERATURES)[number];

export interface ThemePalette {
  brand: string;
  brandAlt?: string;
  background: string;
  foreground: string;
  neutral?: string;
  error?: string;
  warning?: string;
  success?: string;
  info?: string;
  /** The generation style. Lives on the seed so Regenerate keeps it. */
  style?: ThemeStyle;
  /** Absent means `auto`. */
  harmony?: ThemeHarmony;
  /** A hand-picked `accent`. It beats `harmony`. */
  accent?: string;
  /** Absent means `brand`. */
  temperature?: ThemeTemperature;
  /** Raises every contrast target to AAA. Absent means the standard targets. */
  highContrast?: true;
}

/** Palette entries that are words; the sliders transform the rest as colours. */
export const PALETTE_WORD_KEYS = ['style', 'harmony', 'temperature', 'highContrast'] as const;

interface CoreColors {
  primary: ColorValue;
  secondary: ColorValue;
  /**
   * Brand highlight for badges and chips, apart from `primary` and the status colours. Defaults to
   * `secondary`.
   */
  accent?: ColorValue;
  background: ColorValue;
  foreground: ColorValue;
}

interface SurfaceColors {
  backgroundSecondary?: ColorValue;
  backgroundTertiary?: ColorValue;
  foregroundSecondary?: ColorValue;
  foregroundTertiary?: ColorValue;
}

interface BorderColors {
  border?: ColorValue;
  borderHover?: ColorValue;
  borderFocus?: ColorValue;
}

interface SemanticColors {
  error?: ColorValue;
  warning?: ColorValue;
  success?: ColorValue;
  info?: ColorValue;
}

interface InteractionColors {
  action?: ColorValue;
  actionText?: ColorValue;
  selection?: ColorValue;
  /**
   * Search match colour, apart from `selection` so a match in a selected row shows. Defaults to
   * `warning`.
   */
  highlight?: ColorValue;
  hover?: ColorValue;
  active?: ColorValue;
  disabled?: ColorValue;
}

// The value types of every engine. The stored key is `mongoTypes` so saved and exported themes keep
// their colors. `interval` and `other` are PostgreSQL's.

export type MongoType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'objectId'
  | 'date'
  | 'long'
  | 'int32'
  | 'double'
  | 'decimal128'
  | 'binary'
  | 'timestamp'
  | 'uuid'
  | 'regexp'
  | 'object'
  | 'array'
  | 'null'
  | 'undefined'
  | 'minKey'
  | 'maxKey'
  | 'symbol'
  | 'code'
  | 'dbRef'
  | 'interval'
  | 'other';

type MongoTypeColorMap = Record<MongoType, ColorValue>;

export const MONGO_TYPES: MongoType[] = [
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
];

/** The types each colour paints, MongoDB then PostgreSQL, for the theme editor. */
export const TYPE_COLOR_USES: Record<MongoType, string> = {
  string: 'String · text, varchar, char',
  number: 'Number (JavaScript)',
  boolean: 'Boolean · boolean',
  objectId: 'ObjectId',
  date: 'Date · date, time',
  long: 'Int64 · bigint',
  int32: 'Int32 · integer, smallint',
  double: 'Double · real, double precision',
  decimal128: 'Decimal128 · numeric',
  binary: 'Binary · bytea',
  timestamp: 'Timestamp · timestamp, timestamptz',
  uuid: 'UUID · uuid',
  regexp: 'Regular expression',
  object: 'Object · json, jsonb',
  array: 'Array · arrays',
  null: 'Null · NULL',
  undefined: 'Undefined',
  minKey: 'MinKey',
  maxKey: 'MaxKey',
  symbol: 'Symbol',
  code: 'JavaScript code',
  dbRef: 'DBRef',
  interval: 'PostgreSQL interval',
  other: 'Other PostgreSQL types (enum, inet, ranges...)'
};

/** An older saved theme has no `interval` or `other`: they take its `date` and `symbol`. */
const NEAREST_TYPE: Partial<Record<MongoType, MongoType>> = { interval: 'date', other: 'symbol' };

/** A type's stored colour, or its nearest older type's. */
export function storedTypeColor(colors: ThemeColors, type: MongoType): ColorValue | undefined {
  const near = NEAREST_TYPE[type];
  return colors.mongoTypes?.[type] ?? (near === undefined ? undefined : colors.mongoTypes?.[near]);
}

export interface ResultViewerColors {
  headerBackground: ColorValue;
  headerBorder: ColorValue;
  headerText: ColorValue;
  rowHoverBackground: ColorValue;
  rowAlternateBackground: ColorValue;
  editingOverlayBackground: ColorValue;
  editingInputBackground: ColorValue;
  editingInputBorder: ColorValue;
  editingInputFocus: ColorValue;
  cellPadding: ColorValue;
  tableHeaderBackground: ColorValue;
  tableHeaderBorder: ColorValue;
  paginationBackground: ColorValue;
  paginationBorder: ColorValue;
  emptyStateBackground: ColorValue;
  emptyStateIcon: ColorValue;
  loadingBackground: ColorValue;
  jsonKeyColor: ColorValue;
  jsonStringColor: ColorValue;
  jsonNumberColor: ColorValue;
  jsonBooleanColor: ColorValue;
  jsonNullColor: ColorValue;
  treeExpanderColor: ColorValue;
  treeExpanderHover: ColorValue;
}

interface IndexesColors {
  uniqueBadgeBackground: ColorValue;
  uniqueBadgeText: ColorValue;
  sparseBadgeBackground: ColorValue;
  sparseBadgeText: ColorValue;
  backgroundBadgeBackground: ColorValue;
  backgroundBadgeText: ColorValue;
  partialBadgeBackground: ColorValue;
  partialBadgeText: ColorValue;
  sizeBadgeBackground: ColorValue;
  sizeBadgeText: ColorValue;
}

interface ThemeSections {
  resultViewer?: Partial<ResultViewerColors>;
  indexes?: Partial<IndexesColors>;
}

interface FontSizes {
  xs: string;
  sm: string;
  base: string;
  lg: string;
  xl: string;
  '2xl'?: string;
  '3xl'?: string;
}

interface FontWeights {
  normal?: string | number;
  medium?: string | number;
  semibold?: string | number;
  bold?: string | number;
}

interface FontLineHeights {
  tight?: string;
  normal?: string;
  relaxed?: string;
}

interface SectionFontConfig {
  family?: string;
  size?: string;
  weight?: string | number;
  lineHeight?: string;
}

export interface FontConfig {
  family: string;
  sizes: FontSizes;
  weights?: FontWeights;
  lineHeights?: FontLineHeights;
  sections?: {
    connections?: SectionFontConfig;
    queryEditor?: SectionFontConfig;
    codeEditor?: SectionFontConfig;
    resultViewer?: SectionFontConfig;
  };
}

interface MonacoTokenRule {
  token: string;
  foreground?: string;
  background?: string;
  fontStyle?: string;
}

interface MonacoFontConfig {
  family?: string;
  size?: number;
  lineHeight?: number;
}

interface MonacoCustomConfig {
  base: 'vs' | 'vs-dark' | 'hc-black';
  inherit?: boolean;
  rules?: MonacoTokenRule[];
  colors?: Record<string, string>;
  font?: MonacoFontConfig;
}

interface MonacoConfig {
  source: 'preset' | 'custom';
  presetName?: string;
  custom?: MonacoCustomConfig;
}

export interface ThemeColors
  extends CoreColors,
    SurfaceColors,
    BorderColors,
    SemanticColors,
    InteractionColors {
  mongoTypes?: Partial<MongoTypeColorMap>;
  chartColors?: string[];
  sections?: ThemeSections;
}

/** The top-level theme shape stored in the database. */
export interface ThemeConfig {
  id: string;
  name: string;
  isBuiltIn: boolean;
  version?: number;
  palette?: Partial<ThemePalette>;
  colors: ThemeColors;
  fonts: FontConfig;
  monaco: MonacoConfig;
}

export interface ColorGroupMeta {
  id: string;
  label: string;
  keys: (keyof Omit<ThemeColors, 'mongoTypes' | 'sections'>)[];
}

export const COLOR_GROUPS: ColorGroupMeta[] = [
  {
    id: 'core',
    label: 'Core',
    keys: ['primary', 'secondary', 'accent', 'background', 'foreground']
  },
  {
    id: 'surfaces',
    label: 'Surfaces',
    keys: ['backgroundSecondary', 'backgroundTertiary', 'foregroundSecondary', 'foregroundTertiary']
  },
  {
    id: 'borders',
    label: 'Borders',
    keys: ['border', 'borderHover', 'borderFocus']
  },
  {
    id: 'semantic',
    label: 'Status',
    keys: ['error', 'warning', 'success', 'info']
  },
  {
    id: 'interaction',
    label: 'Interaction',
    keys: ['action', 'actionText', 'selection', 'highlight', 'hover', 'active', 'disabled']
  }
];

export const RESULT_VIEWER_FALLBACKS: Record<
  keyof ResultViewerColors,
  keyof Omit<ThemeColors, 'mongoTypes' | 'sections'>
> = {
  headerBackground: 'backgroundSecondary',
  headerBorder: 'border',
  headerText: 'foreground',
  rowHoverBackground: 'backgroundTertiary',
  rowAlternateBackground: 'backgroundSecondary',
  editingOverlayBackground: 'backgroundSecondary',
  editingInputBackground: 'backgroundTertiary',
  editingInputBorder: 'border',
  editingInputFocus: 'primary',
  cellPadding: 'background',
  tableHeaderBackground: 'backgroundSecondary',
  tableHeaderBorder: 'border',
  paginationBackground: 'backgroundSecondary',
  paginationBorder: 'border',
  emptyStateBackground: 'backgroundSecondary',
  emptyStateIcon: 'borderHover',
  loadingBackground: 'background',
  jsonKeyColor: 'foreground',
  jsonStringColor: 'foreground',
  jsonNumberColor: 'foreground',
  jsonBooleanColor: 'foreground',
  jsonNullColor: 'foregroundSecondary',
  treeExpanderColor: 'foregroundSecondary',
  treeExpanderHover: 'primary'
};
