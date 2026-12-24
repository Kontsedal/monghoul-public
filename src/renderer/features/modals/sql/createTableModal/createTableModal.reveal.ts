/**
 * After Create Table: select the new table in the tree. The write's catalog event
 * marks the parent's list stale, and the tree's reveal reads the list again, so the row is there
 * when the reveal opens its path. When it is not, nothing more happens: the toast named the table.
 */
import type { AppDeps } from '@renderer/platform/deps';
import type { CreateTableDesign } from '@shared/providers/sql/tableDesign/tableDesign.types';

export function revealNewTable(
  deps: Pick<AppDeps, 'events'>,
  connectionId: string,
  design: CreateTableDesign
): void {
  const target = design.target;
  const label = design.name;
  if (target.providerId === 'postgresql') {
    deps.events.revealSqlObject.emit({
      connectionId,
      locator: {
        version: 1,
        providerId: 'postgresql',
        kind: 'table',
        database: target.database,
        schema: target.schema,
        name: design.name
      },
      label
    });
    return;
  }
  if (target.providerId === 'clickhouse') {
    deps.events.revealSqlObject.emit({
      connectionId,
      locator: {
        version: 1,
        providerId: 'clickhouse',
        kind: 'table',
        database: target.database,
        name: design.name
      },
      label
    });
    return;
  }
  deps.events.revealSqlObject.emit({
    connectionId,
    locator: { version: 1, providerId: 'sqlite', kind: 'table', name: design.name },
    label
  });
}
