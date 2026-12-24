/**
 * The view's contract, written out rather than inferred: an inferred controller type cannot
 * survive an api that holds signals.
 */

import type { ContrastWarning, ThemeAdjustments } from '@renderer/theme/adjustments';
import type { ThemeSeed } from '@renderer/theme/generate';
import type {
  ThemeBase,
  ThemeConfig,
  ThemeHarmony,
  ThemeStyle,
  ThemeTemperature
} from '@renderer/theme/types';
import type { ModifiedColors } from './themeEditorPanel.colorFilter';

export type Step = 'choose' | 'refine';

export type SaveStatus = 'idle' | 'saving' | 'saved';

/**
 * The New theme form's seed, owned by the controller rather than by `ChooseBase`'s own state:
 * entering the refine step unmounts the gallery, and a form that forgot its colours, its mode
 * and its style on every Back read as losing the user's work. It survives the step round-trip
 * and resets with the rest of the session when the drawer opens.
 */
export interface GenerateFormState {
  /** Whether the form is expanded behind the New theme button. */
  open: boolean;
  /** Whether the form's More options section is expanded. */
  moreOpen: boolean;
  brand: string;
  /**
   * How deep the background goes. null until the view seeds it from the OS preference — the
   * controller has no matchMedia. A hand-picked background moves it to the base it belongs to.
   */
  base: ThemeBase | null;
  style: ThemeStyle;
  harmony: ThemeHarmony;
  temperature: ThemeTemperature;
  highContrast: boolean;
  /** '' while derived from the base, the style and the temperature; a hex once set by hand. */
  background: string;
  /** '' while solved against the background; a hex once set by hand. */
  foreground: string;
  /** '' while the harmony decides it; a hex once set by hand. */
  accent: string;
  /**
   * Whether the seed paints the whole app while the form is open.
   *
   * ON by default: the form's job is to answer "what does this seed look like", and the app
   * behind the drawer is the only honest answer. Nothing is written and no draft exists while
   * it paints — unchecking it, collapsing the form or closing the drawer puts the active theme
   * straight back.
   */
  livePreview: boolean;
}

export const GENERATE_FORM_DEFAULTS: GenerateFormState = {
  open: false,
  moreOpen: false,
  brand: '#2cba7a',
  base: null,
  style: 'balanced',
  harmony: 'auto',
  temperature: 'brand',
  highContrast: false,
  background: '',
  foreground: '',
  accent: '',
  livePreview: true
};

export interface ThemeEditorPanelController {
  /* Panel visibility */
  isOpen: boolean;

  /* Step */
  step: Step;

  /* Editing state */
  editingTheme: ThemeConfig | null;
  themeName: string;
  setThemeName: (name: string) => void;
  isDirty: boolean;
  setIsDirty: (dirty: boolean) => void;
  saveStatus: SaveStatus;
  isNewTheme: boolean;
  /** The built-in a draft was forked from — non-null only for an unsaved fork. */
  forkedFromName: string | null;

  /* The New theme form's seed */
  generateForm: GenerateFormState;
  handleGenerateFormChange: (state: GenerateFormState) => void;

  /* The Adjust sliders */
  adjustments: ThemeAdjustments;
  contrastWarning: ContrastWarning | null;

  /* The colour fields: what the session changed, and the picker's recently used row */
  modifiedColorFields: ModifiedColors;
  recentColors: string[];
  handleColorUsed: (color: string) => void;

  /* Undo / redo */
  canUndo: boolean;
  canRedo: boolean;

  /* Current theme id (for ChooseBase) */
  currentThemeId: string;

  /* Handlers */
  /** Async: the unsaved-changes prompt is `deps.confirm`, not `window.confirm`. */
  handleClose: () => void | Promise<void>;
  /** The gallery click: apply and stay. */
  handleApplyTheme: (theme: ThemeConfig) => Promise<void>;
  /** The card menu's Customize. Forks a built-in eagerly. */
  handleCustomizeTheme: (theme: ThemeConfig) => void;
  /** Builds the theme from the form's seed, mints its id, and opens the refine step. */
  handleGenerateTheme: (seed: ThemeSeed) => void;
  /** The form's live preview. A seed paints it on the app; `null` puts the active theme back. */
  handlePreviewGenerated: (seed: ThemeSeed | null) => void;
  /** A refine edit. `live` is a colour-picker drag, one undo step for the whole drag. */
  handleThemeChange: (theme: ThemeConfig, live?: boolean) => void;
  handleAdjustChange: (adjustments: ThemeAdjustments) => void;
  handleAdjustCommit: () => void;
  handleResetAdjustments: () => void;
  handleUndo: () => void;
  handleRedo: () => void;
  handleCompareStart: () => void;
  handleCompareEnd: () => void;
  /** Async: it asks for the same discard confirm Close does. */
  handleBack: () => void | Promise<void>;
  handleSave: () => Promise<void>;
  handleDelete: () => Promise<void>;
  handleDeleteTheme: (theme: ThemeConfig) => Promise<void>;
  handleDuplicateTheme: (theme: ThemeConfig) => Promise<void>;
  handleRevert: () => void;
  handleExportTheme: (theme: ThemeConfig) => Promise<void>;
  handleImport: () => Promise<void>;
}
