import {
  GENERATE_FORM_DEFAULTS,
  type GenerateFormState,
  type ThemeEditorPanelController
} from '@renderer/features/themeEditor/themeEditorPanel.types';
import { ZERO_ADJUSTMENTS } from '@renderer/theme/adjustments';
import type { ThemeSeed } from '@renderer/theme/generate';
import type { ThemeConfig } from '@renderer/theme/types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface ChooseBaseProbeProps {
  currentThemeId: string;
  generateForm: GenerateFormState;
  onGenerateFormChange: (state: GenerateFormState) => void;
  onApplyTheme: (theme: ThemeConfig) => void;
  onCustomizeTheme: (theme: ThemeConfig) => void;
  onDuplicateTheme: (theme: ThemeConfig) => Promise<void>;
  onExportTheme: (theme: ThemeConfig) => Promise<void>;
  onDeleteTheme: (theme: ThemeConfig) => Promise<void>;
  onGenerateTheme: (seed: ThemeSeed) => void;
  onPreviewGenerated: (seed: ThemeSeed | null) => void;
  onImportTheme: () => void;
}

interface RefineThemeProbeProps {
  theme: ThemeConfig;
  onChange: (theme: ThemeConfig) => void;
  adjustments: typeof ZERO_ADJUSTMENTS;
  contrastWarning: unknown;
  onAdjustChange: (adj: typeof ZERO_ADJUSTMENTS) => void;
  onAdjustCommit: () => void;
  onResetAdjustments: () => void;
}

const mocks = vi.hoisted(() => ({
  chooseProps: null as ChooseBaseProbeProps | null,
  refineProps: null as RefineThemeProbeProps | null
}));

vi.mock('@renderer/features/themeEditor/components/chooseBase', () => ({
  ChooseBase: (props: ChooseBaseProbeProps) => {
    mocks.chooseProps = props;
    return React.createElement('div', { 'data-testid': 'choose-base' });
  }
}));

vi.mock('@renderer/features/themeEditor/components/refineTheme', () => ({
  RefineTheme: (props: RefineThemeProbeProps) => {
    mocks.refineProps = props;
    return React.createElement('div', { 'data-testid': 'refine-theme' });
  }
}));

import { NO_MODIFIED_COLORS } from '@renderer/features/themeEditor/themeEditorPanel.colorFilter';
import { ThemeEditorPanelView } from '@renderer/features/themeEditor/themeEditorPanel.view';

const builtInTheme = {
  id: 'builtin-dark',
  name: 'Dark',
  isBuiltIn: true
} as ThemeConfig;

const customTheme = {
  id: 'custom-blue',
  name: 'Blue',
  isBuiltIn: false
} as ThemeConfig;

/** What the New theme form hands up: a seed, which the controller builds the theme from. */
const SEED: ThemeSeed = {
  brand: '#2cba7a',
  base: 'dark',
  style: 'balanced',
  harmony: 'auto',
  temperature: 'brand',
  highContrast: false,
  background: '',
  foreground: '',
  accent: ''
};

