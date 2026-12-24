/**
 * RefineTheme — compact editing view for colors, fonts, and advanced options.
 */

import {
  colorFieldLabel,
  type ModifiedColors,
  matchesColorQuery
} from '@renderer/features/themeEditor/themeEditorPanel.colorFilter';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { SearchInput } from '@renderer/primitives/form/searchInput';
import type { ContrastWarning, ThemeAdjustments } from '@renderer/theme/adjustments';
import { DEFAULT_THEME_VALUES } from '@renderer/theme/defaults';
import { applyThemeReported } from '@renderer/theme/reportedApply';
import type { ThemeColors, ThemeConfig, ThemePalette } from '@renderer/theme/types';
import { COLOR_GROUPS, MONGO_TYPES, storedTypeColor, TYPE_COLOR_USES } from '@renderer/theme/types';
import { useCallback, useState } from 'react';
import { useColorHighlight } from '../hooks/useColorHighlight';
import { AdjustTheme } from './adjustTheme';
import { ColorInput } from './colorInput';
import { RefineSection } from './refineSection';
import { RegenerateSection } from './regenerateSection';
import { TypographySection } from './typographySection';

/** The filter row's width under which "Modified only" goes below the search, measured. */
const FILTER_STACK_PX = 300;

interface RefineThemeProps {
  theme: ThemeConfig;
  /** `live` is a colour-picker drag in progress; `onChangeEnd` closes it as one undo step. */
  onChange: (theme: ThemeConfig, live?: boolean) => void;
  onChangeEnd: () => void;
  /* The Adjust sliders — state and boundaries live in the controller. */
  adjustments: ThemeAdjustments;
  contrastWarning: ContrastWarning | null;
  onAdjustChange: (adjustments: ThemeAdjustments) => void;
  onAdjustCommit: () => void;
  onResetAdjustments: () => void;
  /** The colour fields this session changed, for Modified only. */
  modifiedColorFields: ModifiedColors;
  /** The picker's recently used row, newest first. */
  recentColors: readonly string[];
  /** A colour the user set on a field, for the recently used row. */
  onColorUsed: (color: string) => void;
}

