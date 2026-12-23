import {
  TLS_WEAKER_TEXT,
  tlsStrength,
  tlsWeakerText
} from '@renderer/features/modals/system/connectionModal/connectionModal.tlsWeaker';
import { describe, expect, it } from 'vitest';

/** The edit form's warning for a weaker TLS while a saved password stays saved. */
describe('tlsWeakerText', () => {
  const edit = { mode: 'edit' as const, passwordKept: true, savePassword: true, loopback: false };

  it('ranks off, TLS with no check and a checked certificate', () => {
    expect(tlsStrength('disable')).toBe(0);
    expect(tlsStrength('require')).toBe(1);
    expect(tlsStrength('verify-system', true)).toBe(1);
    expect(tlsStrength('verify-full')).toBe(2);
    expect(tlsStrength('verify-ca')).toBe(2);
  });

  it('warns only for an edit with a saved password that stays saved, to a weaker TLS', () => {
    expect(tlsWeakerText({ ...edit, before: 2, after: 0 })).toBe(TLS_WEAKER_TEXT);
    expect(tlsWeakerText({ ...edit, before: 2, after: 1 })).toBe(TLS_WEAKER_TEXT);
    expect(tlsWeakerText({ ...edit, before: 1, after: 1 })).toBeNull();
    expect(tlsWeakerText({ ...edit, before: 0, after: 2 })).toBeNull();
    expect(tlsWeakerText({ ...edit, savePassword: false, before: 2, after: 0 })).toBeNull();
    expect(tlsWeakerText({ ...edit, passwordKept: false, before: 2, after: 0 })).toBeNull();
    expect(tlsWeakerText({ ...edit, mode: 'add', before: 2, after: 0 })).toBeNull();
    // A host on this computer gets no warning, as it gets no plain-text warning.
    expect(tlsWeakerText({ ...edit, loopback: true, before: 2, after: 0 })).toBeNull();
  });
});
