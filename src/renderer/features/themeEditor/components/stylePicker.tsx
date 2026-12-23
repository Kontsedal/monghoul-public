/**
 * Style picker — the New theme form's five styles, each drawn as a small theme in that style.
 *
 * A sentence such as "Dusty accents and gentle layers" is true, but a user would still have to
 * pick it to find out what it means for THEIR brand. A tile shows the answer before the click:
 * the background, a line of code in the four JSON colours, a surface strip, the text colour, the
 * brand and the accent, all derived from the seed the form holds right now.
 *
 * The tiles are a `SegmentedGroup` in its `tiles` layout, so the keyboard model is the radio
 * group's: one Tab stop, and the arrow keys move and choose.
 */

import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import type { deriveSeedTheme } from '@renderer/theme/generate';
import { STYLE_OPTIONS } from '@renderer/theme/styles';
import type { ThemeStyle } from '@renderer/theme/types';

/** What one tile paints, off one style's derived theme. */
type StyleTileTheme = ReturnType<typeof deriveSeedTheme>;

interface StylePickerProps {
  value: ThemeStyle;
  onChange: (style: ThemeStyle) => void;
  /** One derived theme per `STYLE_OPTIONS` entry, in that order. The form owns the derivation. */
  themes: readonly StyleTileTheme[];
}

const asColor = (value: unknown, fallback: string): string =>
  typeof value === 'string' ? value : fallback;

/**
 * The four JSON token colours as one line of code: a key, a string, a number, a boolean. They are
 * what tells the styles apart at a glance, because each style turns them by its own offsets. The
 * BSON type colours would read as five copies of one tile: their saturation windows overlap, so
 * the product green lands within a few points in four of the five styles.
 */
/* Shares of the line rather than widths, so the four bars fill a tile of any width and never run
   past its edge. */
const CODE_LINE = [
  { token: 'jsonKeyColor', share: 3 },
  { token: 'jsonStringColor', share: 4 },
  { token: 'jsonNumberColor', share: 2 },
  { token: 'jsonBooleanColor', share: 2.5 }
] as const;

/** A small theme: its ground, a line of code on it, and a surface strip with text and brand. */
function TilePreview({ theme }: { theme: StyleTileTheme }): React.JSX.Element {
  const c = theme.colors;
  const bg = asColor(c.background, '#18181c');
  const viewer = (c.sections?.resultViewer ?? {}) as Record<string, unknown>;
  return (
    <div
      aria-hidden="true"
      className="h-10 rounded-sm overflow-hidden flex flex-col"
      style={{ backgroundColor: bg, boxShadow: 'inset 0 0 0 1px rgba(128,128,128,0.25)' }}
    >
      <div className="flex items-center gap-0.5 px-1 pt-1.5">
        {CODE_LINE.map(({ token, share }) => (
          <span
            key={token}
            className="h-1 min-w-0 rounded-full"
            style={{
              flex: `${share} 1 0`,
              backgroundColor: asColor(viewer[token], 'transparent')
            }}
          />
        ))}
      </div>
      <div
        className="mt-auto flex items-center gap-1 px-1 py-0.5"
        style={{ backgroundColor: asColor(c.backgroundSecondary, bg) }}
      >
        <span
          className="text-9 font-semibold leading-none"
          style={{ color: asColor(c.foreground, '#e1e4e8') }}
        >
          Aa
        </span>
        <span
          className="h-1 flex-1 min-w-0 rounded-full"
          style={{ backgroundColor: asColor(c.primary, 'transparent') }}
        />
        <span
          className="w-1.5 h-1.5 rounded-full shrink-0"
          style={{ backgroundColor: asColor(c.accent, 'transparent') }}
        />
      </div>
    </div>
  );
}

export function StylePicker({ value, onChange, themes }: StylePickerProps): React.JSX.Element {
  const chosen = STYLE_OPTIONS.find((option) => option.value === value) ?? STYLE_OPTIONS[0];
  return (
    <div className="space-y-1">
      <SegmentedGroup
        layout="tiles"
        options={STYLE_OPTIONS.map((option, i) => {
          const theme = themes[i];
          return {
            key: option.value,
            label: option.label,
            description: option.description,
            ...(theme && { preview: <TilePreview theme={theme} /> })
          };
        })}
        value={value}
        onChange={onChange}
        ariaLabel="Generation style"
        testIdPrefix="theme-style"
      />
      {/* The chosen style's sentence, because a tile's label is one word. */}
      <p className="text-10 leading-snug" style={{ color: 'var(--color-foreground-tertiary)' }}>
        {chosen?.description}
      </p>
    </div>
  );
}