export function RefineTheme({
  theme,
  onChange,
  onChangeEnd,
  adjustments,
  contrastWarning,
  onAdjustChange,
  onAdjustCommit,
  onResetAdjustments,
  modifiedColorFields,
  recentColors,
  onColorUsed
}: RefineThemeProps): React.JSX.Element {
  const [paletteSeed, setPaletteSeed] = useState<Partial<ThemePalette>>(theme.palette || {});
  const { startFlash, cancelFlash } = useColorHighlight();
  /*
   * The colour filter is UI state of this list, like a section's open state. While it is on,
   * only the colour sections with a matching field show, open, so 49 fields in seven groups can
   * be found without knowing the group.
   */
  const [colorQuery, setColorQuery] = useState('');
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const filtering = colorQuery.trim() !== '' || modifiedOnly;
  /*
   * Below `FILTER_STACK_PX` the check goes under the search. Side by side, the check kept its
   * width and the search shrank to a few characters near the drawer's narrowest width.
   */
  const { isSmall: filterStacked, containerRef: filterRef } = useContainerWidth(FILTER_STACK_PX);
  /** Changes with every query, so each one opens the sections it finds fields in. */
  const filterKey = filtering ? `${colorQuery.trim()}|${modifiedOnly}` : '';
  /*
   * The field the user is dragging or typing in. It stays in the filtered list until the
   * interaction ends: a drag moves the colour off a hex search at its first move, and removing
   * the field then cut the drag off before its end and its undo step.
   */
  const [activeField, setActiveField] = useState<string | null>(null);
  const activeChange = (id: string) => (active: boolean) =>
    setActiveField((current) => (active ? id : current === id ? null : current));
  const shows = (key: string, label: string, value: string, modified: boolean, id = key) =>
    id === activeField ||
    ((!modifiedOnly || modified) && matchesColorQuery(colorQuery, { key, label, value }));

  const colorVal = (key: keyof ThemeColors): string => {
    const v = theme.colors[key];
    return typeof v === 'string' ? v : '#000000';
  };

  const updateColor = useCallback(
    (key: keyof ThemeColors, value: string, live?: boolean) => {
      const next = { ...theme, colors: { ...theme.colors, [key]: value } };
      applyThemeReported(next);
      onChange(next, live);
    },
    [theme, onChange]
  );

  const updateMongoTypeColor = useCallback(
    (type: string, value: string, live?: boolean) => {
      const next = {
        ...theme,
        colors: {
          ...theme.colors,
          mongoTypes: { ...theme.colors.mongoTypes, [type]: value }
        }
      };
      applyThemeReported(next);
      onChange(next, live);
    },
    [theme, onChange]
  );

  const typeValue = (type: (typeof MONGO_TYPES)[number]): string => {
    // The color the grid paints: the theme's, its nearest older type's, or the default's.
    const val = storedTypeColor(theme.colors, type);
    const fallback = DEFAULT_THEME_VALUES.colors.mongoTypes?.[type];
    return typeof val === 'string' ? val : typeof fallback === 'string' ? fallback : '#6b7280';
  };
  const visibleGroups = COLOR_GROUPS.map((group) => ({
    group,
    keys: group.keys.filter((key) =>
      shows(key, colorFieldLabel(key), colorVal(key), modifiedColorFields.colors.has(key))
    )
  })).filter(({ keys }) => !filtering || keys.length > 0);
  const visibleTypes = MONGO_TYPES.filter((type) =>
    shows(
      type,
      TYPE_COLOR_USES[type],
      typeValue(type),
      modifiedColorFields.types.has(type),
      `type:${type}`
    )
  );
  const nothingFound = filtering && visibleGroups.length === 0 && visibleTypes.length === 0;

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {/* The colour filter. At the top, because a match has to be visible without a scroll. */}
      <div
        ref={filterRef}
        className={filterStacked ? 'flex flex-col items-stretch gap-2' : 'flex items-center gap-3'}
        data-testid="theme-color-filter"
        data-stacked={filterStacked || undefined}
      >
        <SearchInput
          aria-label="Filter colors"
          placeholder="Filter colors by name or value"
          searchSize="sm"
          wrapperClassName="flex-1 min-w-0"
          value={colorQuery}
          onChange={(e) => setColorQuery(e.target.value)}
          onClear={() => setColorQuery('')}
          data-testid="theme-color-search"
        />
        <Checkbox
          size="sm"
          checked={modifiedOnly}
          onChange={setModifiedOnly}
          label="Modified only"
          className="shrink-0"
          data-testid="theme-color-modified-only"
        />
      </div>

      {nothingFound && (
        <p className="text-11 text-foreground-secondary" data-testid="theme-color-filter-empty">
          {modifiedOnly && colorQuery.trim() === ''
            ? 'No color has changed in this session.'
            : 'No color field matches the filter.'}
        </p>
      )}

      {/* Typography section — prominent at top */}
      {!filtering && <TypographySection theme={theme} onChange={onChange} />}

      {/* Global sliders — above the per-token lists, because one drag moves all 49 fields. */}
      {!filtering && (
        <RefineSection title="Adjust" defaultOpen>
          <AdjustTheme
            adjustments={adjustments}
            contrastWarning={contrastWarning}
            onChange={onAdjustChange}
            onCommit={onAdjustCommit}
            onReset={onResetAdjustments}
          />
        </RefineSection>
      )}

      {/* Color groups */}
      {visibleGroups.map(({ group, keys }) => (
        <RefineSection
          key={group.id}
          title={group.label}
          defaultOpen={group.id === 'core'}
          openKey={filterKey}
          count={filtering ? keys.length : undefined}
        >
          <div className="grid grid-cols-2 gap-x-4 gap-y-2">
            {keys.map((key) => (
              <ColorInput
                key={key}
                label={key}
                value={colorVal(key)}
                onChange={(v, live) => updateColor(key, v, live)}
                onChangeEnd={onChangeEnd}
                onSwatchHoverStart={startFlash}
                onSwatchHoverEnd={cancelFlash}
                recentColors={recentColors}
                onColorUsed={onColorUsed}
                onActiveChange={activeChange(key)}
              />
            ))}
          </div>
        </RefineSection>
      ))}

      {/* Type colors: every engine's value types */}
      {(!filtering || visibleTypes.length > 0) && (
        <RefineSection title="Type Colors" count={visibleTypes.length} openKey={filterKey}>
          <div className="grid grid-cols-2 gap-x-4 gap-y-2">
            {visibleTypes.map((type) => (
              <ColorInput
                key={type}
                label={type}
                displayLabel={TYPE_COLOR_USES[type]}
                value={typeValue(type)}
                onChange={(v, live) => updateMongoTypeColor(type, v, live)}
                onChangeEnd={onChangeEnd}
                onSwatchHoverStart={startFlash}
                onSwatchHoverEnd={cancelFlash}
                recentColors={recentColors}
                onColorUsed={onColorUsed}
                onActiveChange={activeChange(`type:${type}`)}
              />
            ))}
          </div>
        </RefineSection>
      )}

      {!filtering && (
        <RegenerateSection
          theme={theme}
          onChange={onChange}
          paletteSeed={paletteSeed}
          setPaletteSeed={setPaletteSeed}
          recentColors={recentColors}
          onColorUsed={onColorUsed}
        />
      )}
    </div>
  );
}
