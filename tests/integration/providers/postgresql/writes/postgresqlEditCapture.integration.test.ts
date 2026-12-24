import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { PgRowChange } from '@shared/providers/postgresql/postgresqlEdit';
import { fieldOf, identityTypes } from '@sidecar/providers/postgresql/client/postgresqlDriver';
import { columnsOf } from '@sidecar/providers/postgresql/contract/postgresqlResult';
import { captureEdit } from '@sidecar/providers/postgresql/writes/postgresqlEditCapture';
import { buildEditBatch } from '@sidecar/providers/postgresql/writes/postgresqlEditStatements';
import { mutationBody } from '@sidecar/providers/postgresql/writes/postgresqlMutationApply';
import { executeWriteStatement } from '@sidecar/providers/postgresql/writes/postgresqlWriteQuery';
import { rejection } from '@tests/helpers/rejection';
import {
  type FixtureRole,
  fixtureConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import pg from 'pg';

/**
 * The edit capture over the fixture. The admin role makes the schema `se_edit` and drops it after;
 * each case reads as the writer, the reader or the trapped role, in a REPEATABLE READ transaction
 * as the read executor does, and captures after the read.
 */

const up = await postgresFixtureUp();
const SERVERS = ['pg15', 'pg18'] as const;

const SETUP = `
DROP SCHEMA IF EXISTS se_edit CASCADE;
CREATE SCHEMA se_edit;
CREATE TYPE se_edit.mood AS ENUM ('calm', 'busy');
CREATE TABLE se_edit.people (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  note text,
  mood se_edit.mood,
  total numeric(12, 2),
  doc jsonb,
  tags text[],
  created timestamptz NOT NULL DEFAULT now(),
  twice integer GENERATED ALWAYS AS (id * 2) STORED
);
INSERT INTO se_edit.people (name, note, mood, total, doc)
  VALUES ('Ana', NULL, 'calm', 12.50, '{"a": 1}'), ('Bo', 'x', 'busy', 3, NULL), ('Cy', '', NULL, NULL, '[]');
CREATE TABLE se_edit."Mixed Key" ("Region" text, "n" integer, label text, PRIMARY KEY ("Region", "n"));
INSERT INTO se_edit."Mixed Key" VALUES ('eu-West', 1, 'a'), ('eu-West', 2, 'b'), ('ÜS', 1, 'c');
CREATE TABLE se_edit.no_key (id integer, label text);
INSERT INTO se_edit.no_key VALUES (1, 'a');
CREATE TABLE se_edit.deferred (id integer PRIMARY KEY DEFERRABLE, label text);
CREATE TABLE se_edit.ruled (id integer PRIMARY KEY, label text);
CREATE RULE ruled_noop AS ON UPDATE TO se_edit.ruled DO INSTEAD NOTHING;
CREATE TABLE se_edit.parted (id integer, part integer, PRIMARY KEY (id, part)) PARTITION BY LIST (part);
CREATE TABLE se_edit.parted_1 PARTITION OF se_edit.parted FOR VALUES IN (1);
CREATE TABLE se_edit.empty (id integer PRIMARY KEY, label text NOT NULL);
CREATE VIEW se_edit.people_view AS SELECT id, name FROM se_edit.people;
CREATE MATERIALIZED VIEW se_edit.people_mat AS SELECT id, name FROM se_edit.people;
CREATE FOREIGN TABLE se_edit.remote (id integer, name text)
  SERVER loopback OPTIONS (schema_name 'se_edit', table_name 'people');
CREATE TABLE se_edit.legacy_parent (id integer PRIMARY KEY, label text);
CREATE TABLE se_edit.legacy_child (extra text) INHERITS (se_edit.legacy_parent);
ALTER TABLE se_edit.legacy_child ADD PRIMARY KEY (id);
CREATE TABLE se_edit.kinds (id integer PRIMARY KEY, day date, at timestamptz, flag boolean, raw bytea, label text);
INSERT INTO se_edit.kinds VALUES (1, '2026-01-01', '2026-01-01 00:00:00+00', false, '\\x00', 'old');
CREATE TABLE se_edit.ident (id integer PRIMARY KEY, seq integer GENERATED ALWAYS AS IDENTITY, label text);
INSERT INTO se_edit.ident (id, label) VALUES (1, 'a');
GRANT USAGE ON SCHEMA se_edit TO monghoul_writer, monghoul_reader, monghoul_trapped;
GRANT ALL ON ALL TABLES IN SCHEMA se_edit TO monghoul_writer, monghoul_trapped;
GRANT SELECT ON ALL TABLES IN SCHEMA se_edit TO monghoul_reader;
GRANT UPDATE (note) ON se_edit.people TO monghoul_reader;
CREATE TABLE se_edit.colgrant (id integer PRIMARY KEY, label text);
INSERT INTO se_edit.colgrant VALUES (1, 'a');
GRANT SELECT (id, label), UPDATE (label) ON se_edit.colgrant TO monghoul_reader;
CREATE TABLE se_edit.required (id integer PRIMARY KEY, must text NOT NULL, free text);
INSERT INTO se_edit.required VALUES (1, 'm', 'f');
GRANT SELECT ON se_edit.required TO monghoul_reader;
GRANT INSERT (id, free) ON se_edit.required TO monghoul_reader;
CREATE TYPE se_edit.place AS (street text, city text);
CREATE DOMAIN se_edit.upper_code AS text CHECK (VALUE ~ '^[A-Z]+$');
CREATE TABLE se_edit.shapes (
  id integer PRIMARY KEY,
  spot se_edit.place,
  code se_edit.upper_code,
  tags text[],
  span int4range
);
INSERT INTO se_edit.shapes VALUES (1, ROW('1 Main', 'Lviv'), 'AB', '{a,b}', '[1,5)');
GRANT SELECT, UPDATE, INSERT, DELETE ON se_edit.shapes TO monghoul_writer;
`;

async function asRole<T>(
  server: 'pg15' | 'pg18',
  role: FixtureRole,
  run: (client: pg.Client) => Promise<T>
): Promise<T> {
  const client = new pg.Client(fixtureConfig(server, role));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** A read as the executor runs it: the statement, then the capture, in one snapshot. */
async function readAndCapture(
  client: pg.Client,
  sql: string,
  between?: () => Promise<void>,
  options: { deadlineAt?: number } = {}
) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const answer = await client.query({
      text: sql,
      rowMode: 'array',
      // The server's text, as the read executor keeps it.
      types: identityTypes
    } as pg.QueryArrayConfig);
    const fields = answer.fields.map(fieldOf);
    const columns = columnsOf(fields, new Map());
    const rows = answer.rows as (string | null)[][];
    await between?.();
    const outcome = await captureEdit(client, columns, rows, options);
    return { outcome, rows };
  } finally {
    await client.query('ROLLBACK');
  }
}

