/** The Typography section: the font and the size of the app and of the editor. */
import { useAppEvents } from '@renderer/hooks/useAppEvents';
import { Button } from '@renderer/primitives/form/button';
import { applyThemeReported } from '@renderer/theme/reportedApply';
import type { ThemeConfig } from '@renderer/theme/types';
import { useCallback, useEffect, useState } from 'react';
import { MdAdd, MdRemove } from 'react-icons/md';
import { FontPicker } from './fontPicker';
import { RefineSection } from './refineSection';

/** Wrap a font family name in quotes if it contains spaces, add generic fallback */
function buildFontStack(
  family: string,
  generic: 'sans-serif' | 'monospace' = 'sans-serif'
): string {
  const quoted = family.includes(' ') ? `"${family}"` : family;
  return `${quoted}, ${generic}`;
}

// Default size scale ratios (relative to base = 14px)
const DEFAULT_BASE_PX = 14;
const SIZE_RATIOS = {
  xs: 10 / 14,
  sm: 12 / 14,
  base: 1,
  lg: 16 / 14,
  xl: 18 / 14,
  '2xl': 20 / 14,
  '3xl': 24 / 14
};

/** Scale all font sizes proportionally from a new base size */
function scaleFontSizes(basePx: number) {
  return {
    xs: `${Math.round(basePx * SIZE_RATIOS.xs)}px`,
    sm: `${Math.round(basePx * SIZE_RATIOS.sm)}px`,
    base: `${basePx}px`,
    lg: `${Math.round(basePx * SIZE_RATIOS.lg)}px`,
    xl: `${Math.round(basePx * SIZE_RATIOS.xl)}px`,
    '2xl': `${Math.round(basePx * SIZE_RATIOS['2xl'])}px`,
    '3xl': `${Math.round(basePx * SIZE_RATIOS['3xl'])}px`
  };
}

function FontSizeInput({
  label,
  value,
  min,
  max,
  suffix,
  onChange,
  testId
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  suffix?: string;
  onChange: (val: number) => void;
  testId?: string;
}) {
  const [draft, setDraft] = useState(String(value));

  // Sync when parent value changes (e.g. theme switch)
  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    const n = parseInt(draft, 10);
    if (!Number.isNaN(n) && n >= min && n <= max) {
      onChange(n);
    } else {
      setDraft(String(value)); // revert
    }
  };

  /** One clamped step — the arrow keys, the two buttons and nothing else. */
  const step = (delta: number) => {
    const n = Math.min(max, Math.max(min, (parseInt(draft, 10) || value) + delta));
    setDraft(String(n));
    onChange(n);
  };

  return (
    <div>
      <div
        className="text-10 font-medium mb-1"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        {label}
      </div>
      <div className="flex items-center gap-1.5">
        <input
          autoComplete="off"
          type="text"
          inputMode="numeric"
          data-testid={testId}
          value={draft}
          onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ''))}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commit();
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              step(1);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              step(-1);
            }
          }}
          title="Use arrow keys to adjust"
          /*
           * A CONTROL, so it takes the control's box and the control's edge.
           *
           * `guides/ui-guide.md` principle 5 gives a control 6px, not the 4px MARK tier of a chip
           * inside a row, and `--color-border-control` is the token solved per theme for a
           * control's boundary contrast, not the divider hairline. The label above is a `<div>`, so
           * the name is an `aria-label` rather than a `htmlFor` pair.
           */
          aria-label={label}
          className="w-full px-2 py-1.5 rounded-md border text-xs font-mono bg-transparent outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-border-focus)]"
          style={{
            borderColor: 'var(--color-border-control)',
            color: 'var(--color-foreground)',
            backgroundColor: 'var(--color-background-secondary)'
          }}
        />
        {suffix && (
          <span className="text-10 shrink-0" style={{ color: 'var(--color-foreground-tertiary)' }}>
            {suffix}
          </span>
        )}
        {/*
         * Steppers, because typing is the slow path for "one size up": the arrow keys already
         * step, and a pointer deserves the same one-press move. Controls, so they take the
         * control corner and the control edge like the field they flank.
         */}
        <Button
          variant="secondary"
          size="xs"
          onClick={() => step(-1)}
          disabled={value <= min}
          data-testid={testId ? `${testId}-decrease` : undefined}
          aria-label={`Decrease ${label}`}
          className="shrink-0 w-6 px-0 self-stretch h-auto"
        >
          <MdRemove size={12} />
        </Button>
        <Button
          variant="secondary"
          size="xs"
          onClick={() => step(1)}
          disabled={value >= max}
          data-testid={testId ? `${testId}-increase` : undefined}
          aria-label={`Increase ${label}`}
          className="shrink-0 w-6 px-0 self-stretch h-auto"
        >
          <MdAdd size={12} />
        </Button>
      </div>
    </div>
  );
}

