import type { ThemeConfig } from '@renderer/theme/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const outcome: { failure: unknown } = { failure: null };
vi.mock('@renderer/theme/resolver', () => ({
  applyThemeToDocument: () => outcome.failure
}));

const toasts: Array<{ message: string; options: unknown }> = [];
vi.mock('@renderer/platform/services', () => ({
  toastService: {
    error: (message: string, options: unknown) => {
      toasts.push({ message, options });
    }
  }
}));

const logged: string[] = [];
vi.mock('@renderer/utils/logger', () => ({
  logger: { error: (message: string) => logged.push(message) }
}));

import { applyThemeReported } from '@renderer/theme/reportedApply';

const theme = { id: 'mine', name: 'Mine' } as ThemeConfig;

beforeEach(() => {
  outcome.failure = null;
  toasts.length = 0;
  logged.length = 0;
});

describe('applyThemeReported', () => {
  it('says nothing when the theme was written', () => {
    applyThemeReported(theme);
    expect(toasts).toEqual([]);
    expect(logged).toEqual([]);
  });

  it('logs a failed write and shows it, under one key', () => {
    outcome.failure = new Error('no variables written');
    applyThemeReported(theme);
    expect(logged).toEqual(['Failed to apply theme']);
    expect(toasts).toEqual([
      {
        message: 'Failed to apply theme',
        options: { key: 'theme-apply-failed', detail: 'no variables written' }
      }
    ]);
  });
});
