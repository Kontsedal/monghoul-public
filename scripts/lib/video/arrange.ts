/**
 * The tRPC client a scene arranges the world with, before anything is recorded.
 *
 * ## The line this draws
 *
 * A scene has two halves and they must not be confused. **Arranging** is everything that has to be
 * true before the demonstration starts: a connection exists and is connected, the theme is the one
 * the site uses, tips are off, a tab is open on the right collection. **Acting** is the thing the
 * video is ABOUT, and it happens through the pointer and the keyboard, on camera.
 *
 * Arranging over tRPC is not a shortcut past the UI, it is the same split
 * `tests/clientIntegration/mongo.ts` already draws for the integration suite: seeding a world
 * through the app would make the seeding the thing under test. Here it would make it the thing on
 * film — forty seconds of a connection dialog before the query the video is for.
 *
 * The client is the app's own: the same links, the same `@shared/transformer`, the same bearer
 * token. So an arrange step that the app could not perform fails here too, and a scene cannot set
 * up a state the product cannot reach.
 */

import type { AppRouter } from '@shared/appRouter';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import { transformer } from '@shared/transformer';
import { createTRPCProxyClient, httpBatchLink } from '@trpc/client';

export type ArrangeClient = ReturnType<typeof createTRPCProxyClient<AppRouter>>;

/**
 * A vanilla client against a running sidecar.
 *
 * No subscription link, unlike `tests/clientIntegration/testTrpcClient.ts`: arranging is a series
 * of one-shot calls, and the app's own page — which is what gets recorded — opens the SSE stream
 * the moment it loads.
 */
export function createArrangeClient(port: number, token: string): ArrangeClient {
  return createTRPCProxyClient<AppRouter>({
    links: [
      httpBatchLink({
        transformer,
        url: `http://127.0.0.1:${port}/trpc`,
        headers: () => ({ Authorization: `Bearer ${token}` })
      })
    ]
  });
}

/** The demo MongoDB `bun run demo:up` seeds: ten databases of realistic data. */
export const DEMO_URI = 'mongodb://localhost:27099';

/**
 * The replica set from `docker/docker-compose.test.yml`, which the cluster monitor needs.
 *
 * A standalone `mongod` has no replication state at all, so a cluster-monitor recording against
 * the demo instance would be a tour of empty panels. Credentials are the compose file's own.
 */
export const REPLICA_URI = 'mongodb://repluser:replpass@localhost:27022/?directConnection=true';

/**
 * Nine of the ten databases `bun run demo:seed` writes: every one but `shop`.
 *
 * `shop` is the showcase film's own database, and the showcase passes its own list
 * (`scenes/showcase/workspace.ts`). Leaving it out here keeps every other scene's tree as it was.
 *
 * Named, rather than taken as "whatever is on 27099", because a development machine's demo
 * instance collects databases from other work. Those differ per machine, and on camera they read
 * as a product that cannot keep its own house tidy. Every scene passes these as an allow-list,
 * which is the app's own database filter doing exactly what it is for.
 */
export const DEMO_DATABASES = [
  'ecommerce',
  'company_hr',
  'analytics',
  'blog_cms',
  'iot_sensors',
  'geo_places',
  'gaming',
  'reference_data',
  'sandbox'
];

export type ConnectOptions = {
  name: string;
  uri: string;
  color?: string;
  /** Databases the tree may show. Anything else is filtered out — see `DEMO_DATABASES`. */
  databases?: string[];
  /**
   * Run a collection's query the moment its tab opens.
   *
   * A connection setting, not a harness trick, and it is most of what makes the hero work: a
   * double-click that lands on a populated table says the thing the video is for, where a
   * double-click that lands on an empty editor needs a second action before it says anything.
   */
  autoRunOnOpen?: boolean;
  /**
   * Refuse writes to the named databases and collections. `write-protection` needs it, and it is
   * arranged rather than performed for the usual reason: the setting lives on a tab of the
   * connection dialog, and the video is about what protection DOES, not about where it is set.
   */
  writeProtection?: {
    enabled: boolean;
    protectedDatabases?: string[];
    protectedCollections?: string[];
  };
};

/**
 * The catalog refreshes the app makes: a list listed on the server through
 * `providerCatalog.listChildren` with `refresh`, a collection's indexes through `describe`.
 */
export function listDatabases(trpc: ArrangeClient, connectionId: string) {
  return trpc.providerCatalog.listChildren.query({
    connectionId,
    parent: null,
    refresh: true,
    pageSize: 500
  });
}

export function listCollections(trpc: ArrangeClient, connectionId: string, dbName: string) {
  return trpc.providerCatalog.listChildren.query({
    connectionId,
    parent: { providerId: 'mongodb', version: 1, kind: 'database', database: dbName },
    refresh: true,
    pageSize: 500
  });
}

export function listIndexes(
  trpc: ArrangeClient,
  connectionId: string,
  dbName: string,
  collectionName: string
) {
  return trpc.providerCatalog.describe.query({
    connectionId,
    locator: {
      providerId: 'mongodb',
      version: 1,
      kind: 'collection',
      database: dbName,
      collection: collectionName
    },
    refresh: true
  });
}

/**
 * Add a connection and connect it — the two calls almost every scene starts with.
 *
 * `connect` is awaited rather than fired: a scene that starts recording while the tree is still
 * resolving opens on a spinner, and a spinner is the one thing no demo should lead with.
 */
export async function connectTo(trpc: ArrangeClient, options: ConnectOptions): Promise<string> {
  // The providerProfiles route takes the strict input; the modal's mapping builds it.
  const created = await trpc.providerProfiles.create.mutate({
    profile: toMongoProfileInput({
      name: options.name,
      uri: options.uri,
      ...(options.color ? { color: options.color } : {}),
      ...(options.databases
        ? { dbFilterMode: 'allow' as const, filteredDatabases: options.databases }
        : {}),
      ...(options.autoRunOnOpen ? { autoRunOnOpen: true } : {}),
      ...(options.writeProtection ? { writeProtection: options.writeProtection } : {})
    })
  });
  const id = created.id;
  await trpc.connectionTree.connect.mutate({ connectionId: id });
  return id;
}
