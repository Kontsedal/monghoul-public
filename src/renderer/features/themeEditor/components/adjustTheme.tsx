/**
 * AdjustTheme — the four global sliders over the whole theme.
 *
 * A dumb body for `refineTheme`'s Adjust section: values in, intents out. The transform, the
 * base snapshot and the undo boundaries live in the controller
 * (`themeEditorPanel.controller.ts`); the WCAG story lives with the transform
 * (`theme/adjustments.ts`) — hue and saturation are re-fitted automatically, contrast and
 * lightness get the live floor warning rendered here instead.
 */

import { Button } from '@renderer/primitives/form/button';
import { Slider } from '@renderer/primitives/form/slider';
import {
  type ContrastWarning,
  hasAdjustments,
  type ThemeAdjustments
} from '@renderer/theme/adjustments';
import { MdWarningAmber } from 'react-icons/md';

interface AdjustThemeProps {
  adjustments: ThemeAdjustments;
  contrastWarning: ContrastWarning | null;
  onChange: (adjustments: ThemeAdjustments) => void;
  /** The end of a slider gesture — the controller's undo boundary. */
  onCommit: () => void;
  onReset: () => void;
}

/** `+38°`, `-12%`, `0` — the sign is the information, so zero alone goes bare. */
const signed = (value: number, suffix = ''): string => `${value > 0 ? '+' : ''}${value}${suffix}`;

export function AdjustTheme({
  adjustments,
  contrastWarning,
  onChange,
  onCommit,
  onReset
}: AdjustThemeProps): React.JSX.Element {
  const set = (patch: Partial<ThemeAdjustments>) => onChange({ ...adjustments, ...patch });

  return (
    <div className="space-y-3">
      <Slider
        label="Hue shift"
        value={adjustments.hue}
        min={-180}
        max={180}
        resetValue={0}
        formatValue={(v) => signed(v, '°')}
        onChange={(v) => set({ hue: v })}
        onCommit={onCommit}
        testId="theme-adjust-hue"
      />
      <Slider
        label="Saturation"
        value={adjustments.saturation}
        min={-100}
        max={100}
        resetValue={0}
        formatValue={(v) => signed(v, '%')}
        onChange={(v) => set({ saturation: v })}
        onCommit={onCommit}
        testId="theme-adjust-saturation"
      />
      <Slider
        label="Contrast"
        value={adjustments.contrast}
        min={-50}
        max={50}
        resetValue={0}
        formatValue={(v) => signed(v)}
        onChange={(v) => set({ contrast: v })}
        onCommit={onCommit}
        testId="theme-adjust-contrast"
      />
      <Slider
        label="Lightness"
        value={adjustments.lightness}
        min={-30}
        max={30}
        resetValue={0}
        formatValue={(v) => signed(v)}
        onChange={(v) => set({ lightness: v })}
        onCommit={onCommit}
        testId="theme-adjust-lightness"
      />

      <div className="flex items-start justify-between gap-2 min-h-6">
        {/*
         * `role="status"`, so the warning is announced when a drag crosses the floor. Only the
         * contrast and lightness sliders can put it here: hue and saturation moves are re-fitted
         * by the transform before they paint.
         */}
        {contrastWarning ? (
          <p
            role="status"
            data-testid="theme-adjust-warning"
            className="text-10 flex items-start gap-1 leading-snug"
            style={{ color: 'var(--color-warning)' }}
          >
            <MdWarningAmber size={12} className="shrink-0 mt-px" aria-hidden="true" />
            <span>
              {contrastWarning.label} is at {contrastWarning.ratio}:1, below the 4.5:1 floor.
            </span>
          </p>
        ) : (
          <span />
        )}
        <Button
          variant="ghost"
          size="xs"
          onClick={onReset}
          disabled={!hasAdjustments(adjustments)}
          data-testid="theme-adjust-reset"
        >
          Reset
        </Button>
      </div>
    </div>
  );
}
