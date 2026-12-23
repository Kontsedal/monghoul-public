/**
 * The apply of a prepared grid batch. Only `providerMutations.apply` builds it, after it claimed the batch; it is never a tab's request
 * and never comes from a client. `mutationId` is the preview's ID and `digest` the batch digest.
 */
export interface PostgresqlMutationRequest {
  version: 1;
  providerId: 'postgresql';
  kind: 'row-changes';
  database: string;
  mutationId: string;
  digest: string;
}

/**
 * One batch of an Import into Table: only the import's writer builds it, after
 * it stored the batch's statement and values under `batchId`; it holds no value. `digest` is the
 * batch's digest, its receipt's.
 */
export interface PostgresqlImportBatchRequest {
  version: 1;
  providerId: 'postgresql';
  kind: 'table-import-batch';
  database: string;
  batchId: string;
  digest: string;
}
