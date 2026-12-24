import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  CHECKOUT_ROOT,
  freePort,
  newProfileFolder,
  PROFILE_PREFIX,
  parseActivePort,
  removeProfile,
  servesCheckout
} from '../storybookHarness';

/**
 * The Storybook harness's choices for a run that shares the machine: a debug port the browser
 * picks, read from its own profile folder; a profile folder of the run's own; and a Storybook
 * that is used only when it serves this checkout. No browser and no Storybook start here.
 */

const made: string[] = [];
afterEach(async () => {
  for (const folder of made.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function scratch(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'harness-test-'));
  made.push(folder);
  return folder;
}

/** A static file server over `root`, as Storybook's Vite dev server serves its checkout. */
function serveFolder(root: string) {
  return Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const file = Bun.file(join(root, new URL(request.url).pathname));
      return (await file.exists())
        ? new Response(file)
        : new Response('Not Found', { status: 404 });
    }
  });
}

describe('the debug port', () => {
  it('reads the port and the browser path from DevToolsActivePort', () => {
    expect(parseActivePort('53114\n/devtools/browser/0f6e-4b2a\n')).toEqual({
      port: 53114,
      path: '/devtools/browser/0f6e-4b2a'
    });
    expect(parseActivePort('53114\r\n/devtools/browser/abc')).toEqual({
      port: 53114,
      path: '/devtools/browser/abc'
    });
  });

  it('reads nothing from a file the browser has not finished, or from another text', () => {
    for (const text of [
      '',
      '53114',
      '53114\n',
      '0\n/devtools/browser/a',
      'x\n/devtools/browser/a'
    ]) {
      expect(parseActivePort(text)).toBeNull();
    }
    expect(parseActivePort('70000\n/devtools/browser/a')).toBeNull();
    expect(parseActivePort('9334\n/devtools/page/a')).toBeNull();
  });

  it('a free port is one nothing listens on, so a server can take it', async () => {
    const port = await freePort();
    expect(port).toBeGreaterThan(0);
    const server = createServer();
    await new Promise<void>((done, fail) => {
      server.once('error', fail);
      server.listen(port, '127.0.0.1', () => done());
    });
    await new Promise<void>((done) => server.close(() => done()));
  });
});

describe('the profile folder', () => {
  it('is new for every run, named after this process, and empty', async () => {
    const parent = await scratch();
    const first = await newProfileFolder(parent);
    const second = await newProfileFolder(parent);
    expect(first).not.toBe(second);
    for (const folder of [first, second]) {
      expect(basename(folder).startsWith(`${PROFILE_PREFIX}${process.pid}-`)).toBe(true);
      expect(await readdir(folder)).toEqual([]);
    }
  });

  it('is removed with what the browser wrote into it', async () => {
    const folder = await newProfileFolder(await scratch());
    await mkdir(join(folder, 'Default', 'Cache'), { recursive: true });
    await writeFile(join(folder, 'Default', 'Cache', 'data_0'), 'x');
    await writeFile(join(folder, 'DevToolsActivePort'), '1\n/devtools/browser/a');
    await removeProfile(folder);
    expect(existsSync(folder)).toBe(false);
  });
});

describe("the checkout's Storybook", () => {
  it('a server over this checkout answers the probe, and the probe file goes after', async () => {
    const root = await scratch();
    const server = serveFolder(root);
    try {
      expect(await servesCheckout(`http://127.0.0.1:${server.port}`, root)).toBe(true);
      expect(await readdir(join(root, 'out'))).toEqual([]);
    } finally {
      server.stop(true);
    }
  });

  it("another checkout's server, a static build or no server does not", async () => {
    const ours = await scratch();
    const theirs = await scratch();
    const server = serveFolder(theirs);
    try {
      expect(await servesCheckout(`http://127.0.0.1:${server.port}`, ours)).toBe(false);
      expect(await readdir(join(ours, 'out'))).toEqual([]);
    } finally {
      server.stop(true);
    }
    expect(await servesCheckout(`http://127.0.0.1:${await freePort()}`, ours)).toBe(false);
  });

  it('the checkout root is the folder that holds the harness', () => {
    expect(
      existsSync(join(CHECKOUT_ROOT, 'scripts', 'lib', 'browser', 'storybookHarness.ts'))
    ).toBe(true);
  });
});
