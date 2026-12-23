/**
 * The editor's floating Format button (MongoDB's editor and SQL drafts): a small wand in the top
 * right, always visible. It floats over the code in `EDITOR_TOP_PADDING_PX`, clear of the 8 px
 * scrollbar, costing no line. It formats on click or Enter or Space; `mouseDown` only prevents
 * default, so the editor keeps focus. Opacity: 70 % idle (about 3.4:1 on the dark editor), 85 %
 * while the editor has focus, 100 % on hover, 40 % with the wait cursor while formatting.
 */
import { formatChord } from '@renderer/keybindings/chord';
import { COMMAND_MAP } from '@renderer/keybindings/commands';
import type React from 'react';
import { useId } from 'react';
import { MdAutoFixHigh } from 'react-icons/md';

/** The title and the description of the off button: it says why the button is off. */
export const FORMATTING_TEXT = 'Formatting…';

export const FORMAT_HINT = `Format code (${formatChord(COMMAND_MAP['editor.format'].defaultKeys[0] ?? 'mod+KeyS')})`;

/** The button's top and size. */
const BUTTON_TOP_PX = 4;
const BUTTON_SIZE_PX = 24;
/** The space both editors keep above line 1: a margin, not a row for the button. */
export const EDITOR_TOP_PADDING_PX = 8;
/**
 * The button's distance from the editor's right edge: it ends where the 8 px vertical scrollbar
 * begins, so its icon centres 20 px from the edge, on one line with the toolbar's last button and
 * the tab strip's Add tab.
 */
export const FORMAT_BUTTON_RIGHT_PX = 8;
/** Where a badge left of the button ends: the button and an 8 px gap (MongoDB's IntelliSense). */
export const FORMAT_BUTTON_CLEAR_RIGHT_PX = FORMAT_BUTTON_RIGHT_PX + BUTTON_SIZE_PX + 8;

export function FormatButton({
  busy,
  focused,
  onFormat
}: {
  /** A format runs: the button is off and shows the wait cursor. */
  busy: boolean;
  /** The editor has the focus: the button is brighter. */
  focused: boolean;
  onFormat: () => void;
}): React.JSX.Element {
  const busyId = `${useId()}-busy`;
  return (
    <>
      <button
        type="button"
        // The name stays the command. While a format runs the title says why the button is off, and
        // a screen reader gets the same words as the description.
        title={busy ? FORMATTING_TEXT : FORMAT_HINT}
        aria-label={FORMAT_HINT}
        aria-describedby={busy ? busyId : undefined}
        // The editor keeps its focus; the format runs on the click.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onFormat()}
        disabled={busy}
        data-focused={focused ? 'true' : 'false'}
        style={{
          position: 'absolute',
          top: BUTTON_TOP_PX,
          right: FORMAT_BUTTON_RIGHT_PX,
          zIndex: 10,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: BUTTON_SIZE_PX,
          height: BUTTON_SIZE_PX,
          padding: 0,
          borderRadius: 4,
          border: '1px solid var(--color-border-control)',
          backgroundColor: 'var(--color-background-secondary)',
          color: 'var(--color-foreground-secondary)',
          cursor: busy ? 'wait' : 'pointer',
          transition: 'opacity 0.15s'
        }}
        // `enabled:` keeps hover and keyboard focus off a running format: the button carries
        // `disabled={busy}`, so the variants read the same state.
        className={`${focused ? 'opacity-85' : 'opacity-70'} disabled:opacity-40 enabled:hover:opacity-100 enabled:focus-visible:opacity-100`}
      >
        <MdAutoFixHigh size={14} />
      </button>
      {busy ? (
        <span id={busyId} className="sr-only">
          {FORMATTING_TEXT}
        </span>
      ) : null}
    </>
  );
}
