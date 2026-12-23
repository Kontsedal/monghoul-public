import { startupFailureText } from '@renderer/features/startupFailure/startupFailure.helpers';
import { openDataFolder, type StartupFailure } from '@renderer/platform/bridge';
import { getDefaultTheme } from '@renderer/theme/defaults';
import { applyThemeToDocument } from '@renderer/theme/resolver';
import { createRoot } from 'react-dom/client';
import { StartupFailureView } from './startupFailure.view';

const LIGHT = '(prefers-color-scheme: light)';

/**
 * The app theme lives in the store, which this window cannot read, so the screen follows the
 * system setting with the built-in Monghoul Light or Monghoul Dark theme, and changes with it.
 */
function followSystemTheme(): void {
  const query = window.matchMedia?.(LIGHT);
  const apply = () =>
    applyThemeToDocument(getDefaultTheme(query?.matches ? 'monghoul-light' : 'monghoul-dark'));
  apply();
  query?.addEventListener?.('change', apply);
}

/**
 * Replace the boot screen with the startup failure screen. `main.tsx` loads
 * this module only when startup stopped, so none of it is on the boot path.
 */
export function showStartupFailure(container: HTMLElement, failure: StartupFailure): void {
  followSystemTheme();
  const inTauri = '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
  const onOpenFolder = () => {
    openDataFolder().catch((error: unknown) => {
      console.error('Could not open the data folder:', error);
    });
  };
  createRoot(container).render(
    <StartupFailureView
      text={startupFailureText(failure)}
      onOpenFolder={inTauri && failure.dataDir !== null ? onOpenFolder : undefined}
    />
  );
}
