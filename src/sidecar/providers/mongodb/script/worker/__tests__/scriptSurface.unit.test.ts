import { describe, expect, it } from 'bun:test';
import {
  ADMIN_METHODS,
  COLLECTION_METHODS,
  CURSOR_CALLS,
  CURSOR_CHAIN_METHODS,
  DB_DRIVER_METHODS
} from '@sidecar/providers/mongodb/script/worker/scriptSurface';
import { AbstractCursor, Admin, AggregationCursor, Collection, Db, FindCursor } from 'mongodb';

/**
 * The script API's lists are written out, so the script's worker never loads the driver. Each name
 * must stay a method of the driver class it stands for, or a script call would fail in a way no
 * other test shows after a driver upgrade.
 */

const methodOf = (classes: Array<{ prototype: object }>, name: string) =>
  classes.some(({ prototype }) => {
    for (let proto: object | null = prototype; proto; proto = Object.getPrototypeOf(proto)) {
      if (typeof Object.getOwnPropertyDescriptor(proto, name)?.value === 'function') return true;
    }
    return false;
  });

describe('the script surface names driver methods only', () => {
  for (const [list, classes, names] of [
    ['collection', [Collection], COLLECTION_METHODS],
    ['database', [Db], DB_DRIVER_METHODS],
    ['admin', [Admin], ADMIN_METHODS],
    [
      'cursor',
      [AbstractCursor, FindCursor, AggregationCursor],
      new Set([...CURSOR_CALLS, ...CURSOR_CHAIN_METHODS])
    ]
  ] as const) {
    it(`every ${list} name is a method of the driver`, () => {
      const missing = [...names].filter((name) => !methodOf([...classes], name));
      expect({ list, missing }).toEqual({ list, missing: [] });
    });
  }
});
