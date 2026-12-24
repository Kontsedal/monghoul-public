/** The admin commands of the proxy: `db.adminCommand()` and the `db.admin()` handle, both guarded. */
import type { Db } from 'mongodb';
import { ESCAPES_THE_PROXY, refuseProxyEscape } from './dbProxyBoundary';
import {
  ADMIN_COMMAND_HELPERS,
  ADMIN_OPTIONS_INDEX,
  ADMIN_READ_METHODS,
  adminHelperCommand,
  issueCall
} from './dbProxyCalls';
import type { DbProxyContext } from './dbProxyContext';
import { sentForm } from './sentForm';
import { isReadOnlyCommand, type WriteGuard } from './writeGuard';

export function createAdminProxies({ db, options: proxyOptions, writeGuard, run }: DbProxyContext) {
  /**
   * An admin command, on the admin database where the proxy can open it: `Admin.command` takes no
   * signal (driver 7.9), and `Db.command` does. Without that database, Stop lets the call go.
   */
  const adminCommand = (
    command: unknown,
    options: unknown,
    reads = isReadOnlyCommand(command)
  ): unknown => {
    const adminDb = proxyOptions?.openSiblingDb?.('admin');
    if (adminDb) return issueCall(run, adminDb.command, adminDb, [command, options], 1, reads);
    const admin = db.admin();
    return issueCall(
      run,
      admin.command as (...a: unknown[]) => unknown,
      admin,
      [command, options],
      undefined,
      reads
    );
  };
  /**
   * A helper of the `db.admin()` handle other than `command`, so that Stop reaches it: a helper
   * that wraps `Admin.command` is sent as its command, one that reads a signal gets it, and Stop
   * lets go of the rest.
   */
  const adminHelper =
    (
      handle: object,
      name: string,
      method: (...a: unknown[]) => unknown,
      guard: WriteGuard | undefined
    ) =>
    (...args: unknown[]): unknown => {
      if (guard) {
        // One copy is judged and sent, so a getter cannot answer the two reads differently.
        if (name === 'validateCollection') args[1] = { ...(args[1] as object) };
        guard.assertCommand(adminHelperCommand(name, args) ?? { [name]: 1 });
      }
      const reads = ADMIN_READ_METHODS.has(name);
      const command = ADMIN_COMMAND_HELPERS[name];
      if (command) return adminCommand({ ...command }, args[0], reads);
      return issueCall(run, method, handle, args, ADMIN_OPTIONS_INDEX[name], reads);
    };

  /** The `db.admin()` of `target`, with its handle wrapped. */
  const adminOf = (target: Db) => {
    // `Admin` is a second `command` door, refused while this database is protected.
    return (...args: unknown[]) => {
      writeGuard?.assert('db.admin()');
      const admin = (target.admin as (...a: unknown[]) => object).apply(target, args);
      // Its `command` runs on the admin database, so it gets that database's guard.
      const adminGuard = writeGuard?.forDatabase('admin');
      return new Proxy(admin, {
        get(handle, key) {
          // `Admin.s.db` is the unwrapped `Db`.
          if (typeof key === 'string' && ESCAPES_THE_PROXY.has(key)) {
            refuseProxyEscape(`db.admin().${key}`);
          }
          const value = Reflect.get(handle, key, handle);
          if (typeof value !== 'function') return value;
          if (key !== 'command') {
            return adminHelper(
              handle,
              typeof key === 'string' ? key : '',
              value as (...v: unknown[]) => unknown,
              adminGuard
            );
          }
          return (commandDocument: unknown, options?: unknown) => {
            const sent = adminGuard ? sentForm(commandDocument, db, options) : commandDocument;
            adminGuard?.assertCommand(sent);
            return adminCommand(sent, options);
          };
        }
      });
    };
  };

  return { adminCommand, adminOf };
}
