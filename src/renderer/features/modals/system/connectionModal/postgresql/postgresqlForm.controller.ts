/**
 * The PostgreSQL connection form: the SQL
 * form's controller (`../sql/sqlForm.controller.ts`) with PostgreSQL's engine, its Paste URL
 * parser and its tree options. The connection modal's shell owns it while its Database type is
 * PostgreSQL.
 */

import type { PostgresqlUrlFields } from '@shared/providers/postgresql/postgresqlUrl';
import { parsePostgresqlUrl, postgresqlUrlOf } from '@shared/providers/postgresql/postgresqlUrl';
import { createSqlFormController } from '../sql/sqlForm.controller';
import { createSqlFormTree } from '../sql/sqlForm.tree';
import { POSTGRESQL_FORM } from './postgresqlForm.draft';

export const postgresqlFormController = createSqlFormController({
  engine: POSTGRESQL_FORM,
  parseUrl: parsePostgresqlUrl,
  urlSummary: (fields) => postgresqlUrlOf(fields as PostgresqlUrlFields),
  createTree: (ctx, connectionId, ownDatabase) =>
    createSqlFormTree(ctx, connectionId, 'postgresql', ownDatabase)
});
