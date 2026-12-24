/**
 * The step's key detail: the one fact a row shows after the step's name, such
 * as a join's condition or a sort's keys. It takes the place of the "What it does" column, whose
 * sentence stays in the step panel and in the row's tooltip. Each engine picks from the conditions
 * its model already holds (`planDetail.<engine>.ts`); no raw plan is read again. A group row has
 * no detail, and a step with no such field has none.
 */
import { clickhouseDetailOf } from './planDetail.clickhouse';
import { mongodbDetailOf } from './planDetail.mongodb';
import { postgresqlDetailOf } from './planDetail.postgresql';
import { sqliteDetailOf } from './planDetail.sqlite';
import type { PlanEngine, PlanNode } from './planModel';

/** A group row's id, as `planGroups.ts` writes it. */
const GROUP_PREFIX = 'group:';

/** The step's key detail in the engine's words, or undefined. */
export function planDetailOf(node: PlanNode, engine: PlanEngine): string | undefined {
  if (node.id.startsWith(GROUP_PREFIX)) return undefined;
  const text =
    engine === 'postgresql'
      ? postgresqlDetailOf(node)
      : engine === 'mongodb'
        ? mongodbDetailOf(node)
        : engine === 'sqlite'
          ? sqliteDetailOf(node)
          : clickhouseDetailOf(node);
  if (text === undefined || text.trim() === '') return undefined;
  // A detail the row already says, as SQLite's `USING INTEGER PRIMARY KEY (rowid=?)`, is not
  // said again.
  const said = `${node.access ?? ''} ${node.index ?? ''}`;
  return said.includes(text.trim()) ? undefined : text.trim();
}
