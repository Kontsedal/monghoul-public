import { isAbortError } from '@kontsedal/olas-core';
import { appLinks } from '@renderer/platform/trpcLinks';
import type { AppRouter } from '@shared/appRouter';
import { createTRPCProxyClient, TRPCClientError } from '@trpc/client';
import { describe, expect, it } from 'vitest';

/**
 * The app's link chain over a stubbed fetch. Before the abort link, an aborted call rejected with a
 * `TRPCClientError` named `TRPCClientError`, so Olas's `isAbortError` read it as a failure, and an
 * aborted call batched with another stayed pending.
 */

/** A fetch that answers only by rejecting when its request is aborted. */
function hangingFetch(): typeof fetch {
  return ((_url: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(new DOMException('This operation was aborted', 'AbortError'))
      );
    })) as typeof fetch;
}

function client(fetchImpl: typeof fetch, headers: Record<string, string> = {}) {
  return createTRPCProxyClient<AppRouter>({
    links: appLinks({
      url: 'http://sidecar/trpc',
      headers: () => headers,
      fetch: fetchImpl
    })
  });
}

const settled = <T>(promise: Promise<T>) =>
  Promise.race([
    promise.then(
      (value) => ({ value }),
      (error: unknown) => ({ error })
    ),
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 100))
  ]);

describe('the abort link', () => {
  it('rejects an aborted call with an error Olas reads as an abort', async () => {
    const trpc = client(hangingFetch());
    const controller = new AbortController();
    const call = trpc.tab.get.query({ id: 't1' }, { signal: controller.signal });

    controller.abort();
    const outcome = await settled(call);

    expect(outcome).not.toBe('pending');
    const error = (outcome as { error: unknown }).error;
    expect(error).toBeInstanceOf(TRPCClientError);
    expect((error as Error).name).toBe('AbortError');
    expect(isAbortError(error)).toBe(true);
  });

  it('rejects an aborted call at once when another call shares its batch', async () => {
    const trpc = client(hangingFetch());
    const controller = new AbortController();
    const aborted = trpc.tab.get.query({ id: 't1' }, { signal: controller.signal });
    const other = trpc.tab.get.query({ id: 't2' });

    controller.abort();

    const outcome = await settled(aborted);
    expect(isAbortError((outcome as { error: unknown }).error)).toBe(true);
    expect(await settled(other)).toBe('pending');
  });

  it('rejects a call whose signal was aborted before it started', async () => {
    const trpc = client(hangingFetch());
    const controller = new AbortController();
    controller.abort();

    const outcome = await settled(trpc.tab.get.query({ id: 't1' }, { signal: controller.signal }));

    expect(isAbortError((outcome as { error: unknown }).error)).toBe(true);
  });

  it('sends no aborted call to the server, also in a batch with a live call', async () => {
    const bodies: string[] = [];
    const recording = ((url: unknown, init?: RequestInit) => {
      bodies.push(`${String(url)} ${String(init?.body ?? '')}`);
      return new Promise(() => {});
    }) as unknown as typeof fetch;
    const trpc = client(recording);
    const controller = new AbortController();
    controller.abort();

    const aborted = settled(trpc.tab.get.query({ id: 't1' }, { signal: controller.signal }));
    void trpc.tab.get.query({ id: 't2' });

    expect(isAbortError(((await aborted) as { error: unknown }).error)).toBe(true);
    // The batch goes out after its tick.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('t2');
    expect(bodies[0]).not.toContain('t1');
  });

  it('leaves a failure that is not an abort as it was', async () => {
    const failing = (() =>
      Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch;

    const outcome = await settled(client(failing).tab.get.query({ id: 't1' }));

    const error = (outcome as { error: unknown }).error;
    expect(error).toBeInstanceOf(TRPCClientError);
    expect(isAbortError(error)).toBe(false);
    expect((error as Error).message).toContain('Failed to fetch');
  });
});

/**
 * The subscription link over a stubbed fetch. The event stream used to be the browser's
 * `EventSource`, which cannot set a header, so the token rode in the URL. It now goes through the
 * same fetch as every other call, with the `Authorization` header.
 */
interface SeenRequest {
  url: string;
  headers: Headers;
  signal: AbortSignal | undefined;
}

/** An event-stream answer that sends `chunks` and then closes, or stays open. */
function eventStream(chunks: string[], { close }: { close: boolean }): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      if (close) controller.close();
    }
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

