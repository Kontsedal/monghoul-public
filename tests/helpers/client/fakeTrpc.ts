/**
 * A tRPC client that answers everything and reaches no server.
 *
 * Real controllers subscribe to real queries at construction, so a unit test that wants one
 * controller still needs `deps.trpc` to be client-shaped. A Proxy answers every procedure path:
 * `query`/`mutate` with `undefined`, `subscribe` with a captured handler set. The integration
 * layer's counterpart is `clientIntegration/testTrpcClient.ts`, a real client against a real
 * sidecar.
 */
import type { TrpcClient } from '@renderer/platform/deps';

export interface CapturedSubscription {
  onData: ((event: unknown) => void) | null;
  onStarted: (() => void) | null;
  onError: ((err: unknown) => void) | null;
  subscribes: number;
  unsubscribes: number;
}

export interface FakeTrpc {
  client: TrpcClient;
  /** The handlers the subject passed to `…subscribe(...)`, plus the call counts. */
  subscription: CapturedSubscription;
  /** Push a raw SSE event at the subject, exactly as the sidecar's stream does. */
  push(type: string, payload?: unknown): void;
  /** Every `query` / `mutate` the subject made, in order. */
  calls: { path: string; kind: 'query' | 'mutate'; input: unknown }[];
  /**
   * Per-path canned answers for `query` / `mutate`. Default: `undefined`. A function answer is
   * called with the input and its result returned, so a case can hold a call open or reject it.
   */
  answers: Map<string, unknown>;
}

export function createFakeTrpc(): FakeTrpc {
  const fake: FakeTrpc = {
    client: null as unknown as TrpcClient,
    subscription: { onData: null, onStarted: null, onError: null, subscribes: 0, unsubscribes: 0 },
    push: (type, payload) => fake.subscription.onData?.({ type, payload }),
    calls: [],
    answers: new Map()
  };

  const makeProxy = (path: string): unknown =>
    new Proxy(() => {}, {
      get(_target, prop: string) {
        if (prop === 'query' || prop === 'mutate') {
          return async (input: unknown) => {
            fake.calls.push({ path, kind: prop, input });
            const answer = fake.answers.get(path);
            return typeof answer === 'function' ? await answer(input) : answer;
          };
        }
        if (prop === 'subscribe') {
          return (
            _input: unknown,
            opts: {
              onData?: (event: unknown) => void;
              onStarted?: () => void;
              onError?: (err: unknown) => void;
            }
          ) => {
            fake.subscription.onData = opts.onData ?? null;
            fake.subscription.onStarted = opts.onStarted ?? null;
            fake.subscription.onError = opts.onError ?? null;
            fake.subscription.subscribes += 1;
            return {
              unsubscribe: () => {
                fake.subscription.unsubscribes += 1;
              }
            };
          };
        }
        // `then` is asked for whenever something awaits the proxy by mistake —
        // answering `undefined` keeps it a plain object rather than a thenable.
        if (prop === 'then') return undefined;
        return makeProxy(path ? `${path}.${prop}` : prop);
      }
    });

  fake.client = makeProxy('') as TrpcClient;
  return fake;
}
