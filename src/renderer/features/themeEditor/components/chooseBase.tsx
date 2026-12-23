/**
 * Choose Base — the theme LIBRARY.
 *
 * Clicking a card APPLIES that theme and stays here; the checkmark moves. Everything else a
 * card can do — customize, duplicate, export, delete — lives in its "…" menu, so no click is
 * a surprise fork. The New theme form sits behind the New theme button, because picking a theme
 * is the common task and making one is the occasional one. The form is `newThemeForm.tsx`; this
 * file only mounts it while it is open.
 */

import { useQuery } from '@kontsedal/olas-react';
import { Menu, type MenuItem } from '@renderer/components/menu';
import type { GenerateFormState } from '@renderer/features/themeEditor/themeEditorPanel.types';
import { Button } from '@renderer/primitives/form/button';
import { getBuiltInThemes } from '@renderer/theme/defaults';
import type { ThemeSeed } from '@renderer/theme/generate';
import { extractPreviewColors, previewColor } from '@renderer/theme/preview';
import type { ThemeConfig } from '@renderer/theme/types';
import { useThemeReads } from '@renderer/theme/useThemeReads';
import { useMemo, useState } from 'react';
import {
  MdAdd,
  MdCheck,
  MdContentCopy,
  MdDelete,
  MdEdit,
  MdExpandLess,
  MdExpandMore,
  MdFileDownload,
  MdFileUpload,
  MdMoreVert
} from 'react-icons/md';
import type { RecentColorProps } from './colorInput';
import { NewThemeForm } from './newThemeForm';

interface ChooseBaseProps extends RecentColorProps {
  currentThemeId: string;
  /**
   * The New theme form's seed, owned by the controller: entering the refine step unmounts this
   * component, and Back has to find the form as it was left — expanded, with its colours, its
   * mode and its style.
   */
  generateForm: GenerateFormState;
  onGenerateFormChange: (state: GenerateFormState) => void;
  onApplyTheme: (theme: ThemeConfig) => void;
  onCustomizeTheme: (theme: ThemeConfig) => void;
  onDuplicateTheme: (theme: ThemeConfig) => void;
  onExportTheme: (theme: ThemeConfig) => void;
  onDeleteTheme: (theme: ThemeConfig) => void;
  /**
   * Takes the SEED, not a theme. The controller builds it (`buildThemeFromSeed`), mints the id
   * and opens the refine step. The id is a persisted primary key and `makeNewThemeId` is its
   * only source; the build lives beside it so the Generate button and the live preview cannot
   * produce two different themes from one seed.
   */
  onGenerateTheme: (seed: ThemeSeed) => void;
  /**
   * The live preview: a seed paints it on the app, `null` puts the active theme back. Must be a
   * STABLE reference — an effect here calls it.
   */
  onPreviewGenerated: (seed: ThemeSeed | null) => void;
  onImportTheme: () => void;
}

