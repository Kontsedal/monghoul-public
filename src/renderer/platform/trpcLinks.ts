/**
 * The renderer's tRPC link chain, shared by the app (`client.ts`) and the client integration
 * harness. The abort link: tRPC wraps an aborted call's `AbortError` in a `TRPCClientError`, which
 * Olas would read as a failure (it checks `name`), and `httpBatchLink` aborts only when every call
 * of a batch aborts. So the link watches each call's own signal, rejects at once, and names the
 * rejection `AbortError` while keeping it a `TRPCClientError`.
 */
import type { AppRouter } from '@shared/appRouter';
import { transformer } from '@shared/transformer';
import {
  httpBatchLink,
  httpSubscriptionLink,
  splitLink,
  TRPCClientError,
  type TRPCLink
} from '@trpc/client';
import { observable } from '@trpc/server/observable';
import { EventSource, type FetchLike } from 'eventsource';

/**
 * An aborted call: a `TRPCClientError` named `AbortError`, which Olas's `isAbortError` reads. Not
 * a subclass, because `TRPCClientError` sets its own prototype in its constructor.
 */
export function trpcAbortError(cause: unknown): TRPCClientError<AppRouter> {
  const error = new TRPCClientError<AppRouter>('The call was aborted', {
    cause: cause instanceof Error ? cause : undefined
  });
  error.name = 'AbortError';
  return error;
}

/**
 * Rejects a call as `AbortError` the moment its own signal aborts. The listener is in place before
 * the call goes down the chain, so it answers first: an abort never reaches the caller through
 * `httpBatchLink`'s own rejection.
 */
function abortLink(): TRPCLink<AppRouter> {
  return () =>
    ({ op, next }) =>
      observable((observer) => {
        const signal = op.signal;
        const abort = () => observer.error(trpcAbortError(signal?.reason));
        if (signal?.aborted) {
          abort();
          return () => {};
        }
        signal?.addEventListener('abort', abort, { once: true });
        const subscription = next(op).subscribe({
          next: (value) => observer.next(value),
          error: (error) => observer.error(error),
          complete: () => observer.complete()
        });
        return () => {
          signal?.removeEventListener('abort', abort);
          subscription.unsubscribe();
        };
      });
}

/**
 * The event stream's fetch: the auth headers are added to the stream's own, so the token goes in
 * `Authorization` and never in the URL. `fetchImpl` is read at each call, so a test can stub it.
 */
function streamFetch(headers: () => Record<string, string>, fetchImpl?: FetchFunction): FetchLike {
  return (url, init) =>
    (fetchImpl ?? globalThis.fetch)(url, { ...init, headers: { ...init.headers, ...headers() } });
}

/**
 * The chain: subscriptions over the SSE link, every other call through the abort link and the
 * batch link. The SSE link reads the stream with the `eventsource` package, which runs on `fetch`
 * and so can send the `Authorization` header. The browser's own `EventSource` cannot, and the
 * sidecar refuses a token in the URL. The package reconnects after a dropped stream with
 * `Last-Event-ID`, and a 401 ends the subscription with an error and no retry.
 */
/** `fetch`, or a stand-in with its call signature, such as `bridgeFetch`. */
export type FetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function appLinks(options: {
  url: string;
  headers: () => Record<string, string>;
  fetch?: FetchFunction;
}): TRPCLink<AppRouter>[] {
  return [
    splitLink({
      condition: (op) => op.type === 'subscription',
      true: httpSubscriptionLink({
        url: options.url,
        transformer,
        EventSource,
        eventSourceOptions: () => ({ fetch: streamFetch(options.headers, options.fetch) })
      }),
      false: [
        abortLink(),
        httpBatchLink({
          transformer,
          url: options.url,
          headers: options.headers,
          ...(options.fetch ? { fetch: options.fetch } : {})
        })
      ]
    })
  ];
}
