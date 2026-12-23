/**
 * What the window shows when the boot fails. `main.tsx` calls it from its last
 * `catch`, so it imports nothing but the bridge's types and error class.
 *
 * - A `StartupFailedError` (the sidecar stopped, exited or did not start) gets the failure screen,
 *   with the reason, the data folder and the restore steps. Its module loads only now, so it
 *   costs the boot nothing.
 * - If that module cannot load, and for any other error, the plain screen below says something.
 */
import { StartupFailedError, type StartupFailure } from './platform/bridge';

type FailureScreen = {
  showStartupFailure(root: HTMLElement, failure: StartupFailure): void;
};

export async function showBootFailure(
  root: HTMLElement,
  err: unknown,
  load: () => Promise<FailureScreen> = () => import('@renderer/features/startupFailure')
): Promise<void> {
  if (!(err instanceof StartupFailedError)) {
    showPlainFailure(root, err as { message?: string } | undefined);
    return;
  }
  try {
    const { showStartupFailure } = await load();
    showStartupFailure(root, err.failure);
  } catch (loadError) {
    console.error('Failed to show the startup failure:', loadError);
    showPlainFailure(root, err);
  }
}

/**
 * The last screen: no module to load, no theme, only the error's message. The message goes in as
 * text, never as HTML: a store stop names tables and columns of the user's store file.
 */
function showPlainFailure(root: HTMLElement, err: { message?: string } | undefined): void {
  root.innerHTML = `<div style="
      position:fixed;inset:0;display:flex;align-items:center;justify-content:center;
      background:radial-gradient(ellipse at 50% 40%,#1a1726 0%,#110f1a 70%);
      font-family:'IBM Plex Sans Variable','IBM Plex Sans',system-ui,-apple-system,sans-serif;
    ">
      <div style="text-align:center;max-width:400px;padding:2rem">
        <div style="
          width:48px;height:48px;border-radius:12px;margin:0 auto 20px;
          background:rgba(239,68,68,0.1);display:flex;align-items:center;justify-content:center;
        ">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
        </div>
        <h2 style="margin:0 0 8px;font-size:16px;font-weight:600;color:#e1e4e8">
          Failed to connect to server
        </h2>
        <p data-failure-message style="margin:0;font-size:13px;color:rgba(255,255,255,0.4);line-height:1.5"></p>
      </div>
    </div>`;
  const message = root.querySelector('[data-failure-message]');
  if (message) message.textContent = err?.message || 'Unknown error';
}
