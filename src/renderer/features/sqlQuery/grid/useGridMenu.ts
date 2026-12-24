import type { ResultTarget } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import {
  referenceMenuSection,
  useReferenceMenu
} from '@renderer/results/components/references/referenceLinks';
import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { OpenMenu } from './providerResultGrid.helpers';
import type { useGridColumns } from './useGridColumns';
import type { GridSignals } from './useGridSignals';

/**
 * The SQL grid's one context menu: which target it is open on and where, the header's opener,
 * and the reference row a key cell adds (Show, Confirm or Add, as on a MongoDB cell). A new result
 * closes it, because its rows may now hold other values.
 */
export function useGridMenu(args: {
  operationId: string;
  signals: Pick<GridSignals, 'rows' | 'keyValueOf'>;
  ordinalById: ReturnType<typeof useGridColumns>['ordinalById'];
}) {
  const { operationId, signals, ordinalById } = args;
  const { rows, keyValueOf } = signals;
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `operationId` is the TRIGGER; the body does not read it.
  useEffect(() => {
    setMenu(null);
  }, [operationId]);

  const referenceMenu = useReferenceMenu(menu?.position ?? null);
  const referenceSections = useMemo(() => {
    const target = menu?.target;
    if (target?.kind !== 'cell' || target.rowIndex === undefined || !target.columnId) return [];
    const row = rows[target.rowIndex];
    const cellOf = (key: string) => {
      const ordinal = ordinalById.get(key);
      return ordinal === undefined ? undefined : row?.[ordinal];
    };
    const own = cellOf(target.columnId);
    const value = keyValueOf(target.columnId, cellOf) ?? (typeof own === 'string' ? own : null);
    const section = referenceMenuSection(target.columnId, value, referenceMenu);
    return section ? [section] : [];
  }, [menu, rows, ordinalById, keyValueOf, referenceMenu]);

  const openMenu = useCallback((target: ResultTarget, e: React.MouseEvent) => {
    e.preventDefault();
    setMenu({ target, position: { x: e.clientX, y: e.clientY } });
  }, []);
  const headerMenu = useMemo(
    () => ({
      open: (e: React.MouseEvent, data: { column: string }) =>
        openMenu({ kind: 'header', operationId, columnId: data.column }, e)
    }),
    [openMenu, operationId]
  );

  return {
    menu,
    setMenu,
    referenceSections,
    openMenu,
    headerMenu
  };
}