export function ChooseBase({
  currentThemeId,
  generateForm,
  onGenerateFormChange,
  onApplyTheme,
  onCustomizeTheme,
  onDuplicateTheme,
  onExportTheme,
  onDeleteTheme,
  onGenerateTheme,
  onPreviewGenerated,
  onImportTheme,
  recentColors,
  onColorUsed
}: ChooseBaseProps): React.JSX.Element {
  const setForm = (patch: Partial<GenerateFormState>) =>
    onGenerateFormChange({ ...generateForm, ...patch });

  /** The card whose "…" menu is open, and the trigger it is anchored to. */
  const [menu, setMenu] = useState<{ theme: ThemeConfig; anchorEl: HTMLElement } | null>(null);

  // `themes.getAll`, off the root's shared subscription.
  const themesQuery = useQuery(useThemeReads().all);

  const builtInThemes = useMemo(() => getBuiltInThemes(), []);
  const customThemes = useMemo(() => {
    if (!themesQuery.data) return [];
    return themesQuery.data
      .filter((t) => !t.isBuiltIn && t.config && typeof t.config === 'object')
      .map((t) => ({
        ...(t.config as unknown as ThemeConfig),
        id: t.id,
        name: t.name,
        isBuiltIn: false
      }));
  }, [themesQuery.data]);

  /** The "…" menu for one card. */
  const menuItems = (theme: ThemeConfig): MenuItem[] => {
    const items: MenuItem[] = [
      {
        id: 'customize',
        label: theme.isBuiltIn ? 'Customize a copy' : 'Edit',
        icon: <MdEdit size={14} />,
        onClick: () => onCustomizeTheme(theme)
      },
      {
        id: 'duplicate',
        label: 'Duplicate',
        icon: <MdContentCopy size={14} />,
        onClick: () => void onDuplicateTheme(theme)
      },
      {
        id: 'export',
        label: 'Export…',
        icon: <MdFileDownload size={14} />,
        onClick: () => void onExportTheme(theme)
      }
    ];
    if (!theme.isBuiltIn) {
      items.push({ id: 'delete-separator', label: '', separator: true });
      items.push({
        id: 'delete',
        label: 'Delete…',
        icon: <MdDelete size={14} />,
        danger: true,
        onClick: () => void onDeleteTheme(theme)
      });
    }
    return items;
  };

  const renderThemeCard = (theme: ThemeConfig) => {
    const colors = extractPreviewColors(theme);
    const isActive = currentThemeId === theme.id;
    const bgColor = previewColor(theme, 'background');
    // Named, not `colors[1]` / `colors[3]`: those indices mean `primary` and `foreground` only
    // while this file walks five colours instead of the strip's six.
    const barPrimary = previewColor(theme, 'primary');
    const barForeground = previewColor(theme, 'foreground');

    return (
      /*
       * A wrapper, because the "…" trigger has to be a real `<button>` and a button cannot
       * legally contain one. `opacity-0` rather than `hidden` for the trigger, so it stays in
       * the layout and the keyboard can reach it.
       */
      <div key={theme.id} className="relative group transition-transform hover:scale-[1.02]">
        <button
          type="button"
          data-testid={`theme-card-${theme.id}`}
          onClick={() => onApplyTheme(theme)}
          title={isActive ? `${theme.name} is the active theme` : `Apply ${theme.name}`}
          aria-label={`Apply theme ${theme.name}`}
          className="w-full flex flex-col rounded-lg border overflow-hidden"
          style={{
            borderColor: isActive ? 'var(--color-primary)' : 'var(--color-border)',
            boxShadow: isActive ? '0 0 0 1px var(--color-primary)' : undefined
          }}
        >
          {/* Mini preview */}
          <div className="h-14 p-2 flex flex-col gap-1" style={{ backgroundColor: bgColor }}>
            <div className="flex items-center gap-1">
              {colors.map((color, i) => (
                <div
                  key={i}
                  className="w-3 h-3 rounded-full"
                  style={{
                    backgroundColor: color,
                    boxShadow: 'inset 0 0 0 1px rgba(128,128,128,0.2)'
                  }}
                />
              ))}
            </div>
            <div className="flex gap-1 mt-auto">
              <div
                className="h-1.5 rounded-full flex-1"
                style={{ backgroundColor: barPrimary, opacity: 0.6 }}
              />
              <div
                className="h-1.5 rounded-full w-4"
                style={{ backgroundColor: barForeground, opacity: 0.4 }}
              />
            </div>
          </div>
          {/* Label */}
          <div
            className="px-2 py-1.5 text-11 font-medium truncate text-left"
            title={theme.name}
            style={{
              backgroundColor: 'var(--color-background-secondary)',
              color: 'var(--color-foreground)'
            }}
          >
            {theme.name}
          </div>
          {isActive && (
            <div
              className="absolute top-1 right-1 w-4 h-4 rounded-full flex items-center justify-center"
              style={{ backgroundColor: 'var(--color-primary)' }}
            >
              <MdCheck size={10} style={{ color: 'var(--color-action-text)' }} />
            </div>
          )}
        </button>
        <button
          type="button"
          data-testid={`theme-actions-${theme.id}`}
          className="absolute top-1 w-5 h-5 rounded-md flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
          // `opacity-0`, not `hidden`: an element that is not in the layout cannot be tabbed to.
          // Offset when the active check is showing, so the two do not stack in the same corner.
          style={{
            backgroundColor: 'var(--color-background-tertiary)',
            color: 'var(--color-foreground-secondary)',
            right: isActive ? '1.5rem' : '0.25rem'
          }}
          onClick={(e) => {
            e.stopPropagation();
            setMenu({ theme, anchorEl: e.currentTarget });
          }}
          title={`Theme actions for ${theme.name}`}
          aria-label={`Theme actions for ${theme.name}`}
          aria-haspopup="menu"
          aria-expanded={menu?.theme.id === theme.id}
        >
          <MdMoreVert size={13} />
        </button>
      </div>
    );
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {/* Library actions */}
      <div className="flex gap-2">
        <Button
          variant="secondary"
          size="sm"
          className="flex-1"
          data-testid="theme-new"
          aria-expanded={generateForm.open}
          onClick={() => setForm({ open: !generateForm.open })}
        >
          <MdAdd size={13} />
          New theme
          {generateForm.open ? <MdExpandLess size={13} /> : <MdExpandMore size={13} />}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          className="flex-1"
          data-testid="theme-import"
          onClick={onImportTheme}
        >
          <MdFileUpload size={13} />
          Import theme…
        </Button>
      </div>

      {/* The New theme form, behind New theme. Mounted only while open, so collapsing it takes
          its live preview down through the form's own unmount. */}
      {generateForm.open && (
        <NewThemeForm
          form={generateForm}
          onFormChange={onGenerateFormChange}
          onGenerate={onGenerateTheme}
          onPreview={onPreviewGenerated}
          recentColors={recentColors}
          onColorUsed={onColorUsed}
        />
      )}

      {/* Built-in grid */}
      <div>
        <div
          className="text-10 font-mono uppercase mb-2"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          Built-in
        </div>
        <div className="grid grid-cols-2 gap-2">{builtInThemes.map((t) => renderThemeCard(t))}</div>
      </div>

      {/* Custom themes — the section is always visible, because the import tile lives here. */}
      <div>
        <div
          className="text-10 font-mono uppercase mb-2"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          Custom
        </div>
        <div className="grid grid-cols-2 gap-2">
          {customThemes.map((t) => renderThemeCard(t))}
          <button
            type="button"
            data-testid="theme-import-tile"
            onClick={onImportTheme}
            className="min-h-[82px] rounded-lg border border-dashed flex flex-col items-center justify-center gap-1 text-10 transition-colors hover:bg-hover"
            style={{
              borderColor: 'var(--color-border-control)',
              color: 'var(--color-foreground-secondary)'
            }}
          >
            <MdFileUpload size={15} />
            Import theme…
          </button>
        </div>
      </div>

      {/* One menu for whichever card opened it. */}
      <Menu
        open={menu !== null}
        anchorEl={menu?.anchorEl ?? null}
        onClose={() => setMenu(null)}
        items={menu ? menuItems(menu.theme) : []}
        minWidth={170}
      />
    </div>
  );
}
