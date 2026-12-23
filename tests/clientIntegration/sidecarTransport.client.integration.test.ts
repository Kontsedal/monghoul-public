/**
 * The transport between the renderer and a real sidecar: the token goes in the `Authorization`
 * header on every call, the event stream included, and never in a URL.
 *
 * The sidecar refuses `?token=` on `/trpc`, so every other file in this suite proves that the
 * app's link (`trpcLinks.ts`) streams with the header: a push that arrives came that way. This
 * file pins the refusal itself, the 401 that must not loop, and the log.
 *
 * Needs no fixture: it boots sidecars of its own.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appLinks } from '@renderer/platform/trpcLinks';
import type { AppRouter } from '@shared/appRouter';
import { waitFor } from '@tests/clientIntegration/harness';
import { createTestTrpcClient } from '@tests/clientIntegration/testTrpcClient';
import { createTRPCProxyClient } from '@trpc/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Sidecar, startSidecar } from '../../scripts/lib/appSidecar';

let sidecar: Sidecar;

beforeAll(async () => {
  sidecar = await startSidecar();
});

afterAll(async () => {
  await sidecar?.stop();
});

/** A client over the app's links, with a fetch that records each URL it asks for. */
function recordingClient(authorization: string, urls: string[]) {
  const recording = ((input: string | URL | Request, init?: RequestInit) => {
    urls.push(String(input instanceof Request ? input.url : input));
    return fetch(input, init);
  }) as typeof fetch;
  return createTRPCProxyClient<AppRouter>({
    links: appLinks({
      url: sidecar.url,
      headers: () => ({ Authorization: authorization }),
      fetch: recording
    })
  });
}

describe('the token on the renderer endpoint', () => {
  it('is refused in the query and taken in the header', async () => {
    const call = `${sidecar.url}/system.getVersion?input={}`;

    const inQuery = await fetch(`${call}&token=${encodeURIComponent(sidecar.token)}`);
    const inHeader = await fetch(call, { headers: { Authorization: `Bearer ${sidecar.token}` } });

    expect([inQuery.status, inHeader.status]).toEqual([401, 200]);
  });
});

describe('the event stream', () => {
  it('connects with the header, and no URL it asks for holds the token', async () => {
    const urls: string[] = [];
    let started = false;

    const sub = recordingClient(`Bearer ${sidecar.token}`, urls).system.onTaskEvent.subscribe(
      undefined,
      {
        onStarted: () => {
          started = true;
        }
      }
    );
    await waitFor(() => started, { label: 'the stream started' });
    sub.unsubscribe();

    expect(urls.some((url) => url.includes('system.onTaskEvent'))).toBe(true);
    expect(urls.filter((url) => url.includes(sidecar.token) || url.includes('token='))).toEqual([]);
  });

  it('carries a push from the sidecar to the tree client', async () => {
    const trpc = createTestTrpcClient(sidecar.url, sidecar.token);
    const types: string[] = [];
    let started = false;
    const sub = trpc.system.onTaskEvent.subscribe(undefined, {
      onStarted: () => {
        started = true;
      },
      onData: (event) => types.push((event as { type: string }).type)
    });
    await waitFor(() => started, { label: 'the stream started' });

    // The stream sends a heartbeat every 9 s (`onTaskEvent` in `system.ts`).
    await waitFor(() => types.includes('heartbeat'), { label: 'a push', timeoutMs: 15_000 });
    sub.unsubscribe();

    expect(types).toContain('heartbeat');
  });

  it('ends with an error on a wrong token and asks once', async () => {
    const urls: string[] = [];
    const errors: unknown[] = [];

    recordingClient('Bearer wrong-token', urls).system.onTaskEvent.subscribe(undefined, {
      onError: (error) => errors.push(error)
    });
    await waitFor(() => errors.length === 1, { label: 'the error' });
    // Longer than the stream's 3 s reconnect delay.
    await new Promise((resolve) => setTimeout(resolve, 3_500));

    expect(urls.filter((url) => url.includes('system.onTaskEvent'))).toHaveLength(1);
  });
});

describe('the log', () => {
  it('never holds a token or the query of a request', async () => {
    const own = await startSidecar({ env: { LOG_LEVEL: 'debug' } });
    try {
      const base = `http://127.0.0.1:${own.port}`;
      const probes: Array<[string, RequestInit]> = [
        ['/trpc/system.getVersion?input={}&token=secret-probe', {}],
        [`/trpc/system.getVersion?input={}&token=${own.token}`, {}],
        [
          '/trpc/system.getVersion?token=secret-probe',
          { headers: { Origin: 'https://evil.test' } }
        ],
        [
          '/trpc/nope.nope?token=secret-probe',
          { headers: { Authorization: `Bearer ${own.token}` } }
        ],
        ['/trpc/system.onTaskEvent?token=secret-probe', {}],
        ['/elsewhere?token=secret-probe', {}],
        ['/host/dialog-grant?token=secret-probe', { method: 'POST', body: '{}' }]
      ];
      for (const [path, init] of probes) await (await fetch(`${base}${path}`, init)).text();
      await (own as Sidecar & { stopProcess(): Promise<void> }).stopProcess();

      const logFile = join(own.dataDir, 'logs', 'app.log');
      const lines = [
        ...own.stdout().split('\n'),
        ...own.stderr().split('\n'),
        ...(existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n') : [])
      ].filter((line) => !line.includes('"type":"SERVER_READY"'));

      expect(lines.length).toBeGreaterThan(1);
      expect(
        lines.filter(
          (line) =>
            line.includes('secret-probe') || line.includes(own.token) || line.includes('token=')
        )
      ).toEqual([]);
    } finally {
      await own.stop();
    }
  });
});
