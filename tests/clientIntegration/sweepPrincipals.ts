import type { MongoClient } from 'mongodb';

/**
 * Drops the Mongo users and roles this repo's integration suites leave behind.
 *
 * ## Why this has to exist
 *
 * Users and roles live in `admin.system.users` / `admin.system.roles`, and `dropDatabase()` does
 * not touch either, so a principal outlives the fixture database it was scoped to, forever. Every
 * suite here names its principals `<prefix>_<6-digit run stamp>`, which makes each run
 * *idempotent* but not *clean*: the names never collide, so nothing is ever overwritten, and the
 * pile only grows.
 *
 * It is not a theoretical pile. Over a few dozen leaked users, `usersInfo: {forAllDBs: true}`
 * (issued by `listUsers({forAllDBs})`, `getRoleMembers` and the last-admin guard on every
 * `dropUser`) returns a response big enough to crash the Bun runner, which then leaks more, and a
 * shared container collects hundreds of them.
 *
 * ## Sweep on the way IN as well as out
 *
 * The `afterAll` half only helps a run that finishes. A run killed by a failing assertion, a
 * timeout or Ctrl-C is exactly the run that leaks, so the entry sweep is the half that makes a
 * suite self-healing rather than merely tidy.
 *
 * ## Why by prefix rather than by database
 *
 * The server suite can drop every principal on its own test database. These cannot:
 * `mcpAndUserModals` puts users on `admin` and `$external` alongside the container's seeded
 * accounts (`testuser`, `scram1user`, `scram256user`), and dropping those breaks every auth-mode
 * case. Matching `<prefix>_<digits>` is narrow enough to be safe there.
 *
 * **This assumes runs do not overlap.** Two concurrent runs of the same suite would sweep each
 * other's principals mid-flight. So does the server suite's version; the suites are run serially
 * and neither is safe to parallelise across processes without making the stamp part of the match.
 */
export async function sweepPrincipals(
  client: MongoClient,
  { dbs, prefixes }: { dbs: string[]; prefixes: string[] }
): Promise<void> {
  const matches = (name: string): boolean =>
    prefixes.some((prefix) => new RegExp(`^${prefix}_[0-9]+$`).test(name));

  for (const dbName of dbs) {
    const db = client.db(dbName);

    // `.catch` on everything: a database that no longer exists, a principal another
    // sweep just dropped, and a server that refuses the command are all fine here —
    // this is cleanup, and failing it must never fail the suite.
    const userInfo = (await db.command({ usersInfo: 1 }).catch(() => ({ users: [] }))) as {
      users?: { user: string }[];
    };
    for (const entry of userInfo.users ?? []) {
      if (matches(entry.user)) await db.command({ dropUser: entry.user }).catch(() => {});
    }

    const roleInfo = (await db
      .command({ rolesInfo: 1, showBuiltinRoles: false })
      .catch(() => ({ roles: [] }))) as { roles?: { role: string }[] };
    for (const entry of roleInfo.roles ?? []) {
      if (matches(entry.role)) await db.command({ dropRole: entry.role }).catch(() => {});
    }
  }
}
