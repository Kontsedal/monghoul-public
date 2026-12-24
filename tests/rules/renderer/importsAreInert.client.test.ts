/**
 * Importing the logic layer does nothing. Every controller and query is a definition: a root
 * builds the controllers and runs the reads. A module that built a root, sent a request or opened
 * the event stream at import would act in every window that loads it, the detached ones included.
 */

import { isLogicFile } from '@tests/helpers/client/fileKind';
import { afterAll, describe, expect, it, vi } from 'vitest';

const created = vi.hoisted(() => ({ roots: 0 }));
vi.mock('@kontsedal/olas-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@kontsedal/olas-core')>();
  return {
    ...actual,
    createRoot: (...args: Parameters<typeof actual.createRoot>) => {
      created.roots++;
      return actual.createRoot(...args);
    }
  };
});

const requests = vi.fn(() => Promise.reject(new Error('no request at import')));
const streams = vi.fn();
vi.stubGlobal('fetch', requests);
vi.stubGlobal(
  'EventSource',
  class {
    constructor() {
      streams();
    }
  }
);

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('importing every logic module', () => {
  // Its own timeout: the case transforms every logic module on its first import, about 2 s alone
  // and over the 5 s default in the full coverage run. The imports run together: one after the
  // other, each waited for its own transform, and the case took over 30 s alone with a cold
  // transform cache, against 4.8 s together.
  it('builds no root, sends no request and opens no stream', { timeout: 30_000 }, async () => {
    // Every logic file: the folders that hold them, filtered by the file kind.
    // From the project root, so the globs hold wherever this file sits. No test is a logic file.
    const found = import.meta.glob([
      '/src/renderer/{platform,data,workspace,results,features}/**/*.ts',
      '/src/renderer/{app.controller,detached.controller,root}.ts',
      '!**/__tests__/**'
    ]);
    const modules = Object.fromEntries(
      Object.entries(found).filter(([path]) => isLogicFile(path.slice('/src/renderer/'.length)))
    );
    const paths = Object.keys(modules);
    expect(paths.length).toBeGreaterThan(100);

    await Promise.all(Object.values(modules).map((load) => load()));
    // A request scheduled at import on a timer counts too.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(created.roots).toBe(0);
    expect(requests).not.toHaveBeenCalled();
    expect(streams).not.toHaveBeenCalled();
  });
});
