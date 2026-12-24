import { toastService } from '@renderer/platform/services';
import { logger } from '@renderer/utils/logger';
import { applyThemeToDocument } from './resolver';
import type { ThemeConfig } from './types';

/** One key, so a colour drag that fails on every frame shows one toast. */
const APPLY_FAILED_KEY = 'theme-apply-failed';

/**
 * Writes a theme to the page and says so on screen when it could not. The page then shows the
 * built-in default, so without the toast the user sees their theme vanish with no reason.
 */
export function applyThemeReported(theme: ThemeConfig): void {
  const failure = applyThemeToDocument(theme);
  if (failure === null || failure === undefined) return;
  logger.error('Failed to apply theme', failure);
  toastService.error('Failed to apply theme', {
    key: APPLY_FAILED_KEY,
    detail: failure instanceof Error ? failure.message : String(failure)
  });
}