function makeController(
  overrides: Partial<ThemeEditorPanelController> = {}
): ThemeEditorPanelController {
  return {
    isOpen: true,
    step: 'choose',
    editingTheme: null,
    themeName: '',
    setThemeName: vi.fn(),
    isDirty: false,
    setIsDirty: vi.fn(),
    saveStatus: 'idle',
    isNewTheme: false,
    forkedFromName: null,
    generateForm: GENERATE_FORM_DEFAULTS,
    handleGenerateFormChange: vi.fn(),
    adjustments: ZERO_ADJUSTMENTS,
    contrastWarning: null,
    modifiedColorFields: NO_MODIFIED_COLORS,
    recentColors: [],
    handleColorUsed: vi.fn(),
    canUndo: false,
    canRedo: false,
    currentThemeId: 'builtin-dark',
    handleClose: vi.fn(),
    handleApplyTheme: vi.fn(async () => {}),
    handleCustomizeTheme: vi.fn(),
    handleGenerateTheme: vi.fn(),
    handlePreviewGenerated: vi.fn(),
    handleThemeChange: vi.fn(),
    handleAdjustChange: vi.fn(),
    handleAdjustCommit: vi.fn(),
    handleResetAdjustments: vi.fn(),
    handleUndo: vi.fn(),
    handleRedo: vi.fn(),
    handleCompareStart: vi.fn(),
    handleCompareEnd: vi.fn(),
    handleBack: vi.fn(),
    handleSave: vi.fn(async () => {}),
    handleDelete: vi.fn(async () => {}),
    handleDeleteTheme: vi.fn(async () => {}),
    handleDuplicateTheme: vi.fn(async () => {}),
    handleRevert: vi.fn(),
    handleExportTheme: vi.fn(async () => {}),
    handleImport: vi.fn(async () => {}),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.chooseProps = null;
  mocks.refineProps = null;
});