describe.skipIf(!up)('the edit capture', () => {
  beforeAll(async () => {
    for (const server of SERVERS) await asRole(server, 'admin', (c) => c.query(SETUP));
  });
  afterAll(async () => {
    for (const server of SERVERS) {
      await asRole(server, 'admin', (c) => c.query('DROP SCHEMA IF EXISTS se_edit CASCADE'));
    }
  });

  for (const server of SERVERS) {
    describe(server, () => {
      it('an editable table: the column reasons, the insert descriptor and one version a row', async () => {
        const { outcome } = await asRole(server, 'writer', (c) =>
          readAndCapture(c, 'SELECT * FROM se_edit.people ORDER BY id')
        );
        if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
        const { capture } = outcome;
        expect(capture.relation).toMatchObject({ schema: 'se_edit', name: 'people' });
        expect(capture.fingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(capture.columns.map((c) => [c.name, c.refusal])).toEqual([
          ['id', 'key'],
          ['name', null],
          ['note', null],
          ['mood', null],
          ['total', null],
          ['doc', null],
          // An array is edited as text.
          ['tags', null],
          ['created', null],
          ['twice', 'generated']
        ]);
        expect(capture.columns.find((c) => c.name === 'mood')?.type).toBe('se_edit.mood');
        // An enum names its labels in sort order for the editor; another type names none.
        expect(capture.columns.find((c) => c.name === 'mood')?.enumLabels).toEqual([
          'calm',
          'busy'
        ]);
        expect(capture.columns.find((c) => c.name === 'name')?.enumLabels).toBeUndefined();
        // A column names its own default, for Set DEFAULT with no INSERT.
        expect(capture.columns.find((c) => c.name === 'created')?.hasDefault).toBe(true);
        expect(capture.columns.find((c) => c.name === 'note')?.hasDefault).toBe(false);
        expect(capture.insert.fields.find((f) => f.name === 'mood')?.enumLabels).toEqual([
          'calm',
          'busy'
        ]);
        expect(capture.columns.find((c) => c.name === 'total')?.type).toBe('numeric(12,2)');
        expect(capture.insert.refusal).toBeNull();
        expect(capture.insert.fields.map((f) => [f.name, f.required, f.hasDefault])).toEqual([
          ['name', true, false],
          ['note', false, false],
          ['mood', false, false],
          ['total', false, false],
          ['doc', false, false],
          // An array is offered as text.
          ['tags', false, false],
          ['created', false, true]
        ]);
        expect(capture.canDelete).toBe(true);
        expect(capture.rows).toHaveLength(3);
        expect(capture.rows.map((r) => r.key)).toEqual([['1'], ['2'], ['3']]);
        for (const row of capture.rows) {
          expect(row.tableoid).toBe(capture.relation.oid);
          expect(row.xmin).toMatch(/^\d+$/);
          expect(row.ctid).toMatch(/^\(\d+,\d+\)$/);
        }
      });

      it('a change after the SELECT is not the captured version', async () => {
        const before = await asRole(
          server,
          'admin',
          async (c) =>
            (await c.query("SELECT xmin::text AS x FROM se_edit.people WHERE name = 'Bo'")).rows[0]
              .x
        );
        const { outcome } = await asRole(server, 'writer', (c) =>
          readAndCapture(c, "SELECT id, name, note FROM se_edit.people WHERE name = 'Bo'", () =>
            asRole(server, 'admin', async (other) => {
              await other.query("UPDATE se_edit.people SET note = 'changed' WHERE name = 'Bo'");
            })
          )
        );
        if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
        expect(outcome.capture.rows[0]?.xmin).toBe(before);
        const after = await asRole(
          server,
          'admin',
          async (c) =>
            (await c.query("SELECT xmin::text AS x FROM se_edit.people WHERE name = 'Bo'")).rows[0]
              .x
        );
        expect(after).not.toBe(before);
      });

      it('a composite, quoted and mixed-case key matches its rows', async () => {
        const { outcome } = await asRole(server, 'writer', (c) =>
          readAndCapture(c, 'SELECT * FROM se_edit."Mixed Key" ORDER BY "Region", n')
        );
        if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
        expect(outcome.capture.rows.map((r) => r.key)).toEqual([
          ['eu-West', '1'],
          ['eu-West', '2'],
          ['ÜS', '1']
        ]);
        expect(outcome.capture.columns.map((c) => c.refusal)).toEqual(['key', 'key', null]);
      });

      it('an empty result still has an insert target', async () => {
        const { outcome } = await asRole(server, 'writer', (c) =>
          readAndCapture(c, 'SELECT * FROM se_edit.empty')
        );
        if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
        expect(outcome.capture.rows).toEqual([]);
        expect(outcome.capture.insert.fields.map((f) => [f.name, f.required])).toEqual([
          ['id', true],
          ['label', true]
        ]);
      });

      const refusals: [string, string][] = [
        // The server names the view as each column's source.
        ['SELECT * FROM se_edit.people_view', 'relation-kind'],
        ['SELECT * FROM se_edit.no_key', 'no-key'],
        ['SELECT * FROM se_edit.deferred', 'no-key'],
        ['SELECT * FROM se_edit.ruled', 'rules'],
        ['SELECT * FROM se_edit.parted', 'inheritance'],
        ['SELECT * FROM se_edit.parted_1', 'inheritance'],
        ['SELECT name, note FROM se_edit.people', 'key-columns'],
        ['SELECT id, upper(name) FROM se_edit.people', 'columns'],
        ['SELECT id, name, name FROM se_edit.people', 'columns'],
        [
          'SELECT p.id, m.label FROM se_edit.people p JOIN se_edit."Mixed Key" m ON m.n = p.id',
          'columns'
        ],
        ['SELECT * FROM pg_catalog.pg_namespace', 'relation-kind'],
        ['SELECT * FROM se_edit.people_mat', 'relation-kind'],
        // WHERE false: the plan scans nothing, so no user mapping is needed for the read.
        ['SELECT * FROM se_edit.remote WHERE false', 'relation-kind'],
        ['SELECT * FROM se_edit.legacy_parent', 'inheritance'],
        ['SELECT * FROM se_edit.legacy_child', 'inheritance']
      ];
      for (const [sql, refusal] of refusals) {
        it(`refuses: ${sql}`, async () => {
          const { outcome } = await asRole(server, 'writer', (c) => readAndCapture(c, sql));
          expect(outcome).toEqual({ ok: false, refusal: refusal as never });
        });
      }

      it('a read of a view stays a read with all its rows, and SQL through the view is its own path', async () => {
        await asRole(server, 'writer', async (c) => {
          const { outcome, rows } = await readAndCapture(
            c,
            'SELECT * FROM se_edit.people_view ORDER BY id'
          );
          expect(outcome).toEqual({ ok: false, refusal: 'relation-kind' });
          expect(rows.map((row) => row[1])).toEqual(['Ana', 'Bo', 'Cy']);
          // The SQL write path does not ask the grid's rules: the view takes an UPDATE.
          await c.query('BEGIN');
          try {
            const updated = await c.query(
              "UPDATE se_edit.people_view SET name = 'Al' WHERE name = 'Ana'"
            );
            expect(updated.rowCount).toBe(1);
          } finally {
            await c.query('ROLLBACK');
          }
        });
      });

      it('aliases in another order map each column by the driver, not by its name or place', async () => {
        const { outcome } = await asRole(server, 'writer', (c) =>
          readAndCapture(c, 'SELECT name AS title, id AS k FROM se_edit.people ORDER BY id')
        );
        if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
        expect(outcome.capture.columns.map((c) => [c.columnId, c.name, c.refusal])).toEqual([
          ['c0', 'name', null],
          ['c1', 'id', 'key']
        ]);
        expect(outcome.capture.keyAttnums).toEqual([1]);
        expect(outcome.capture.rows.map((r) => r.key)).toEqual([['1'], ['2'], ['3']]);
      });

      it('a non-key identity column says identity, and the insert form leaves it out', async () => {
        const { outcome } = await asRole(server, 'writer', (c) =>
          readAndCapture(c, 'SELECT * FROM se_edit.ident')
        );
        if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
        expect(outcome.capture.columns.map((c) => [c.name, c.refusal])).toEqual([
          ['id', 'key'],
          ['seq', 'identity'],
          ['label', null]
        ]);
        expect(outcome.capture.insert.fields.map((f) => f.name)).toEqual(['id', 'label']);
      });

      it('a projection without a required column still lists it as a required insert field', async () => {
        const { outcome } = await asRole(server, 'writer', (c) =>
          readAndCapture(c, 'SELECT id, note FROM se_edit.people ORDER BY id')
        );
        if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
        expect(outcome.capture.insert.refusal).toBeNull();
        const fields = outcome.capture.insert.fields.map((f) => [f.name, f.required, f.columnId]);
        expect(fields).toContainEqual(['name', true, null]);
        expect(fields).toContainEqual(['note', false, 'c1']);
        expect(fields).toContainEqual(['created', false, null]);
      });

      it("the login's grants: per column update, no insert, no delete", async () => {
        const { outcome } = await asRole(server, 'reader', (c) =>
          readAndCapture(c, 'SELECT * FROM se_edit.people')
        );
        if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
        const refusalOf = (name: string) =>
          outcome.capture.columns.find((c) => c.name === name)?.refusal;
        expect(refusalOf('note')).toBeNull();
        expect(refusalOf('name')).toBe('no-update-privilege');
        expect(outcome.capture.insert).toEqual({ fields: [], refusal: 'no-insert-privilege' });
        expect(outcome.capture.canDelete).toBe(false);
      });

      it('a login with SELECT on some columns only cannot edit, and says why', async () => {
        const { outcome } = await asRole(server, 'reader', (c) =>
          readAndCapture(c, 'SELECT id, label FROM se_edit.colgrant')
        );
        expect(outcome).toEqual({ ok: false, refusal: 'no-select-privilege' });
      });

      it('a required column the login may not insert turns Add row off', async () => {
        const { outcome } = await asRole(server, 'reader', (c) =>
          readAndCapture(c, 'SELECT * FROM se_edit.required')
        );
        if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
        expect(outcome.capture.insert.refusal).toBe('required-column');
        expect(outcome.capture.insert.fields.map((f) => f.name)).toEqual(['id', 'free']);
      });

      it("the capture never runs past the read's deadline", async () => {
        const started = Date.now();
        const { outcome } = await asRole(server, 'writer', (c) =>
          readAndCapture(c, 'SELECT * FROM se_edit.people', undefined, { deadlineAt: Date.now() })
        );
        expect(outcome).toEqual({ ok: false, refusal: 'capture' });
        expect(Date.now() - started).toBeLessThan(2000);
      });

      it('a role whose search path plants functions captures the same facts', async () => {
        const { outcome } = await asRole(server, 'trapped', (c) =>
          readAndCapture(c, 'SELECT * FROM se_edit."Mixed Key"')
        );
        if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
        expect(outcome.capture.rows).toHaveLength(3);
      });

      it('the session after a capture is as the statement left it', async () => {
        await asRole(server, 'writer', async (c) => {
          await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
          await c.query("SELECT set_config('search_path', 'se_edit', true)");
          const answer = await c.query({
            text: 'SELECT * FROM people',
            rowMode: 'array',
            // The server's text, as the read executor keeps it.
            types: identityTypes
          } as pg.QueryArrayConfig);
          const outcome = await captureEdit(
            c,
            columnsOf(answer.fields.map(fieldOf), new Map()),
            answer.rows as (string | null)[][]
          );
          expect(outcome.ok).toBe(true);
          const path = await c.query('SHOW search_path');
          expect(path.rows[0].search_path).toBe('se_edit');
          const timeout = await c.query('SHOW statement_timeout');
          expect(timeout.rows[0].statement_timeout).toBe('0');
          await c.query('ROLLBACK');
        });
      });
    });
  }

  for (const server of SERVERS) {
    describe(`${server}: the built statements`, () => {
      /** Captures `sql`, builds `changes` over it, runs them in one transaction and rolls back. */
      async function applyAndRollBack(
        sql: string,
        changes: (tokens: string[]) => PgRowChange[],
        between?: () => Promise<void>
      ) {
        return asRole(server, 'writer', async (c) => {
          const { outcome } = await readAndCapture(c, sql);
          if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
          const tokens = outcome.capture.rows.map((_row, i) => `t${i}`);
          const built = buildEditBatch(
            {
              snapshotId: 's',
              capture: outcome.capture,
              rowOf: new Map(tokens.map((token, i) => [token, i]))
            },
            { snapshotId: 's', changes: changes(tokens) }
          );
          await between?.();
          await c.query('BEGIN');
          try {
            await c.query("SELECT set_config('search_path', 'pg_catalog', true)");
            const counts: (number | null)[] = [];
            const returned: (string | null)[][][] = [];
            for (const statement of built.statements) {
              const out = await executeWriteStatement(
                c,
                statement.text,
                100,
                () => 0,
                statement.values
              );
              counts.push(out.rowCount);
              returned.push((out.collector?.payload().rows ?? []) as (string | null)[][]);
            }
            return { counts, returned, built };
          } finally {
            await c.query('ROLLBACK');
          }
        });
      }

      it('an update, a delete and an insert each change one row, with the exact values', async () => {
        const { counts, returned } = await applyAndRollBack(
          'SELECT * FROM se_edit.people ORDER BY id',
          ([first, second]): PgRowChange[] => [
            {
              kind: 'update',
              rowToken: first!,
              values: {
                c2: { kind: 'value', text: "it's \\ x" },
                c3: { kind: 'null' },
                c4: { kind: 'value', text: '9876543210.25' },
                c5: { kind: 'value', text: '{"n": 12345678901234567890}' }
              }
            },
            { kind: 'delete', rowToken: second! },
            {
              kind: 'insert',
              draftId: 'new',
              values: { a2: { kind: 'value', text: 'Dee' }, a8: { kind: 'default' } }
            }
          ]
        );
        expect(counts).toEqual([1, 1, 1]);
        // The delete runs first, then the update of the first row, then the insert.
        const update = returned[1]![0]!;
        expect(update[1]).toBe('Ana');
        expect(update[2]).toBe("it's \\ x");
        expect(update[3]).toBeNull();
        expect(update[4]).toBe('9876543210.25');
        expect(update[5]).toBe('{"n": 12345678901234567890}');
        const insert = returned[2]![0]!;
        expect(insert[1]).toBe('Dee');
        expect(insert[7]).not.toBeNull();
      });

      it('a date, a timestamptz, a boolean, bytea and empty text each go in as their exact text', async () => {
        const { counts, returned } = await applyAndRollBack(
          'SELECT * FROM se_edit.kinds ORDER BY id',
          ([first]): PgRowChange[] => [
            {
              kind: 'update',
              rowToken: first!,
              values: {
                c1: { kind: 'value', text: '2026-10-23' },
                c2: { kind: 'value', text: '2026-10-23 10:00:00+00' },
                c3: { kind: 'value', text: 'true' },
                c4: { kind: 'value', text: '\\x0a1b' },
                c5: { kind: 'value', text: '' }
              }
            }
          ]
        );
        expect(counts).toEqual([1]);
        const [row] = returned[0]!;
        expect(row![1]).toBe('2026-10-23');
        // The fixture's sessions use the time zone UTC.
        expect(row![2]).toBe('2026-10-23 10:00:00+00');
        expect(row![3]).toBe('t');
        expect(row![4]).toBe('\\x0a1b');
        // Empty text stays empty text, never NULL.
        expect(row![5]).toBe('');
      });

      it('a composite, a domain, an array and a range are edited as text, with the exact values', async () => {
        const { counts, returned } = await applyAndRollBack(
          'SELECT * FROM se_edit.shapes ORDER BY id',
          ([first]): PgRowChange[] => [
            {
              kind: 'update',
              rowToken: first!,
              values: {
                c1: { kind: 'value', text: '("2 Side Street","Kraków")' },
                c2: { kind: 'value', text: 'XYZ' },
                c3: { kind: 'value', text: '{x,"y z",NULL}' },
                c4: { kind: 'value', text: '[2,9)' }
              }
            }
          ]
        );
        expect(counts).toEqual([1]);
        expect(returned[0]![0]!.slice(1)).toEqual([
          '("2 Side Street",Kraków)',
          'XYZ',
          '{x,"y z",NULL}',
          '[2,9)'
        ]);
      });

      it("a literal the type does not accept refuses at the server, with the domain's check", async () => {
        const error = await rejection(
          applyAndRollBack('SELECT * FROM se_edit.shapes ORDER BY id', ([first]): PgRowChange[] => [
            { kind: 'update', rowToken: first!, values: { c2: { kind: 'value', text: 'lower' } } }
          ])
        );
        expect(String((error as Error).message)).toMatch(/upper_code/);
      });

      it('a row another session changed after the read matches nothing', async () => {
        const { counts } = await applyAndRollBack(
          'SELECT id, name, note FROM se_edit.people ORDER BY id',
          ([, , third]) => [
            { kind: 'update', rowToken: third!, values: { c2: { kind: 'value', text: 'mine' } } }
          ],
          () =>
            asRole(server, 'admin', async (other) => {
              await other.query("UPDATE se_edit.people SET note = 'theirs' WHERE name = 'Cy'");
            })
        );
        expect(counts).toEqual([0]);
      });
    });
  }
});

describe.skipIf(!up)('the apply body pins the search path', () => {
  beforeAll(async () => {
    for (const server of SERVERS) {
      await asRole(server, 'admin', (c) =>
        c.query(`
DROP SCHEMA IF EXISTS se_shadow CASCADE;
CREATE SCHEMA se_shadow;
CREATE DOMAIN se_shadow.text AS pg_catalog.text CHECK (false);
GRANT USAGE ON SCHEMA se_shadow TO monghoul_writer;
CREATE TABLE se_shadow.items (id integer PRIMARY KEY, note pg_catalog.text);
INSERT INTO se_shadow.items VALUES (1, 'a');
GRANT ALL ON se_shadow.items TO monghoul_writer;`)
      );
    }
  });
  afterAll(async () => {
    for (const server of SERVERS) {
      await asRole(server, 'admin', (c) => c.query('DROP SCHEMA IF EXISTS se_shadow CASCADE'));
    }
  });

  for (const server of SERVERS) {
    it(`${server}: a domain named text on the session's path takes no cast of the batch`, async () => {
      await asRole(server, 'writer', async (c) => {
        const { outcome } = await readAndCapture(c, 'SELECT * FROM se_shadow.items');
        if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
        const { capture } = outcome;
        const built = buildEditBatch(
          { snapshotId: 's', capture, rowOf: new Map([['t0', 0]]) },
          {
            snapshotId: 's',
            changes: [
              { kind: 'update', rowToken: 't0', values: { c1: { kind: 'value', text: 'b' } } }
            ]
          }
        );
        expect(built.statements[0]!.text).toContain('$1::text');
        // The session lists the planted domain first, as a role's own search path could.
        await c.query('SET search_path = se_shadow, pg_catalog');
        await c.query('BEGIN');
        try {
          const body = mutationBody(
            {
              previewId: 'p',
              tabId: 'tab',
              operationId: 'read',
              snapshotId: 's',
              connectionId: 'pg',
              revision: 1,
              database: 'monghoul_fixture',
              relationOid: capture.relation.oid,
              relation: { schema: capture.relation.schema, name: capture.relation.name },
              keyColumns: ['id'],
              fingerprint: capture.fingerprint,
              digest: built.digest,
              statements: built.statements,
              expiresAt: Date.now() + 60_000
            },
            () => {}
          );
          const output = await body(
            c,
            (promise) => promise,
            () => 0
          );
          expect(output.rowCount).toBe(1);
          expect(output.collector?.payload().rows).toEqual([['1', 'b']]);
        } finally {
          await c.query('ROLLBACK');
          await c.query('RESET search_path');
        }
      });
    });
  }
});

describe.skipIf(!up)("a domain's base type picks the editor", () => {
  // A schema of its own: the fixture's database is shared.
  const DOMAINS = `
DROP SCHEMA IF EXISTS bl220_domain CASCADE;
CREATE SCHEMA bl220_domain;
CREATE DOMAIN bl220_domain.day_d AS date CHECK (VALUE >= DATE '2000-01-01');
CREATE DOMAIN bl220_domain.at_inner AS timestamp(3) with time zone;
CREATE DOMAIN bl220_domain.at_outer AS bl220_domain.at_inner NOT NULL;
CREATE DOMAIN bl220_domain.code_d AS text CHECK (VALUE ~ '^[A-Z]+$');
CREATE DOMAIN bl220_domain.flag_d AS boolean;
CREATE TYPE bl220_domain.mood AS ENUM ('calm', 'busy');
CREATE DOMAIN bl220_domain.mood_d AS bl220_domain.mood;
CREATE TABLE bl220_domain.events (
  id integer PRIMARY KEY,
  day bl220_domain.day_d,
  at bl220_domain.at_outer,
  code bl220_domain.code_d,
  plain date,
  flag bl220_domain.flag_d,
  mood bl220_domain.mood_d
);
INSERT INTO bl220_domain.events
  VALUES (1, '2026-01-01', '2026-01-01 00:00:00+00', 'AB', '2026-01-02', true, 'calm');
GRANT USAGE ON SCHEMA bl220_domain TO monghoul_writer;
GRANT ALL ON bl220_domain.events TO monghoul_writer;`;

  beforeAll(async () => {
    for (const server of SERVERS) await asRole(server, 'admin', (c) => c.query(DOMAINS));
  });
  afterAll(async () => {
    for (const server of SERVERS) {
      await asRole(server, 'admin', (c) => c.query('DROP SCHEMA IF EXISTS bl220_domain CASCADE'));
    }
  });

  for (const server of SERVERS) {
    it(`${server}: a column and a field of a domain carry the base type; another carries none`, async () => {
      const { outcome } = await asRole(server, 'writer', (c) =>
        readAndCapture(c, 'SELECT * FROM bl220_domain.events ORDER BY id')
      );
      if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
      const { columns, insert } = outcome.capture;
      // The type stays the domain's name: the grid's label and the statement's cast.
      expect(columns.map((c) => [c.name, c.type, c.baseType, c.refusal])).toEqual([
        ['id', 'integer', undefined, 'key'],
        ['day', 'bl220_domain.day_d', 'date', null],
        // A domain over a domain: the last base, with the inner domain's precision.
        ['at', 'bl220_domain.at_outer', 'timestamp(3) with time zone', null],
        // A domain over text: the base type has no editor of its own, so the cell stays text.
        ['code', 'bl220_domain.code_d', 'text', null],
        // A column that is no domain sends no base type.
        ['plain', 'date', undefined, null],
        ['flag', 'bl220_domain.flag_d', 'boolean', null],
        ['mood', 'bl220_domain.mood_d', 'bl220_domain.mood', null]
      ]);
      // A domain over an enum offers the enum's labels.
      expect(columns.find((c) => c.name === 'mood')?.enumLabels).toEqual(['calm', 'busy']);
      expect(insert.fields.map((f) => [f.name, f.baseType])).toEqual([
        ['id', undefined],
        ['day', 'date'],
        ['at', 'timestamp(3) with time zone'],
        ['code', 'text'],
        ['plain', undefined],
        ['flag', 'boolean'],
        ['mood', 'bl220_domain.mood']
      ]);
      expect(insert.fields.find((f) => f.name === 'mood')?.enumLabels).toEqual(['calm', 'busy']);
    });

    it(`${server}: a date from the calendar applies, and the domain's own check still refuses`, async () => {
      await asRole(server, 'writer', async (c) => {
        const { outcome } = await readAndCapture(
          c,
          'SELECT * FROM bl220_domain.events ORDER BY id'
        );
        if (!outcome.ok) throw new Error(`refused: ${outcome.refusal}`);
        const build = (
          values: Record<string, { kind: 'value'; text: string } | { kind: 'null' }>
        ) =>
          buildEditBatch(
            { snapshotId: 's', capture: outcome.capture, rowOf: new Map([['t0', 0]]) },
            { snapshotId: 's', changes: [{ kind: 'update', rowToken: 't0', values }] }
          );
        const run = async (built: ReturnType<typeof build>) => {
          await c.query('BEGIN');
          try {
            await c.query("SELECT set_config('search_path', 'pg_catalog', true)");
            const statement = built.statements[0]!;
            const out = await executeWriteStatement(
              c,
              statement.text,
              100,
              () => 0,
              statement.values
            );
            return (out.collector?.payload().rows ?? []) as (string | null)[][];
          } finally {
            await c.query('ROLLBACK');
          }
        };
        const rows = await run(
          build({
            c1: { kind: 'value', text: '2026-12-01' },
            c2: { kind: 'value', text: '2026-12-01 10:00:00.250+00' }
          })
        );
        expect(rows[0]!.slice(1, 3)).toEqual(['2026-12-01', '2026-12-01 10:00:00.25+00']);
        const early = await rejection(run(build({ c1: { kind: 'value', text: '1999-12-31' } })));
        expect(String((early as Error).message)).toMatch(/day_d/);
        const missing = await rejection(run(build({ c2: { kind: 'null' } })));
        expect(String((missing as Error).message)).toMatch(/at_outer|null/);
      });
    });
  }
});
