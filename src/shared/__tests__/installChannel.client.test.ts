import { INSTALL_CHANNEL_LABELS, isInstallChannel, isStoreChannel } from '@shared/installChannel';
import { describe, expect, it } from 'vitest';

describe('isInstallChannel', () => {
  it('takes every channel that has a label', () => {
    for (const channel of Object.keys(INSTALL_CHANNEL_LABELS)) {
      expect(isInstallChannel(channel)).toBe(true);
    }
  });

  it('takes the Mac App Store', () => {
    expect(isInstallChannel('macappstore')).toBe(true);
    expect(isInstallChannel('snap')).toBe(true);
  });

  it('refuses a value it does not know', () => {
    expect(isInstallChannel('winget')).toBe(false);
    expect(isInstallChannel(null)).toBe(false);
    expect(isInstallChannel(42)).toBe(false);
  });

  // `in` would take these, because every object inherits them.
  it('refuses a name inherited from Object', () => {
    expect(isInstallChannel('toString')).toBe(false);
    expect(isInstallChannel('constructor')).toBe(false);
  });
});

describe('isStoreChannel (2.1.0)', () => {
  it('is true for the two stores, which own their updates', () => {
    expect(isStoreChannel('msstore')).toBe(true);
    expect(isStoreChannel('macappstore')).toBe(true);
    expect(isStoreChannel('snap')).toBe(true);
  });

  it('is false for Flatpak, a system package and a website install', () => {
    expect(isStoreChannel('system')).toBe(false);
    expect(isStoreChannel('flatpak')).toBe(false);
    expect(isStoreChannel(null)).toBe(false);
  });
});