describe('ThemeEditorPanelView', () => {
  it('renders nothing while closed', () => {
    const { container } = render(
      <ThemeEditorPanelView controller={makeController({ isOpen: false })} />
    );

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('region', { name: 'Theme editor' })).not.toBeInTheDocument();
  });

  /*
   * The keybinding dispatcher reads these two attributes. Without them the global `editor.format`
   * takes Cmd+S, and the query tab behind the panel is formatted instead of the theme being saved
   * (`keybindingProvider.client.test.tsx` covers the dispatcher half).
   */
  it('marks the panel as the themeEditor keyboard context, also for keys pressed with no focus', () => {
    render(<ThemeEditorPanelView controller={makeController()} />);

    const panel = screen.getByRole('region', { name: 'Theme editor' });
    expect(panel).toHaveAttribute('data-kb-context', 'themeEditor');
    expect(panel).toHaveAttribute('data-kb-idle');
  });

  it('wires the library step and its child callbacks', () => {
    const controller = makeController();
    render(<ThemeEditorPanelView controller={controller} />);

    expect(screen.getByRole('region', { name: 'Theme editor' })).toBeInTheDocument();
    expect(screen.getByText('Themes')).toBeInTheDocument();
    expect(screen.getByTestId('choose-base')).toBeInTheDocument();
    expect(screen.queryByLabelText('Back to theme library')).not.toBeInTheDocument();
    // Import moved into the library; export exists only over a live draft.
    expect(screen.queryByLabelText('Import theme from JSON')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Export this draft as JSON')).not.toBeInTheDocument();

    const closeButton = screen.getByLabelText('Close theme editor');
    fireEvent.click(closeButton);
    expect(controller.handleClose).toHaveBeenCalledOnce();

    expect(mocks.chooseProps?.currentThemeId).toBe('builtin-dark');
    // The form's seed and its writer are threaded whole — the step round-trip depends on it.
    expect(mocks.chooseProps?.generateForm).toBe(GENERATE_FORM_DEFAULTS);
    mocks.chooseProps!.onGenerateFormChange({ ...GENERATE_FORM_DEFAULTS, open: true });
    expect(controller.handleGenerateFormChange).toHaveBeenCalledWith({
      ...GENERATE_FORM_DEFAULTS,
      open: true
    });
    mocks.chooseProps!.onApplyTheme(customTheme);
    mocks.chooseProps!.onCustomizeTheme(customTheme);
    void mocks.chooseProps!.onDuplicateTheme(builtInTheme);
    void mocks.chooseProps!.onExportTheme(builtInTheme);
    void mocks.chooseProps!.onDeleteTheme(customTheme);
    mocks.chooseProps!.onGenerateTheme(SEED);
    mocks.chooseProps!.onImportTheme();
    expect(controller.handleApplyTheme).toHaveBeenCalledWith(customTheme);
    expect(controller.handleCustomizeTheme).toHaveBeenCalledWith(customTheme);
    expect(controller.handleDuplicateTheme).toHaveBeenCalledWith(builtInTheme);
    expect(controller.handleExportTheme).toHaveBeenCalledWith(builtInTheme);
    expect(controller.handleDeleteTheme).toHaveBeenCalledWith(customTheme);
    expect(controller.handleGenerateTheme).toHaveBeenCalledWith(SEED);
    // The preview handler is threaded UNWRAPPED: `ChooseBase` calls it from an effect, so an
    // inline arrow here would re-fire that effect on every render of the panel.
    expect(mocks.chooseProps?.onPreviewGenerated).toBe(controller.handlePreviewGenerated);
    expect(controller.handleImport).toHaveBeenCalledOnce();
  });

  it('wires the refine step: naming, changes, adjust, undo, revert, export and save', () => {
    const controller = makeController({
      step: 'refine',
      editingTheme: customTheme,
      themeName: 'Blue',
      isDirty: true,
      canUndo: true,
      canRedo: true,
      isNewTheme: false
    });
    render(<ThemeEditorPanelView controller={controller} />);

    expect(screen.getByText('Customize')).toBeInTheDocument();
    const back = screen.getByLabelText('Back to theme library');
    const exportButton = screen.getByLabelText('Export this draft as JSON');
    fireEvent.click(back);
    fireEvent.click(exportButton);
    expect(controller.handleBack).toHaveBeenCalledOnce();
    expect(controller.handleExportTheme).toHaveBeenCalledWith(customTheme);

    fireEvent.change(screen.getByRole('textbox', { name: 'Theme name' }), {
      target: { value: 'Midnight' }
    });
    expect(controller.setThemeName).toHaveBeenCalledWith('Midnight');
    expect(controller.setIsDirty).toHaveBeenCalledWith(true);

    expect(mocks.refineProps?.theme).toBe(customTheme);
    mocks.refineProps!.onChange(builtInTheme);
    expect(controller.handleThemeChange).toHaveBeenCalledWith(builtInTheme);
    mocks.refineProps!.onAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 30 });
    mocks.refineProps!.onAdjustCommit();
    mocks.refineProps!.onResetAdjustments();
    expect(controller.handleAdjustChange).toHaveBeenCalledWith({ ...ZERO_ADJUSTMENTS, hue: 30 });
    expect(controller.handleAdjustCommit).toHaveBeenCalledOnce();
    expect(controller.handleResetAdjustments).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByTestId('theme-editor-undo'));
    fireEvent.click(screen.getByTestId('theme-editor-redo'));
    expect(controller.handleUndo).toHaveBeenCalledOnce();
    expect(controller.handleRedo).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByLabelText('Revert all changes'));
    expect(controller.handleRevert).toHaveBeenCalledOnce();

    const save = screen.getByRole('button', { name: 'Save & apply' });
    fireEvent.click(save);
    expect(controller.handleSave).toHaveBeenCalledOnce();
  });

  it('draws every control of the refine step as the shared Button', () => {
    // These controls use the shared Button, whose recipe carries the focus ring: Undo, Redo,
    // Compare, Back, Export, Delete, Revert and Save.
    render(
      <ThemeEditorPanelView
        controller={makeController({
          step: 'refine',
          editingTheme: customTheme,
          isDirty: true,
          canUndo: true,
          isNewTheme: false
        })}
      />
    );
    const ghosts = [
      screen.getByLabelText('Back to theme library'),
      screen.getByLabelText('Export this draft as JSON'),
      screen.getByTestId('theme-editor-undo'),
      screen.getByTestId('theme-editor-redo'),
      screen.getByTestId('theme-editor-compare'),
      screen.getByLabelText('Revert all changes')
    ];
    for (const ghost of ghosts) {
      expect(ghost).toHaveClass(
        'focus:ring-1',
        'text-foreground-tertiary',
        'enabled:hover:bg-hover'
      );
    }
    // Quiet at rest and red under the pointer, as a row's remove control is.
    const remove = screen.getByLabelText('Delete theme');
    expect(remove).toHaveClass('focus:ring-1', 'enabled:hover:text-error');
    expect(remove).not.toHaveClass('text-error');
    // The band's own close button is 24px with a 4px corner, and Back and Export sit beside it.
    expect(screen.getByLabelText('Back to theme library')).toHaveClass('h-6', 'w-6', 'rounded');
    const save = screen.getByTestId('theme-editor-save');
    expect(save).toHaveClass('bg-action', 'text-action-text', 'focus:ring-1');
    expect(save).not.toHaveAttribute('style');
  });

  it('holds to compare: pressed paints the original, released paints the draft', () => {
    const controller = makeController({
      step: 'refine',
      editingTheme: customTheme,
      isDirty: true
    });
    render(<ThemeEditorPanelView controller={controller} />);

    const compare = screen.getByTestId('theme-editor-compare');
    fireEvent.pointerDown(compare);
    expect(controller.handleCompareStart).toHaveBeenCalledOnce();
    fireEvent.pointerUp(compare);
    expect(controller.handleCompareEnd).toHaveBeenCalledOnce();

    // The keyboard path holds it too, and blur always releases.
    fireEvent.keyDown(compare, { key: ' ' });
    expect(controller.handleCompareStart).toHaveBeenCalledTimes(2);
    fireEvent.blur(compare);
    expect(controller.handleCompareEnd).toHaveBeenCalledTimes(2);
  });

  it('announces a fork and labels its save Create & apply', () => {
    const controller = makeController({
      step: 'refine',
      editingTheme: { ...customTheme, name: 'Dark (Custom)' },
      themeName: 'Dark (Custom)',
      isNewTheme: true,
      forkedFromName: 'Dark',
      isDirty: true
    });
    render(<ThemeEditorPanelView controller={controller} />);

    expect(screen.getByTestId('theme-fork-notice')).toHaveTextContent(
      'Based on Dark. Saving creates a new custom theme.'
    );
    expect(screen.getByRole('button', { name: 'Create & apply' })).toBeEnabled();
  });

  it('handles disabled, saved, and saving action states', () => {
    const customController = makeController({
      step: 'refine',
      editingTheme: customTheme,
      themeName: 'Blue'
    });
    const { rerender } = render(<ThemeEditorPanelView controller={customController} />);

    const deleteButton = screen.getByLabelText('Delete theme');
    fireEvent.click(deleteButton);
    expect(customController.handleDelete).toHaveBeenCalledOnce();
    // Clean session: nothing to revert, compare, or save.
    expect(screen.queryByLabelText('Revert all changes')).not.toBeInTheDocument();
    expect(screen.queryByTestId('theme-editor-compare')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save & apply' })).toBeDisabled();
    // Empty history: both steppers held disabled.
    expect(screen.getByTestId('theme-editor-undo')).toBeDisabled();
    expect(screen.getByTestId('theme-editor-redo')).toBeDisabled();

    rerender(
      <ThemeEditorPanelView
        controller={makeController({
          step: 'refine',
          editingTheme: customTheme,
          isNewTheme: true,
          isDirty: true,
          saveStatus: 'saved'
        })}
      />
    );
    expect(screen.queryByLabelText('Delete theme')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Saved' })).toBeEnabled();

    rerender(
      <ThemeEditorPanelView
        controller={makeController({
          step: 'refine',
          editingTheme: customTheme,
          isDirty: true,
          saveStatus: 'saving'
        })}
      />
    );
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();
  });

  it('tolerates a missing refine theme', () => {
    render(
      <ThemeEditorPanelView controller={makeController({ step: 'refine', editingTheme: null })} />
    );
    expect(screen.getByText('Customize')).toBeInTheDocument();
    expect(screen.queryByTestId('refine-theme')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Theme name' })).not.toBeInTheDocument();
  });
});
