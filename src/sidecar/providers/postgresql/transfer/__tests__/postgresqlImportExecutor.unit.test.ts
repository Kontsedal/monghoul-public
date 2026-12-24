import {
  createPostgresqlImportExecutor,
  PostgresqlImportBatches
} from '@sidecar/providers/postgresql/transfer/postgresqlImportExecutor';
import { describeBatchRefusals, refusalDeps } from '@tests/helpers/app/batchRefusals';

/** PostgreSQL's executor of an Import into Table batch, before it writes. */

describeBatchRefusals({
  name: 'an Import into Table batch',
  providerId: 'postgresql',
  build(stored, holds) {
    const batches = new PostgresqlImportBatches();
    if (holds) {
      batches.put('b1', {
        database: 'shop',
        schema: 'sales',
        name: 'orders',
        text: 'INSERT INTO "sales"."orders" ("n") VALUES ($1)',
        statementClass: 'dml',
        body: { kind: 'rows', rows: [] } as never
      });
    }
    return createPostgresqlImportExecutor({ ...refusalDeps(stored), batches } as never) as never;
  },
  request: {
    version: 1,
    providerId: 'postgresql',
    kind: 'table-import-batch',
    database: 'shop',
    batchId: 'b1',
    digest: 'd1'
  },
  titles: { held: 'Import into sales.orders', gone: 'Import into a table' }
});
