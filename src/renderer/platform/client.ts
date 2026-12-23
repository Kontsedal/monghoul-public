import { bridgeFetch, getAuthHeaders, getTrpcUrl } from '@renderer/platform/bridge';
import type { AppRouter } from '@shared/appRouter';
import { createTRPCProxyClient } from '@trpc/client';
import { appLinks } from './trpcLinks';

// Lazily-initialized tRPC client.
// The proxy defers real client creation until first use, which ensures
// initBridge() has completed and getTrpcUrl() returns a valid URL.
let _client: ReturnType<typeof createTRPCProxyClient<AppRouter>> | null = null;

function getClient() {
  if (!_client) {
    // One chain for every call, the event stream included: the token goes in the
    // `Authorization` header (`trpcLinks.ts`), never in a URL. `bridgeFetch` sends nothing after
    // the sidecar stopped, so no call or retry reaches the old port.
    _client = createTRPCProxyClient<AppRouter>({
      links: appLinks({ url: getTrpcUrl(), headers: () => getAuthHeaders(), fetch: bridgeFetch })
    });
  }
  return _client;
}

// Vanilla tRPC client, for use outside of React components. Access is proxied so the client is
// built on first use.
export const trpcClient: ReturnType<typeof createTRPCProxyClient<AppRouter>> = new Proxy(
  {} as ReturnType<typeof createTRPCProxyClient<AppRouter>>,
  {
    get(_, prop) {
      return getClient()[prop as keyof ReturnType<typeof getClient>];
    }
  }
);
