import { createPostgresqlMutationExecutor } from '@sidecar/providers/postgresql/writes/postgresqlMutationExecutor';
import { describeBatchRefusals, refusalDeps } from '@tests/helpers/app/batchRefusals';

/** PostgreSQL's executor of a grid's row changes, before it writes. */

describeBatchRefusals({
  name: "a grid's row changes",
  providerId: 'postgresql',
  build(stored, holds) {
    return createPostgresqlMutationExecutor({
      ...refusalDeps(stored),
      mutations: {
        claimed: (id: string) =>
          holds && id === 'm1'
            ? {
                relation: { schema: 'sales', name: 'orders' },
                statements: [{ text: 'UPDATE ONLY "sales"."orders" SET "n" = $1' }]
              }
            : undefined,
        release: () => {}
      },
      snapshots: { end: () => {} },
      afterWrite: () => {},
      broadcast: () => {}
    } as never) as never;
  },
  request: {
    version: 1,
    providerId: 'postgresql',
    kind: 'row-changes',
    database: 'shop',
    mutationId: 'm1',
    digest: 'd1'
  },
  titles: { held: 'Apply 1 change to sales.orders', gone: 'Apply changes' }
});
