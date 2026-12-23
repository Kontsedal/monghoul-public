/**
 * The status bar's zoom control: a readout that is also the control. The percentage always shows,
 * so neighbouring items never shift when the user returns to 100%. It is styled like every other
 * footer button at every level: `--color-info` off 100% would read as an alert (it is the MCP
 * unread dot's colour). The digits are `tabular-nums`.
 *
 * The popover has three tiers: presets for the coarse jump (± alone is eleven clicks from 100% to
 * 200% on the 22-rung ladder), ± for fine steps, and Reset. It hints at ctrl+scroll, the fastest
 * and least discoverable path, and shows the user's actual binding for Reset.
 */
import { formatZoom, ZOOM_PRESETS } from '@renderer/features/footer/components/zoom/zoom.constants';
import type { ZoomController } from '@renderer/features/footer/components/zoom/zoom.types';
import { memo } from 'react';
import { MdAdd, MdRefresh, MdRemove, MdZoomIn } from 'react-icons/md';

function StepButton({
  onClick,
  disabled,
  label,
  children
}: {
  onClick: () => void;
  disabled: boolean;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="flex items-center justify-center w-7 h-7 rounded-md border transition-colors enabled:hover:bg-[var(--color-hover)] disabled:opacity-40"
      style={{
        backgroundColor: 'var(--color-background-secondary)',
        // The fill is near-invisible on the popover, so the edge is the whole button. A disabled
        // step keeps the divider token, as `Button` does, because the dimmer edge says "not now".
        borderColor: disabled ? 'var(--color-border)' : 'var(--color-border-control)',
        color: 'var(--color-foreground-secondary)',
        cursor: disabled ? 'default' : 'pointer'
      }}
    >
      {children}
    </button>
  );
}

export const ZoomView = memo(function ZoomView({ controller }: { controller: ZoomController }) {
  const {
    level,
    isDefault,
    canZoomIn,
    canZoomOut,
    resetShortcut,
    wheelHint,
    isOpen,
    buttonRef,
    menuRef,
    toggleMenu,
    onZoomIn,
    onZoomOut,
    onReset,
    onSelectLevel
  } = controller;

  // Formatted here rather than handed down as a second live value — see `ZoomController`.
  const percent = formatZoom(level);

  return (
    <div className="relative">
      <button
        type="button"
        ref={buttonRef}
        onClick={toggleMenu}
        className="footer-btn"
        title={`Interface zoom — ${percent}`}
        aria-label={`Interface zoom, ${percent}`}
        aria-expanded={isOpen}
        data-testid="footer-zoom-btn"
      >
        <MdZoomIn size={14} style={{ color: 'inherit' }} />
        <span className="text-11 font-medium tabular-nums" style={{ color: 'inherit' }}>
          {percent}
        </span>
      </button>

      {isOpen && (
        <div
          ref={menuRef}
          role="dialog"
          aria-label="Interface zoom"
          className="absolute bottom-full right-0 mb-1.5 w-[232px] border rounded-lg overflow-hidden animate-popover-up z-50"
          style={{
            backgroundColor: 'var(--color-background-tertiary)',
            borderColor: 'var(--color-border)'
          }}
        >
          {/* Stepper — the fine adjustment, one rung of the ladder per click. */}
          <div className="px-2.5 pt-2 pb-2.5">
            <div
              className="text-10 font-mono pb-1.5"
              style={{ color: 'var(--color-foreground-tertiary)' }}
            >
              Interface zoom
            </div>
            <div className="flex items-center gap-2">
              <StepButton onClick={onZoomOut} disabled={!canZoomOut} label="Zoom out">
                <MdRemove size={15} />
              </StepButton>
              <div
                className="flex-1 text-center text-13 font-semibold tabular-nums"
                style={{ color: 'var(--color-foreground)' }}
                data-testid="zoom-readout"
              >
                {percent}
              </div>
              <StepButton onClick={onZoomIn} disabled={!canZoomIn} label="Zoom in">
                <MdAdd size={15} />
              </StepButton>
            </div>
          </div>

          {/* Presets — the coarse jump ± cannot reach in a reasonable number of clicks. */}
          <div
            className="border-t px-1.5 py-1.5 grid grid-cols-3 gap-1"
            style={{ borderColor: 'var(--color-border)' }}
          >
            {ZOOM_PRESETS.map((preset) => {
              const isActive = preset === level;
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onSelectLevel(preset)}
                  aria-pressed={isActive}
                  className="py-1 rounded-md text-11 tabular-nums transition-colors hover:bg-[var(--color-hover)]"
                  style={{
                    backgroundColor: isActive ? 'var(--color-selection)' : 'transparent',
                    color: isActive
                      ? 'var(--color-foreground)'
                      : 'var(--color-foreground-secondary)',
                    fontWeight: isActive ? 600 : 400
                  }}
                >
                  {formatZoom(preset)}
                </button>
              );
            })}
          </div>

          {/* Reset + the wheel hint, the two things a user cannot guess from the rest. */}
          <div className="border-t p-1.5" style={{ borderColor: 'var(--color-border)' }}>
            <button
              type="button"
              onClick={onReset}
              disabled={isDefault}
              className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-11 transition-colors enabled:hover:bg-[var(--color-hover)] disabled:opacity-40"
              style={{
                color: 'var(--color-foreground-secondary)',
                cursor: isDefault ? 'default' : 'pointer'
              }}
            >
              <MdRefresh size={13} />
              <span className="flex-1 text-left">Reset to 100%</span>
              {resetShortcut !== '' && (
                <span
                  className="text-10 font-mono"
                  style={{ color: 'var(--color-foreground-tertiary)' }}
                >
                  {resetShortcut}
                </span>
              )}
            </button>
            <p className="px-2 pt-1 text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
              {wheelHint}
            </p>
          </div>
        </div>
      )}
    </div>
  );
});
