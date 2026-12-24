/**
 * The apply of a prepared SQLite grid batch, as PostgreSQL's and
 * ClickHouse's. Only `providerMutations.apply` builds it, after it claimed the batch; it is never a
 * tab's request and never comes from a client. `mutationId` is the preview's ID and `digest` the
 * batch digest.
 */
export interface SqliteMutationRequest {
  version: 1;
  providerId: 'sqlite';
  kind: 'row-changes';
  database: string;
  mutationId: string;
  digest: string;
}

/**
 * One batch of a SQLite Import into Table, as ClickHouse's
 * (`clickhouseRequest.ts`): only the import's writer builds it, after it stored the batch's
 * statement and rows under `batchId`; it holds no value. `digest` is the batch's digest, its
 * receipt's.
 */
export interface SqliteImportBatchRequest {
  version: 1;
  providerId: 'sqlite';
  kind: 'table-import-batch';
  database: string;
  batchId: string;
  digest: string;
}
