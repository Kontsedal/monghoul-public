import {
  ClickhouseImportBatches,
  createClickhouseImportExecutor
} from '@sidecar/providers/clickhouse/transfer/clickhouseImportExecutor';
import { describeBatchRefusals, refusalDeps } from '@tests/helpers/app/batchRefusals';

/** ClickHouse's executor of an Import into Table batch, before it writes. */

describeBatchRefusals({
  name: 'an Import into Table batch',
  providerId: 'clickhouse',
  build(stored, holds) {
    const batches = new ClickhouseImportBatches();
    if (holds) {
      batches.put('b1', {
        database: 'shop',
        name: 'events',
        text: 'INSERT INTO `shop`.`events` FORMAT TabSeparated',
        statementClass: 'dml',
        command: 'INSERT',
        body: new Uint8Array(),
        timeLimitMs: 30_000
      });
    }
    return createClickhouseImportExecutor({ ...refusalDeps(stored), batches } as never) as never;
  },
  request: {
    version: 1,
    providerId: 'clickhouse',
    kind: 'table-import-batch',
    database: 'shop',
    batchId: 'b1',
    digest: 'd1'
  },
  titles: { held: 'Import into shop.events', gone: 'Import into a table' }
});
