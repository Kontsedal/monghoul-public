/** The Regenerate from Palette section: a seed of a few colors, and every color built from it. */
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Select } from '@renderer/primitives/form/select';
import { deriveMonacoCustom } from '@renderer/theme/generate';
import { derivePaletteColors } from '@renderer/theme/palette';
import { applyThemeReported } from '@renderer/theme/reportedApply';
import { STYLE_OPTIONS } from '@renderer/theme/styles';
import type { ThemeConfig, ThemePalette, ThemeStyle } from '@renderer/theme/types';
import { useCallback } from 'react';
import { MdAutoFixHigh } from 'react-icons/md';
import { ColorInput, type RecentColorProps } from './colorInput';
import { RefineSection } from './refineSection';

interface RegenerateSectionProps extends RecentColorProps {
  theme: ThemeConfig;
  onChange: (theme: ThemeConfig) => void;
  /** The seed the user edits. The owner keeps it, because the color filter hides this section. */
  paletteSeed: Partial<ThemePalette>;
  setPaletteSeed: React.Dispatch<React.SetStateAction<Partial<ThemePalette>>>;
}

export function RegenerateSection({
  theme,
  onChange,
  paletteSeed,
  setPaletteSeed,
  recentColors,
  onColorUsed
}: RegenerateSectionProps): React.JSX.Element {
  /**
   * "Regenerate all colors from seed values": the derived `mongoTypes` and `sections` replace the
   * theme's own, as in `chooseBase`'s generator, so the two generate paths agree. Keeping the old
   * groups would leave every MongoDB type colour and section colour where it was, and those are
   * the colours a user sees most, because `mongoTypes` paints every value in every result view.
   *
   * `theme.colors` is the base rather than a cast: `derivePaletteColors` returns a
   * `Partial<ThemeColors>`, so spreading it alone drops any key it does not produce and leaves
   * `validateTheme` to refill that key from the DEFAULT theme rather than from this one.
   */
  const generateFromPalette = useCallback(() => {
    const colors = { ...theme.colors, ...derivePaletteColors(paletteSeed) };
    /* The editor is regenerated with the colours. Keeping its old base and rules would leave a
       palette moved from dark to light with vs-dark's light tokens on the new white editor. The
       same helper builds the New theme form's editor, so the two paths cannot disagree. */
    const next: ThemeConfig = {
      ...theme,
      palette: { ...paletteSeed },
      colors,
      monaco: {
        ...theme.monaco,
        source: 'custom',
        custom: deriveMonacoCustom(colors, theme.monaco.custom?.font)
      }
    };
    applyThemeReported(next);
    onChange(next);
  }, [theme, paletteSeed, onChange]);

  return (
    <RefineSection title="Regenerate from Palette">
      <p
        className="text-11 mb-3 leading-relaxed"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        Regenerate all colors from seed values. Only brand, background, and foreground are required.
      </p>
      <div className="grid grid-cols-2 gap-3 mb-3">
        <ColorInput
          recentColors={recentColors}
          onColorUsed={onColorUsed}
          label="brand"
          value={paletteSeed.brand || '#2cba7a'}
          onChange={(v) => setPaletteSeed((p) => ({ ...p, brand: v }))}
        />
        <ColorInput
          recentColors={recentColors}
          onColorUsed={onColorUsed}
          label="background"
          value={paletteSeed.background || '#18181c'}
          onChange={(v) => setPaletteSeed((p) => ({ ...p, background: v }))}
        />
        <ColorInput
          recentColors={recentColors}
          onColorUsed={onColorUsed}
          label="foreground"
          value={paletteSeed.foreground || '#e1e4e8'}
          onChange={(v) => setPaletteSeed((p) => ({ ...p, foreground: v }))}
        />
        <ColorInput
          recentColors={recentColors}
          onColorUsed={onColorUsed}
          label="brandAlt"
          value={paletteSeed.brandAlt || ''}
          onChange={(v) => setPaletteSeed((p) => ({ ...p, brandAlt: v }))}
        />
      </div>
      {/* The regenerate keeps the seed's style; changing it here re-registers the whole set. */}
      <div className="mb-3">
        <div
          className="text-10 font-medium mb-1"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          Style
        </div>
        <Select
          options={STYLE_OPTIONS}
          value={paletteSeed.style ?? 'balanced'}
          onChange={(v) => setPaletteSeed((p) => ({ ...p, style: v as ThemeStyle }))}
          selectSize="sm"
          aria-label="Generation style"
          data-testid="theme-regenerate-style"
        />
      </div>
      {/* The one New theme option a user will want to change on a theme that already exists.
        Harmony and temperature ride along on the stored palette unchanged. */}
      <Checkbox
        size="sm"
        className="mb-3"
        checked={paletteSeed.highContrast === true}
        // `undefined` rather than `false`, so a saved palette carries no field for the default.
        onChange={(on) => setPaletteSeed((p) => ({ ...p, highContrast: on ? true : undefined }))}
        label="High contrast"
        description="Text and syntax colours reach 7:1 on the main surfaces"
        data-testid="theme-regenerate-high-contrast"
      />
      <Button variant="primary" size="sm" onClick={generateFromPalette}>
        <MdAutoFixHigh size={14} />
        Regenerate Colors
      </Button>
    </RefineSection>
  );
}
