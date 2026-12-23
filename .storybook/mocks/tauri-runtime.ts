/**
 * Stubs for the Tauri modules that reach the native bridge. In a browser, `listen()` would log an
 * uncaught `transformCallback` TypeError from the update check; harmless, but it fills the console
 * a person reads when something looks wrong. `unlisten` is a no-op for effect cleanups. The video
 * harness (`bun run video`) uses these too; the alias list is `scripts/lib/browser/tauriStubAliases.ts`.
 */

export async function listen(
  _event: string,
  _handler: (event: unknown) => void
): Promise<() => void> {
  return () => {};
}

export async function emit(_event: string, _payload?: unknown): Promise<void> {}

export async function once(
  _event: string,
  _handler: (event: unknown) => void
): Promise<() => void> {
  return () => {};
}

export async function relaunch(): Promise<void> {}

export async function exit(_code?: number): Promise<void> {}

export async function check(): Promise<null> {
  return null;
}
