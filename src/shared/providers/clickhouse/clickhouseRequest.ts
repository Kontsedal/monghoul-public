/**
 * The apply of a prepared ClickHouse grid batch, as PostgreSQL's
 * (`PostgresqlMutationRequest`): only `providerMutations.apply` builds it, after it claimed the
 * batch; it is never a tab's request and never comes from a client. `mutationId` is the preview's
 * ID and `digest` the batch digest.
 */
export interface ClickhouseMutationRequest {
  version: 1;
  providerId: 'clickhouse';
  kind: 'row-changes';
  database: string;
  mutationId: string;
  digest: string;
}

/**
 * One batch of a ClickHouse Import into Table, as PostgreSQL's
 * (`postgresqlRequest.ts`): only the import's writer builds it, after it stored the batch's
 * statement and body under `batchId`; it holds no value. `digest` is the batch's digest, its
 * receipt's. A Clear table, then insert has a second request for its TRUNCATE.
 */
export interface ClickhouseImportBatchRequest {
  version: 1;
  providerId: 'clickhouse';
  kind: 'table-import-batch';
  database: string;
  batchId: string;
  digest: string;
}