/** A fetch that records each request and answers with the next of `answers`, the last forever. */
function streamFetch(answers: Array<() => Response>, seen: SeenRequest[]): typeof fetch {
  return ((url: unknown, init?: RequestInit) => {
    seen.push({
      url: String(url),
      headers: new Headers(init?.headers),
      signal: init?.signal ?? undefined
    });
    const answer = answers[Math.min(seen.length - 1, answers.length - 1)];
    return Promise.resolve(answer?.() ?? new Response(null, { status: 500 }));
  }) as typeof fetch;
}

async function until(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`${label} did not hold within 2s`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const AUTH = { Authorization: 'Bearer test-token' };
const CONNECTED = 'event: connected\ndata: {}\n\n';

describe('the subscription link', () => {
  it('opens the stream with the Authorization header and no token in the URL', async () => {
    const seen: SeenRequest[] = [];
    const fetchImpl = streamFetch(
      [() => eventStream([CONNECTED, 'data: {"type":"hello"}\n\n'], { close: false })],
      seen
    );
    const got: unknown[] = [];

    const sub = client(fetchImpl, AUTH).system.onTaskEvent.subscribe(undefined, {
      onData: (event) => got.push(event)
    });
    await until(() => got.length === 1, 'the first event');
    sub.unsubscribe();

    expect(got).toEqual([{ type: 'hello' }]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toContain('http://sidecar/trpc/system.onTaskEvent');
    expect(seen[0]?.url).not.toContain('token');
    expect(seen[0]?.headers.get('authorization')).toBe('Bearer test-token');
  });

  it('reads an event split across chunks, with CRLF line ends and a comment', async () => {
    const seen: SeenRequest[] = [];
    const chunks = [CONNECTED, ': keep-alive\r\n\r\nda', 'ta: {"type":', '"split"}\r', '\n\r\n'];
    const fetchImpl = streamFetch([() => eventStream(chunks, { close: false })], seen);
    const got: unknown[] = [];

    const sub = client(fetchImpl, AUTH).system.onTaskEvent.subscribe(undefined, {
      onData: (event) => got.push(event)
    });
    await until(() => got.length === 1, 'the split event');
    sub.unsubscribe();

    expect(got).toEqual([{ type: 'split' }]);
  });

  it('ends with an error on a 401 and does not ask again', async () => {
    const seen: SeenRequest[] = [];
    const fetchImpl = streamFetch(
      [() => new Response('{"error":"Unauthorized"}', { status: 401 })],
      seen
    );
    const errors: unknown[] = [];

    client(fetchImpl, AUTH).system.onTaskEvent.subscribe(undefined, {
      onError: (error) => errors.push(error)
    });
    await until(() => errors.length === 1, 'the error');
    // Longer than any reconnect delay the stream could use.
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(errors[0]).toBeInstanceOf(TRPCClientError);
    expect(seen).toHaveLength(1);
  });

  it('aborts the stream request when the caller unsubscribes', async () => {
    const seen: SeenRequest[] = [];
    const fetchImpl = streamFetch([() => eventStream([CONNECTED], { close: false })], seen);
    let started = false;

    const sub = client(fetchImpl, AUTH).system.onTaskEvent.subscribe(undefined, {
      onStarted: () => {
        started = true;
      }
    });
    await until(() => started, 'the start');
    expect(seen[0]?.signal?.aborted).toBe(false);
    sub.unsubscribe();

    expect(seen[0]?.signal?.aborted).toBe(true);
  });

  it('reconnects when the stream ends, with the header and the last event id', async () => {
    const seen: SeenRequest[] = [];
    const fetchImpl = streamFetch(
      [
        () =>
          eventStream(['retry: 10\n\n', CONNECTED, 'id: e1\ndata: {"type":"first"}\n\n'], {
            close: true
          }),
        () => eventStream([CONNECTED, 'data: {"type":"second"}\n\n'], { close: false })
      ],
      seen
    );
    const got: unknown[] = [];

    const sub = client(fetchImpl, AUTH).system.onTaskEvent.subscribe(undefined, {
      onData: (event) => got.push(event)
    });
    await until(() => got.some((event) => (event as { type?: string }).type === 'second'), 'b');
    sub.unsubscribe();

    expect(seen).toHaveLength(2);
    for (const request of seen) {
      expect(request.url).not.toContain('token');
      expect(request.headers.get('authorization')).toBe('Bearer test-token');
    }
    expect(seen[1]?.headers.get('last-event-id')).toBe('e1');
  });
});
