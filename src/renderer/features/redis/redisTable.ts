/**
 * One table of a Redis value in the key inspector:
 * the result grid's own controller over a payload, with the copy menus, and for the key's own table
 * the row edits in its cell and row menus. No tab record and no
 * run stand behind it, so nothing is saved (widths, pins, sort and page are this window's) and the
 * grid has no rerun, Load more or Refresh of its own; the inspector's Load more reads the next
 * page. A new key starts the grid on its first page.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { GridEdit } from '@renderer/features/sqlQuery/edit/providerQuery.gridEdit';
import {
  createProviderGrid,
  type ProviderGrid
} from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import type { GridMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import {
  createTabularMenus,
  type TabularMenuExtras
} from '@renderer/features/sqlQuery/menus/providerTabular.menus';
import type { ColumnLookOf } from '@renderer/workspace/providers/sql/sqlColumnLook';
import type { TabularPayload } from '@shared/providers/tabular';
import type { FieldTtlRead } from './inspector/redisInspector.value';
import { redisValueLook } from './redisColumnLook';

export interface RedisTable {
  grid: ProviderGrid;
  menus: GridMenus;
  payload: ReadSignal<TabularPayload | null>;
  /** The table's key: the grid's targets and its first page follow it. */
  resultKey: ReadSignal<string | null>;
  /** The cell editor of the key's own table; the other tables have none. */
  edit?: GridEdit;
  /** The cells' look: a hash row's TTL cell takes its own row's read. */
  look: ReadSignal<ColumnLookOf>;
}

export function createRedisTable(
  ctx: Ctx,
  inputs: {
    tabId: string;
    payload: ReadSignal<TabularPayload | null>;
    resultKey: ReadSignal<string | null>;
    /** The row edits of the key's own table in its cell and row menus. */
    extras?: TabularMenuExtras;
    /** A hash's field TTL read of each row, in the payload's row order. */
    fieldTtlReads?: ReadSignal<readonly FieldTtlRead[] | undefined>;
  }
): RedisTable {
  const { resultKey } = inputs;
  // The header shows no type: a Redis value's columns have none, and the reply kind the sidecar
  // keeps in `typeName` (`bulk`, `integer`) means nothing to a user.
  const payload = computed(() => {
    const table = inputs.payload.value;
    return table
      ? { ...table, columns: table.columns.map((column) => ({ ...column, typeName: '' })) }
      : null;
  });
  const grid = createProviderGrid(ctx, {
    tabId: inputs.tabId,
    record: signal(undefined),
    result: signal(null),
    tabular: { payload, resultKey },
    previous: signal(false)
  });
  const menus = createTabularMenus(ctx, {
    payload,
    resultKey,
    grid,
    ...(inputs.extras ? { extras: inputs.extras } : {})
  });
  const look = computed(() => redisValueLook(inputs.fieldTtlReads?.value));
  return { grid, menus, payload, resultKey, look };
}
