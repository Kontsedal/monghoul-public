/** The theme system's public API: import everything theme-related from `@renderer/theme`. */

export { ThemeProvider, useTheme } from './context';

export { getBuiltInThemes, getDefaultTheme } from './defaults';
export type { MonacoFontOverrides } from './monaco';
export {
  applyMonacoFontSettings,
  monacoFontOptions,
  registerMonacoTheme,
  SIZE_DERIVED_LINE_HEIGHT
} from './monaco';
export { getMongoTypeBgCSS, getMongoTypeColorCSS } from './mongoTypes';
export { applyThemeToDocument } from './resolver';
export { MONGO_TYPES } from './types';
