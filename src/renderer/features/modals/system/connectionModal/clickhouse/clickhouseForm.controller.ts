/**
 * The ClickHouse connection form: the SQL form's
 * controller (`../sql/sqlForm.controller.ts`) with ClickHouse's engine, its Paste URL parser and
 * its tree options (the database filter, the system databases hidden by default). The connection
 * modal's shell owns it while its Database type is ClickHouse.
 */
import { createSqlFormController } from '../sql/sqlForm.controller';
import { createSqlFormTree } from '../sql/sqlForm.tree';
import {
  CLICKHOUSE_FORM,
  clickhouseUrlSummary,
  parseClickhouseFormUrl
} from './clickhouseForm.engine';

export const clickhouseFormController = createSqlFormController({
  engine: CLICKHOUSE_FORM,
  parseUrl: parseClickhouseFormUrl,
  urlSummary: clickhouseUrlSummary,
  createTree: (ctx, connectionId, ownDatabase) =>
    createSqlFormTree(ctx, connectionId, 'clickhouse', ownDatabase)
});
