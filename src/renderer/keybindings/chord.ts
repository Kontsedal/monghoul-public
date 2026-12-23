/**
 * Pure chord helpers — no React, fully unit-testable.
 *
 * See {@link Chord} in `types.ts` for the literal-modifier rationale.
 */
import { isMac } from '@renderer/utils/platform';
import type { Chord } from './types';

// Physical keys captured by `event.code` (layout-independent). Everything else
// (Enter, Tab, Escape, arrows, …) is captured by `event.key`.
// NumpadEnter is intentionally excluded so it falls through to `event.key` ('Enter'),
// keeping ⌘Enter shortcuts working from the numpad.
const PHYSICAL_CODE_RE =
  /^(Key[A-Z]|Digit[0-9]|Numpad(?:Add|Subtract|Multiply|Divide|Decimal|Equal|[0-9])|Equal|Minus|Bracket(?:Left|Right)|Semicolon|Quote|Backquote|Comma|Period|Slash|Backslash|IntlBackslash)$/;

/** Normalize a KeyboardEvent to a stable key token. */
export function normalizeKey(e: KeyboardEvent): string {
  if (PHYSICAL_CODE_RE.test(e.code)) return e.code;
  if (e.key === ' ' || e.code === 'Space') return 'Space';
  return e.key;
}

/** True when only modifier keys are held (no "real" key yet). */
export function isModifierOnly(e: KeyboardEvent): boolean {
  return (
    e.key === 'Meta' ||
    e.key === 'Control' ||
    e.key === 'Shift' ||
    e.key === 'Alt' ||
    e.key === 'AltGraph' ||
    e.key === 'OS' ||
    e.key === 'Dead'
  );
}

/** Build a chord from a live keyboard event (literal modifiers). */
export function eventToChord(e: KeyboardEvent): Chord {
  return {
    meta: e.metaKey,
    ctrl: e.ctrlKey,
    shift: e.shiftKey,
    alt: e.altKey,
    key: normalizeKey(e)
  };
}

/**
 * Parse a canonical chord string (`'mod+shift+KeyS'`, `'ctrl+Tab'`).
 * `mod` resolves to the platform-primary modifier; `ctrl`/`meta` stay literal.
 */
export function parseChord(str: string, mac: boolean = isMac()): Chord {
  const chord: Chord = { meta: false, ctrl: false, shift: false, alt: false, key: '' };
  for (const raw of str.split('+')) {
    const part = raw.trim();
    if (!part) continue;
    switch (part.toLowerCase()) {
      case 'mod':
        if (mac) chord.meta = true;
        else chord.ctrl = true;
        break;
      case 'meta':
      case 'cmd':
      case 'command':
        chord.meta = true;
        break;
      case 'ctrl':
      case 'control':
        chord.ctrl = true;
        break;
      case 'shift':
        chord.shift = true;
        break;
      case 'alt':
      case 'option':
      case 'opt':
        chord.alt = true;
        break;
      default:
        chord.key = part;
    }
  }
  return chord;
}

/** Exact comparison across all four modifiers and the key. Never fuzzy. */
export function chordsEqual(a: Chord, b: Chord): boolean {
  return (
    a.meta === b.meta &&
    a.ctrl === b.ctrl &&
    a.shift === b.shift &&
    a.alt === b.alt &&
    a.key === b.key
  );
}

/**
 * Canonical string for storage. The platform-primary modifier folds to `mod`;
 * the non-primary literal modifier is preserved. Overrides are stored per
 * install and read back on the same platform, so this round-trips cleanly.
 */
export function chordToString(chord: Chord, mac: boolean = isMac()): string {
  const parts: string[] = [];
  if (mac) {
    if (chord.meta) parts.push('mod');
    if (chord.ctrl) parts.push('ctrl');
  } else {
    if (chord.ctrl) parts.push('mod');
    if (chord.meta) parts.push('meta');
  }
  if (chord.alt) parts.push('alt');
  if (chord.shift) parts.push('shift');
  if (chord.key) parts.push(chord.key);
  return parts.join('+');
}

const NAMED_DISPLAY: Record<string, string> = {
  Enter: '⏎',
  Tab: '⇥',
  Escape: 'Esc',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Space: 'Space',
  Backspace: '⌫',
  Delete: 'Del',
  Equal: '=',
  Minus: '−',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  BracketLeft: '[',
  BracketRight: ']',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num −',
  NumpadMultiply: 'Num *',
  NumpadDivide: 'Num /',
  NumpadDecimal: 'Num .',
  NumpadEnter: 'Num ⏎',
  NumpadEqual: 'Num ='
};

function formatKeyToken(key: string): string {
  const named = NAMED_DISPLAY[key];
  if (named) return named;
  if (key.startsWith('Key')) return key.slice(3);
  if (key.startsWith('Digit')) return key.slice(5);
  if (key.startsWith('Numpad')) return `Num ${key.slice(6)}`;
  if (key.length === 1) return key.toUpperCase();
  return key;
}

/**
 * Display tokens for a chord, each rendered as its own `<kbd>`. macOS uses Apple
 * symbol order (`⌃⌥⇧⌘` then key); other platforms use `Ctrl`/`Alt`/`Shift`/key.
 */
export function formatChordTokens(input: Chord | string, mac: boolean = isMac()): string[] {
  const chord = typeof input === 'string' ? parseChord(input, mac) : input;
  const parts: string[] = [];
  if (mac) {
    if (chord.ctrl) parts.push('⌃');
    if (chord.alt) parts.push('⌥');
    if (chord.shift) parts.push('⇧');
    if (chord.meta) parts.push('⌘');
  } else {
    if (chord.ctrl) parts.push('Ctrl');
    if (chord.meta) parts.push('Win');
    if (chord.alt) parts.push('Alt');
    if (chord.shift) parts.push('Shift');
  }
  if (chord.key) parts.push(formatKeyToken(chord.key));
  return parts;
}

/** Human display for a chord or canonical string (joined tokens). */
export function formatChord(input: Chord | string, mac: boolean = isMac()): string {
  return formatChordTokens(input, mac).join(mac ? '' : '+');
}
