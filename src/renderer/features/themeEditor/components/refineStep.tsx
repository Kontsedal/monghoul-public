/** The Customize step: the draft's name, the fork notice, the settings and the action bar. */
import type { ThemeEditorPanelController } from '@renderer/features/themeEditor/themeEditorPanel.types';
import { Button } from '@renderer/primitives/form/button';
import type { ThemeConfig } from '@renderer/theme/types';
import {
  MdCheck,
  MdDelete,
  MdRedo,
  MdSettingsBackupRestore,
  MdUndo,
  MdVisibility
} from 'react-icons/md';
import { RefineTheme } from './refineTheme';

interface RefineStepProps {
  controller: ThemeEditorPanelController;
  /** The draft: the controller's `editingTheme`, which this step cannot show without. */
  theme: ThemeConfig;
}

export function RefineStep({ controller, theme }: RefineStepProps): React.JSX.Element {
  const { themeName, setThemeName, setIsDirty, forkedFromName, handleAdjustCommit } = controller;
  return (
    <>
      {/* Theme name input */}
      <div
        className="px-3 py-2 border-b flex-shrink-0"
        style={{ borderColor: 'var(--color-border)' }}
      >
        <input
          autoComplete="off"
          type="text"
          value={themeName}
          onChange={(e) => {
            setThemeName(e.target.value);
            setIsDirty(true);
          }}
          className="w-full text-sm font-medium bg-transparent outline-none rounded-sm focus-visible:ring-1 focus-visible:ring-[var(--color-border-focus)]"
          style={{ color: 'var(--color-foreground)' }}
          placeholder="Theme name"
          aria-label="Theme name"
          data-testid="theme-editor-name"
        />
      </div>

      {/* The fork, announced at entry rather than discovered after Save. */}
      {forkedFromName && (
        <div
          data-testid="theme-fork-notice"
          className="mx-3 mt-2 px-2.5 py-1.5 rounded-md border text-11 leading-snug flex-shrink-0"
          style={{
            borderColor: 'color-mix(in srgb, var(--color-primary) 35%, var(--color-border))',
            backgroundColor: 'color-mix(in srgb, var(--color-primary) 10%, transparent)',
            color: 'var(--color-foreground-secondary)'
          }}
        >
          Based on {forkedFromName}. Saving creates a new custom theme.
        </div>
      )}

      {/* Refine content */}
      <RefineTheme
        theme={theme}
        onChange={controller.handleThemeChange}
        onChangeEnd={handleAdjustCommit}
        adjustments={controller.adjustments}
        contrastWarning={controller.contrastWarning}
        modifiedColorFields={controller.modifiedColorFields}
        recentColors={controller.recentColors}
        onColorUsed={controller.handleColorUsed}
        onAdjustChange={controller.handleAdjustChange}
        onAdjustCommit={handleAdjustCommit}
        onResetAdjustments={controller.handleResetAdjustments}
      />

      <RefineActions controller={controller} theme={theme} />
    </>
  );
}

/** The bottom action bar: Delete, Undo, Redo and Compare on the left, Revert and Save on the right. */
function RefineActions({ controller, theme }: RefineStepProps): React.JSX.Element {
  const {
    isDirty,
    isNewTheme,
    saveStatus,
    canUndo,
    canRedo,
    handleUndo,
    handleRedo,
    handleCompareStart,
    handleCompareEnd,
    handleRevert,
    handleSave,
    handleDelete
  } = controller;
  return (
    <div
      className="flex items-center gap-1.5 px-3 py-2 border-t flex-shrink-0"
      style={{
        borderColor: 'var(--color-border)',
        backgroundColor: 'var(--color-background-secondary)'
      }}
    >
      {/* Left actions */}
      {/* Delete is quiet at rest and red under the pointer, as a row's remove
          control is (`dangerGhost`), and it asks first. */}
      {!theme.isBuiltIn && !isNewTheme && (
        <Button
          variant="dangerGhost"
          size="sm"
          className="w-7 px-0"
          onClick={handleDelete}
          title="Delete theme"
          aria-label="Delete theme"
        >
          <MdDelete size={15} />
        </Button>
      )}

      <Button
        variant="ghost"
        size="sm"
        className="w-7 px-0"
        onClick={handleUndo}
        disabled={!canUndo}
        data-testid="theme-editor-undo"
        title="Undo (Ctrl+Z)"
        aria-label="Undo"
      >
        <MdUndo size={15} />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="w-7 px-0"
        onClick={handleRedo}
        disabled={!canRedo}
        data-testid="theme-editor-redo"
        title="Redo (Ctrl+Shift+Z)"
        aria-label="Redo"
      >
        <MdRedo size={15} />
      </Button>

      {/*
        Hold to compare: pressed = the pre-edit theme, released = the draft. A HOLD
        rather than a toggle, so it cannot be left in the "showing the old theme"
        state with the editor claiming otherwise. Space and Enter hold it from the
        keyboard; blur releases it in every case.
      */}
      {isDirty && (
        <Button
          variant="ghost"
          size="sm"
          className="w-7 px-0"
          data-testid="theme-editor-compare"
          onPointerDown={handleCompareStart}
          onPointerUp={handleCompareEnd}
          onPointerLeave={handleCompareEnd}
          onKeyDown={(e) => {
            if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) handleCompareStart();
          }}
          onKeyUp={(e) => {
            if (e.key === ' ' || e.key === 'Enter') handleCompareEnd();
          }}
          onBlur={handleCompareEnd}
          title="Hold to compare with the theme before editing"
          aria-label="Hold to compare with the theme before editing"
        >
          <MdVisibility size={15} />
        </Button>
      )}

      <div className="flex-1" />

      {/* Right actions */}
      {isDirty && (
        <Button
          variant="ghost"
          size="sm"
          className="w-7 px-0"
          onClick={handleRevert}
          title="Revert all changes"
          aria-label="Revert all changes"
        >
          <MdSettingsBackupRestore size={15} />
        </Button>
      )}

      {/* The check and the word say it saved; a green fill would be a third mark for one
          fact. */}
      <Button
        variant="primary"
        size="sm"
        onClick={handleSave}
        data-testid="theme-editor-save"
        loading={saveStatus === 'saving'}
        disabled={!isDirty}
      >
        {saveStatus === 'saved' ? (
          <>
            <MdCheck size={13} aria-hidden="true" /> Saved
          </>
        ) : saveStatus === 'saving' ? (
          'Saving...'
        ) : isNewTheme ? (
          // The label names the outcome: a new or forked draft CREATES a theme, an
          // existing custom theme is saved in place. Both activate it.
          'Create & apply'
        ) : (
          'Save & apply'
        )}
      </Button>
    </div>
  );
}