export function TypographySection({
  theme,
  onChange
}: {
  theme: ThemeConfig;
  onChange: (theme: ThemeConfig) => void;
}): React.JSX.Element {
  const events = useAppEvents();

  const updateFontFamily = useCallback(
    (family: string) => {
      const fontStack = buildFontStack(family, 'sans-serif');
      const next = { ...theme, fonts: { ...theme.fonts, family: fontStack } };
      applyThemeReported(next);
      onChange(next);
    },
    [theme, onChange]
  );

  const updateFontSize = useCallback(
    (size: string) => {
      const basePx = parseInt(size, 10) || DEFAULT_BASE_PX;
      const next = {
        ...theme,
        fonts: { ...theme.fonts, sizes: scaleFontSizes(basePx) }
      };
      applyThemeReported(next);
      onChange(next);
    },
    [theme, onChange]
  );

  const updateEditorFontFamily = useCallback(
    (family: string) => {
      const fontStack = buildFontStack(family, 'monospace');
      const next = {
        ...theme,
        monaco: {
          ...theme.monaco,
          custom: {
            ...(theme.monaco.custom || { base: 'vs-dark' as const, inherit: true }),
            font: {
              ...theme.monaco.custom?.font,
              family: fontStack
            }
          }
        }
      };
      applyThemeReported(next);
      onChange(next);
      events.themeEditorFontChanged.emit(next);
    },
    // `events` is identity-stable (built once with the olas root); listed for honesty.
    [theme, onChange, events]
  );

  const updateEditorFontSize = useCallback(
    (size: number) => {
      const next = {
        ...theme,
        monaco: {
          ...theme.monaco,
          custom: {
            ...(theme.monaco.custom || { base: 'vs-dark' as const, inherit: true }),
            font: {
              ...theme.monaco.custom?.font,
              size
            }
          }
        }
      };
      applyThemeReported(next);
      onChange(next);
      events.themeEditorFontChanged.emit(next);
    },
    // `events` is identity-stable (built once with the olas root); listed for honesty.
    [theme, onChange, events]
  );

  const editorFontFamily = theme.monaco.custom?.font?.family || 'JetBrains Mono';
  const editorFontSize = theme.monaco.custom?.font?.size || 13;

  return (
    <RefineSection title="Typography" defaultOpen>
      <div className="space-y-3">
        <FontPicker
          label="App Font"
          testId="theme-font-app"
          value={theme.fonts.family}
          onChange={updateFontFamily}
        />
        <FontSizeInput
          label="App Font Size"
          testId="theme-font-size-app"
          value={parseInt(theme.fonts.sizes.base, 10) || DEFAULT_BASE_PX}
          min={8}
          max={24}
          suffix="px"
          onChange={(n) => updateFontSize(`${n}px`)}
        />
        <div className="border-t pt-3 mt-3" style={{ borderColor: 'var(--color-border)' }} />
        <FontPicker
          label="Editor Font"
          testId="theme-font-editor"
          value={editorFontFamily}
          onChange={updateEditorFontFamily}
          monoOnly
        />
        <FontSizeInput
          label="Editor Font Size"
          testId="theme-font-size-editor"
          value={editorFontSize}
          min={8}
          max={28}
          suffix="px"
          onChange={updateEditorFontSize}
        />
      </div>
    </RefineSection>
  );
}
