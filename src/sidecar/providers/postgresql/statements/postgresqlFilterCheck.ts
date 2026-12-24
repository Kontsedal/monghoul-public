/**
 * PostgreSQL's reading of a table export's filter: the parser reads the whole statement, which
 * must be one SELECT with no set operation and no lock, so a filter cannot close the wrapper's
 * bracket and add a UNION. A text the parser cannot read is the server's to answer, before any
 * file.
 */
import type { BrowseLocator } from '@shared/providers/providerTab';
import { FILTER_SHAPE_TEXT, selectAllStatement } from '@shared/providers/sql/sqlTableStatements';
import { parsePostgresStatements } from './postgresqlParser';

type SelectBody = { op?: string; larg?: unknown; lockingClause?: unknown; whereClause?: unknown };

export async function postgresqlFilterProblem(
  locator: BrowseLocator,
  filter: string
): Promise<string | null> {
  const parsed = await parsePostgresStatements(selectAllStatement(locator, { filter }));
  if (!parsed.ok) return null;
  const [statement] = parsed.statements;
  const body = (statement?.stmt as { SelectStmt?: SelectBody } | undefined)?.SelectStmt;
  const plain =
    parsed.statements.length === 1 &&
    body !== undefined &&
    (body.op ?? 'SETOP_NONE') === 'SETOP_NONE' &&
    body.larg === undefined &&
    body.lockingClause === undefined &&
    body.whereClause !== undefined;
  return plain ? null : FILTER_SHAPE_TEXT;
}
