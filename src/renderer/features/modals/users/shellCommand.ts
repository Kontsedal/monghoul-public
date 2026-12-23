/**
 * Builds the `mongosh` command a Create User or Create Role form is about to perform.
 *
 * 1. The password is `passwordPrompt()`, never the typed one, so a pasted command works and no
 *    credential reaches the clipboard. A form with no password (`$external`) omits `pwd`.
 * 2. Every string goes through `JSON.stringify`, so quotes and backslashes stay valid JavaScript.
 * 3. `use <db>` leads, because `createUser` and `createRole` act on the current database.
 *
 * No Atlas variant: an `atlas-managed` connection creates users through the Atlas Admin API, with
 * fields mongosh has no equivalent for, so the callers hide the preview.
 */
import type { MongoPrivilege, ResourceSpec, RoleRef } from '@shared/types';

const str = (value: string): string => JSON.stringify(value);

/** `{ role: "x", db: "y" }` — always qualified, since the shorthand depends on context. */
const roleRef = (ref: RoleRef): string => `{ role: ${str(ref.role)}, db: ${str(ref.db)} }`;

const resource = (spec: ResourceSpec): string => {
  if ('cluster' in spec) return '{ cluster: true }';
  if ('anyResource' in spec) return '{ anyResource: true }';
  return `{ db: ${str(spec.db)}, collection: ${str(spec.collection)} }`;
};

const privilege = (p: MongoPrivilege): string =>
  `{ resource: ${resource(p.resource)}, actions: [${p.actions.map(str).join(', ')}] }`;

/** One entry per line at a fixed indent, or `[]` — never a half-empty multi-line array. */
const list = (entries: string[]): string =>
  entries.length === 0 ? '[]' : `[\n${entries.map((e) => `    ${e}`).join(',\n')}\n  ]`;

export interface CreateUserCommandInput {
  /** The authentication database the user is created in. */
  db: string;
  username: string;
  /** Whether the form has a password to set; the value itself is never used. */
  hasPassword: boolean;
  roles: RoleRef[];
}

export const createUserCommand = ({
  db,
  username,
  hasPassword,
  roles
}: CreateUserCommandInput): string => {
  const lines = [`  user: ${str(username)}`];
  if (hasPassword) lines.push('  pwd: passwordPrompt()');
  lines.push(`  roles: ${list(roles.map(roleRef))}`);
  return `use ${db}\ndb.createUser({\n${lines.join(',\n')}\n})`;
};

export interface CreateRoleCommandInput {
  /** The database the role is created in. */
  db: string;
  role: string;
  privileges: MongoPrivilege[];
  /** Subordinate roles this one inherits. */
  roles: RoleRef[];
}

export const createRoleCommand = ({
  db,
  role,
  privileges,
  roles
}: CreateRoleCommandInput): string =>
  [
    `use ${db}`,
    'db.createRole({',
    `  role: ${str(role)},`,
    `  privileges: ${list(privileges.map(privilege))},`,
    `  roles: ${list(roles.map(roleRef))}`,
    '})'
  ].join('\n');
