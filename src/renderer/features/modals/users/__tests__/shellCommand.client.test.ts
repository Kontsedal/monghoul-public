/**
 * The command these produce is meant to be pasted into a real shell, so the assertions
 * are on the exact string. Three things are load-bearing and each has its own case:
 * `use <db>` leading (without it the command targets whatever database the pasting
 * shell is on), `passwordPrompt()` standing in for the typed password (the alternative
 * puts a credential on the clipboard), and `JSON.stringify` on every string (a name
 * with a quote in it has to survive into valid JavaScript).
 */
import { createRoleCommand, createUserCommand } from '@renderer/features/modals/users/shellCommand';
import { describe, expect, it } from 'vitest';

describe('createUserCommand', () => {
  it('leads with `use`, prompts for the password, and qualifies every role', () => {
    expect(
      createUserCommand({
        db: 'admin',
        username: 'alice',
        hasPassword: true,
        roles: [
          { role: 'readWrite', db: 'shop' },
          { role: 'read', db: 'admin' }
        ]
      })
    ).toBe(
      [
        'use admin',
        'db.createUser({',
        '  user: "alice",',
        '  pwd: passwordPrompt(),',
        '  roles: [',
        '    { role: "readWrite", db: "shop" },',
        '    { role: "read", db: "admin" }',
        '  ]',
        '})'
      ].join('\n')
    );
  });

  it('omits pwd entirely when the form has no password', () => {
    const command = createUserCommand({
      db: '$external',
      username: 'CN=alice',
      hasPassword: false,
      roles: []
    });
    expect(command).not.toContain('pwd');
    expect(command).toBe(
      ['use $external', 'db.createUser({', '  user: "CN=alice",', '  roles: []', '})'].join('\n')
    );
  });

  it('stands the password in rather than carrying one, because it is never given one', () => {
    // The input has no field for the value: the only way a secret could reach the
    // clipboard is a caller adding one, and there is nowhere to put it.
    expect(
      createUserCommand({ db: 'admin', username: 'alice', hasPassword: true, roles: [] })
    ).toContain('pwd: passwordPrompt()');
  });

  it('escapes a name that would otherwise break the literal', () => {
    // A backslash and a double quote: the two characters that turn a hand-quoted literal into a
    // syntax error at the far end.
    const backslash = String.fromCharCode(92);
    const username = `al"ice${backslash}x`;
    const roleDb = `d${backslash}1`;
    const command = createUserCommand({
      db: 'ad"min',
      username,
      hasPassword: false,
      roles: [{ role: 'r"1', db: roleDb }]
    });

    // Round-tripping is the real assertion: whatever the exact escaping, the value the
    // shell parses back must be the value that went in.
    expect(JSON.parse(/user: (".*"),/.exec(command)![1]!)).toBe(username);
    expect(JSON.parse(/db: (".*") \}/.exec(command)![1]!)).toBe(roleDb);
    // The `use` line takes the db verbatim: it is a shell word there, not a JS literal.
    expect(command.split('\n')[0]).toBe('use ad"min');
  });
});

describe('createRoleCommand', () => {
  it('emits privileges and roles, both required by createRole', () => {
    expect(
      createRoleCommand({
        db: 'shop',
        role: 'reporter',
        privileges: [
          { resource: { db: 'shop', collection: 'orders' }, actions: ['find', 'listIndexes'] }
        ],
        roles: [{ role: 'read', db: 'shop' }]
      })
    ).toBe(
      [
        'use shop',
        'db.createRole({',
        '  role: "reporter",',
        '  privileges: [',
        '    { resource: { db: "shop", collection: "orders" }, actions: ["find", "listIndexes"] }',
        '  ],',
        '  roles: [',
        '    { role: "read", db: "shop" }',
        '  ]',
        '})'
      ].join('\n')
    );
  });

  it('keeps both keys as empty arrays rather than dropping them', () => {
    // `createRole` rejects a document missing either one, so an empty form must still produce a
    // command that runs, and then fails on the server's terms, not on syntax.
    expect(createRoleCommand({ db: 'admin', role: 'empty', privileges: [], roles: [] })).toBe(
      [
        'use admin',
        'db.createRole({',
        '  role: "empty",',
        '  privileges: [],',
        '  roles: []',
        '})'
      ].join('\n')
    );
  });

  it('renders the two non-namespace resource shapes', () => {
    const command = createRoleCommand({
      db: 'admin',
      role: 'ops',
      privileges: [
        { resource: { cluster: true }, actions: ['shutdown'] },
        { resource: { anyResource: true }, actions: ['anyAction'] }
      ],
      roles: []
    });
    expect(command).toContain('{ resource: { cluster: true }, actions: ["shutdown"] }');
    expect(command).toContain('{ resource: { anyResource: true }, actions: ["anyAction"] }');
  });
});
