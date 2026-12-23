import { describe, expect, it } from 'bun:test';
import { splitNamespace } from '@shared/writeProtection';
import { assertKillAllowed } from '@sidecar/monitoring/killProtection';
import { rejection } from '@tests/helpers/rejection';

/** An admin database whose `currentOp` finds the given operations. */
const adminWith = (inprog: Array<{ ns?: unknown }>) => {
  const commands: Array<Record<string, unknown>> = [];
  return {
    commands,
    command: async (command: Record<string, unknown>) => {
      commands.push(command);
      return { inprog, ok: 1 };
    }
  };
};

const shopOnly = {
  name: 'Prod-EU',
  writeProtection: { enabled: true, protectedDatabases: ['shop'] }
};

describe('assertKillAllowed', () => {
  it("refuses a kill in protected scope, judged by the operation's own namespace", async () => {
    const admin = adminWith([{ ns: 'shop.orders' }]);
    const error = await rejection<{ code: string; message: string }>(
      assertKillAllowed(admin, shopOnly, 42, undefined)
    );
    expect(error.code).toBe('FORBIDDEN');
    expect(error.message).toBe(
      'Write protection blocked: kill operation on "shop.orders". Connection "Prod-EU" is write-protected.'
    );
    expect(admin.commands).toEqual([{ currentOp: true, $all: true, opid: 42 }]);
  });

  it('passes outside the scope, with the bypass, for an ended operation, and with no protection', async () => {
    await assertKillAllowed(adminWith([{ ns: 'logs.events' }]), shopOnly, 1, undefined);
    await assertKillAllowed(adminWith([{ ns: 'shop.orders' }]), shopOnly, 1, true);
    await assertKillAllowed(adminWith([]), shopOnly, 1, undefined);
    const unprotected = adminWith([{ ns: 'shop.orders' }]);
    await assertKillAllowed(unprotected, { name: 'Dev' }, 1, undefined);
    // No protection reads nothing more than before.
    expect(unprotected.commands).toEqual([]);
  });

  it('a connection protected as a whole refuses an operation with no namespace', async () => {
    const whole = { name: 'Prod', writeProtection: { enabled: true } };
    const error = await rejection<{ message: string }>(
      assertKillAllowed(adminWith([{}]), whole, 'shard-a:9', undefined)
    );
    expect(error.message).toContain('Write protection blocked');
  });
});

describe('splitNamespace', () => {
  it('splits at the first dot only', () => {
    expect(splitNamespace('shop.orders.archive')).toEqual({
      dbName: 'shop',
      collectionName: 'orders.archive'
    });
    expect(splitNamespace('shop')).toEqual({ dbName: 'shop' });
    expect(splitNamespace('shop.')).toEqual({ dbName: 'shop' });
    expect(splitNamespace('')).toEqual({ dbName: '' });
    // A command can act on any collection of its database.
    expect(splitNamespace('shop.$cmd')).toEqual({ dbName: 'shop' });
    expect(splitNamespace('admin.$cmd.aggregate')).toEqual({ dbName: 'admin' });
  });
});
