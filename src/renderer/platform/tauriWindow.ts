/**
 * The one place the detached window reaches `@tauri-apps/api/window`, so tests have one module to
 * mock: under Vitest, separate dynamic imports in `detachedWindow.tsx` deterministically resolved
 * some to the mock and some to the real module. The import stays dynamic, keeping the Tauri window
 * API out of `detachedWindow`'s static boot closure (`scripts/checks/boot-budget.ts`).
 */
export async function currentWindow() {
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  return getCurrentWindow();
}
