/** The shell helpers a script's `db` has and the driver's `Db` lacks. */
import type { CollectionOptions, Db, Document } from 'mongodb';
import type { createAdminProxies } from './dbProxyAdmin';
import { DB_OPTIONS_INDEX, holdPending, issueCall } from './dbProxyCalls';
import type { createCollectionProxies } from './dbProxyCollection';
import type { DbProxyContext } from './dbProxyContext';
import { sentForm } from './sentForm';
import { isReadOnlyCommand } from './writeGuard';

/** Shell helpers added to `Db`; must match `NOT_A_SHORTHAND_COLLECTION` in `schemaTypes.ts`. */
export const SHELL_DB_HELPERS = new Set([
  'adminCommand',
  'getCollection',
  'getCollectionInfos',
  'getCollectionNames',
  'getName',
  'getSiblingDB',
  'runCommand',
  'version'
]);

/**
 * Answers a shell helper by its name, and `undefined` for any other name. `getSiblingDB` is the
 * proxy's own, since it wraps another database.
 */
export function createShellHelpers(
  { db, writeGuard, run }: DbProxyContext,
  parts: {
    openCollection: ReturnType<typeof createCollectionProxies>['openCollection'];
    adminCommand: ReturnType<typeof createAdminProxies>['adminCommand'];
    getSiblingDB: (name: string) => Db;
  }
) {
  const { openCollection, adminCommand, getSiblingDB } = parts;

  /** A `Db` read issued with the signal and held. */
  const dbRead = (method: string, args: unknown[]): unknown =>
    issueCall(
      run,
      (db as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!,
      db,
      args,
      DB_OPTIONS_INDEX[method],
      true
    );
  const listCollections = (filter: Document, options?: object): Promise<Document[]> =>
    (dbRead('listCollections', [filter, options]) as { toArray(): Promise<Document[]> }).toArray();
  const held = <T>(promise: Promise<T>): Promise<T> => {
    holdPending(run, promise);
    return promise;
  };

  return (prop: string): unknown => {
    switch (prop) {
      case 'getName':
        return () => db.databaseName;
      case 'getCollection':
        return (name: string, options?: CollectionOptions) => openCollection(name, options);
      case 'getCollectionNames':
        return () =>
          held(listCollections({}, { nameOnly: true }).then((all) => all.map((c) => c['name'])));
      case 'getCollectionInfos':
        return (filter?: Document) => held(listCollections(filter ?? {}));
      case 'version':
        // A fixed read command, so it needs no allowlist round-trip of its own.
        return () =>
          held(
            (dbRead('command', [{ buildInfo: 1 }]) as Promise<{ version: string }>).then(
              (info) => info.version
            )
          );
      case 'runCommand':
        return (commandDocument: Document) => {
          const sent = writeGuard ? (sentForm(commandDocument, db) as Document) : commandDocument;
          writeGuard?.assertCommand(sent);
          return issueCall(run, db.command, db, [sent], 1, isReadOnlyCommand(sent));
        };
      case 'adminCommand':
        return (commandDocument: Document) => {
          // Admin commands cross databases, so this database's scope cannot answer for them.
          writeGuard?.assert('db.adminCommand()');
          const sent = writeGuard ? (sentForm(commandDocument, db) as Document) : commandDocument;
          writeGuard?.forDatabase('admin').assertCommand(sent);
          return adminCommand(sent, undefined);
        };
      case 'getSiblingDB':
        return (name: string) => getSiblingDB(name);
      default:
        return undefined;
    }
  };
}
