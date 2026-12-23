// Bundle path for spawning worker threads.
// Set by app.ts at startup — points to the compiled Bun binary (production)
// or the source entry file (development).
let _bundlePath: string | null = null;

export function setBundlePath(path: string) {
  _bundlePath = path;
}

export function getBundlePath(): string {
  if (!_bundlePath) {
    throw new Error('Bundle path not set. Call setBundlePath() during app initialization.');
  }
  return _bundlePath;
}
