/**
 * The two reads from the internet that the window leaves to the sidecar, end to end: the release
 * notes after an update and a Markdown preview's remote image. A real sidecar from source reads a
 * loopback stand-in for GitHub's releases API, named by `MONGHOUL_RELEASES_API`, and the
 * renderer's own release-notes logic opens the note from its answer.
 *
 * Needs no fixture and no network: the image cases are refused before any request.
 */

import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type ReleaseNote, showPostUpdateNotes } from '@renderer/platform/releaseNotes';
import { createTestTrpcClient } from '@tests/clientIntegration/testTrpcClient';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Sidecar, startSidecar } from '../../scripts/lib/appSidecar';

const RELEASES = [
  { tag_name: 'v2.1.0', draft: false, body: 'Monghoul 2.1.0\n\nThe newest notes.' },
  { tag_name: 'v2.0.5', draft: true, body: 'A draft the app must not show.' },
  { tag_name: 'v2.0.1', draft: false, body: 'Monghoul 2.0.1\n\nThe older notes.' },
  { tag_name: 'v2.0.0', draft: false, body: 'Monghoul 2.0.0' }
];

let server: Server;
let sidecar: Sidecar;
const asked: IncomingHttpHeaders[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    asked.push(req.headers);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(RELEASES));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  sidecar = await startSidecar({
    env: { MONGHOUL_RELEASES_API: `http://127.0.0.1:${port}/releases` }
  });
}, 60_000);

afterAll(async () => {
  await sidecar?.stop();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

// A compiled sidecar bakes `NODE_ENV=production` and ignores `MONGHOUL_RELEASES_API`, so it would read
// the real GitHub. The stand-in serves only a sidecar run from source.
const COMPILED_SIDECAR = Boolean(process.env['MONGHOUL_SIDECAR_BINARY']);

describe.skipIf(COMPILED_SIDECAR)('the release notes after an update', () => {
  it('opens the notes the sidecar read, with no credential sent', async () => {
    const trpc = createTestTrpcClient(sidecar.url, sidecar.token);
    const opened: ReleaseNote[] = [];
    let recorded: string | null = null;

    await showPostUpdateNotes({
      getVersion: async () => '2.1.0',
      readLastSeen: async () => '2.0.0',
      recordSeen: async (version) => {
        recorded = version;
      },
      listReleases: (from) => trpc.system.releasesSince.query({ from }),
      open: async (note) => {
        opened.push(note);
      }
    });

    expect(opened).toHaveLength(1);
    expect(opened[0]?.content).toContain('The newest notes.');
    expect(opened[0]?.content).toContain('The older notes.');
    expect(opened[0]?.content).not.toContain('draft');
    expect(recorded).toBe('2.1.0');
    expect(asked.length).toBeGreaterThan(0);
    for (const headers of asked) {
      expect(headers.authorization).toBeUndefined();
      expect(headers.cookie).toBeUndefined();
      expect(headers['user-agent']).toBe('Monghoul');
    }
  });

  it('answers only the version and the body of each release', async () => {
    const trpc = createTestTrpcClient(sidecar.url, sidecar.token);
    const releases = await trpc.system.releasesSince.query({ from: '2.0.0' });
    expect(releases).toEqual([
      { version: '2.1.0', body: 'Monghoul 2.1.0\n\nThe newest notes.' },
      { version: '2.0.1', body: 'Monghoul 2.0.1\n\nThe older notes.' },
      { version: '2.0.0', body: 'Monghoul 2.0.0' }
    ]);
  });
});

describe('a remote image in a Markdown preview', () => {
  it('refuses an address that is not https, or not public, with a reason the preview shows', async () => {
    const trpc = createTestTrpcClient(sidecar.url, sidecar.token);
    const asks = [
      'http://example.com/a.png',
      'https://127.0.0.1/a.png',
      'https://10.255.255.1/a.png',
      `https://127.0.0.1:${(server.address() as AddressInfo).port}/releases`
    ];
    const answers = await Promise.all(asks.map((url) => trpc.system.remoteImage.mutate({ url })));
    expect(answers).toEqual([
      { error: 'Only https images are loaded.' },
      { error: expect.stringContaining('local or private address') },
      { error: expect.stringContaining('local or private address') },
      { error: expect.stringContaining('local or private address') }
    ]);
  });
});
