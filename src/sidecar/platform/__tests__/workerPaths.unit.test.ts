import { beforeEach, describe, expect, it } from 'bun:test';

describe('workerPaths', () => {
  let setBundlePath: (path: string) => void;
  let getBundlePath: () => string;

  beforeEach(async () => {
    // Use a cache-busting query param to get a fresh module each time
    const mod = await import(`@sidecar/platform/workerPaths?t=${Date.now()}-${Math.random()}`);
    setBundlePath = mod.setBundlePath;
    getBundlePath = mod.getBundlePath;
  });

  it('throws when getBundlePath is called before setBundlePath', () => {
    expect(() => getBundlePath()).toThrow('Bundle path not set');
  });

  it('returns the path after setBundlePath is called', () => {
    setBundlePath('/app/server');
    expect(getBundlePath()).toBe('/app/server');
  });

  it('allows overwriting the bundle path', () => {
    setBundlePath('/first');
    setBundlePath('/second');
    expect(getBundlePath()).toBe('/second');
  });
});
