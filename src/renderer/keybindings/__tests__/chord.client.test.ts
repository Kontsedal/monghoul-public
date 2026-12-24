import {
  chordsEqual,
  chordToString,
  eventToChord,
  formatChord,
  formatChordTokens,
  isModifierOnly,
  normalizeKey,
  parseChord
} from '@renderer/keybindings/chord';
import { describe, expect, it } from 'vitest';

function kd(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent('keydown', init);
}

describe('normalizeKey', () => {
  it('uses code for physical keys (letters, digits, punctuation)', () => {
    expect(normalizeKey(kd({ code: 'KeyK', key: 'k' }))).toBe('KeyK');
    expect(normalizeKey(kd({ code: 'Digit1', key: '1' }))).toBe('Digit1');
    expect(normalizeKey(kd({ code: 'Equal', key: '=' }))).toBe('Equal');
  });

  it('uses key for named keys', () => {
    expect(normalizeKey(kd({ code: 'Enter', key: 'Enter' }))).toBe('Enter');
    expect(normalizeKey(kd({ code: 'Escape', key: 'Escape' }))).toBe('Escape');
    expect(normalizeKey(kd({ code: 'ArrowLeft', key: 'ArrowLeft' }))).toBe('ArrowLeft');
  });

  it('maps NumpadEnter to Enter so ⌘Enter works from the numpad', () => {
    expect(normalizeKey(kd({ code: 'NumpadEnter', key: 'Enter' }))).toBe('Enter');
  });

  it('normalizes space to "Space"', () => {
    expect(normalizeKey(kd({ code: 'Space', key: ' ' }))).toBe('Space');
  });
});

describe('eventToChord', () => {
  it('captures literal modifiers, not a folded mod', () => {
    expect(eventToChord(kd({ code: 'KeyK', key: 'k', metaKey: true }))).toEqual({
      meta: true,
      ctrl: false,
      shift: false,
      alt: false,
      key: 'KeyK'
    });
  });
});

describe('parseChord', () => {
  it('resolves mod to meta on mac and ctrl elsewhere', () => {
    expect(parseChord('mod+KeyK', true)).toMatchObject({ meta: true, ctrl: false, key: 'KeyK' });
    expect(parseChord('mod+KeyK', false)).toMatchObject({ meta: false, ctrl: true, key: 'KeyK' });
  });

  it('keeps literal ctrl distinct from meta on mac', () => {
    expect(parseChord('ctrl+Tab', true)).toMatchObject({ ctrl: true, meta: false, key: 'Tab' });
  });

  it('parses modifiers in any order', () => {
    expect(parseChord('mod+shift+KeyS', true)).toMatchObject({
      meta: true,
      shift: true,
      key: 'KeyS'
    });
  });
});

describe('chordsEqual', () => {
  it('is exact across modifiers — ⌘S ≠ ⌘⇧S', () => {
    expect(chordsEqual(parseChord('mod+KeyS', true), parseChord('mod+shift+KeyS', true))).toBe(
      false
    );
  });

  it('matches a captured event against its canonical string', () => {
    const evt = eventToChord(kd({ code: 'KeyW', key: 'w', metaKey: true }));
    expect(chordsEqual(evt, parseChord('mod+KeyW', true))).toBe(true);
  });

  it('disambiguates Ctrl+Tab from the mod-family per platform', () => {
    // Windows: ctrl IS the primary modifier, so ctrl+Tab and mod+Tab coincide…
    expect(chordsEqual(parseChord('ctrl+Tab', false), parseChord('mod+Tab', false))).toBe(true);
    // …but ctrl+Tab never collides with a mod+<letter> binding.
    expect(chordsEqual(parseChord('ctrl+Tab', false), parseChord('mod+KeyW', false))).toBe(false);
    // mac: ctrl is distinct from cmd.
    expect(chordsEqual(parseChord('ctrl+Tab', true), parseChord('mod+Tab', true))).toBe(false);
  });
});

describe('chordToString', () => {
  it('round-trips a mac chord (meta -> mod)', () => {
    const c = eventToChord(kd({ code: 'KeyD', key: 'd', metaKey: true, shiftKey: true }));
    expect(chordToString(c, true)).toBe('mod+shift+KeyD');
    expect(chordsEqual(parseChord(chordToString(c, true), true), c)).toBe(true);
  });

  it('preserves a literal ctrl chord on mac', () => {
    const c = eventToChord(kd({ code: 'Tab', key: 'Tab', ctrlKey: true }));
    expect(chordToString(c, true)).toBe('ctrl+Tab');
  });

  it('folds ctrl to mod on Windows', () => {
    const c = eventToChord(kd({ code: 'KeyW', key: 'w', ctrlKey: true }));
    expect(chordToString(c, false)).toBe('mod+KeyW');
  });
});

describe('formatChord / formatChordTokens', () => {
  it('uses Apple symbols on mac', () => {
    expect(formatChord('mod+KeyK', true)).toBe('⌘K');
    expect(formatChord('mod+shift+KeyS', true)).toBe('⇧⌘S');
    expect(formatChord('ctrl+Tab', true)).toBe('⌃⇥');
  });

  it('uses words joined with + on other platforms', () => {
    expect(formatChord('mod+KeyK', false)).toBe('Ctrl+K');
    expect(formatChord('mod+Equal', false)).toBe('Ctrl+=');
  });

  it('splits into individual chip tokens', () => {
    expect(formatChordTokens('mod+shift+KeyS', true)).toEqual(['⇧', '⌘', 'S']);
    expect(formatChordTokens('mod+Equal', false)).toEqual(['Ctrl', '=']);
  });
});

describe('isModifierOnly', () => {
  it('detects modifier-only keydowns', () => {
    expect(isModifierOnly(kd({ key: 'Shift', code: 'ShiftLeft' }))).toBe(true);
    expect(isModifierOnly(kd({ key: 'Meta', code: 'MetaLeft' }))).toBe(true);
    expect(isModifierOnly(kd({ key: 'k', code: 'KeyK' }))).toBe(false);
  });
});
