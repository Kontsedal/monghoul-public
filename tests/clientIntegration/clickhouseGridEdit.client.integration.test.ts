/**
 * A ClickHouse grid edit through the real sidecar and the ClickHouse fixture (the ClickHouse twin
 * of `providerGridEdit.client.integration.test.ts`): a draft reads one MergeTree table, stages changes, reviews and
 * applies them; the rows change on the server and the read runs again. A row another session
 * changed after the read sends no write and keeps the draft. A stage the server refuses after an
 * earlier stage went out ends the batch in part, and the outcome lists each change's status. Rows
 * that share a key are read only, and Run asks before it drops pending edits. The review's choice
 * is the fake `mutationReview` service at the `ctx.deps` seam.
 *
 * Needs the ClickHouse fixture (`bun run test:clickhouse:up`) and `bun run test:client:integration`
 *. With `MONGHOUL_CH_REQUIRED=1`, as CI sets it, a fixture that is not up
 * fails the file; without it the file skips.
 */
import type { ProviderQueryApi } from '@renderer/features/sqlQuery/providerQuery.controller';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const up = await clickhouseFixtureUp();
const WRITER = CH_FIXTURE_USERS.writer;
const DB = CH_FIXTURE_DATABASE;
const RUN = Math.random().toString(36).slice(2, 8);
const t = (name: string) => `si12_${RUN}_${name}`;

let harness: IntegrationHarness;
let connectionId: string;
const made: string[] = [];

/** A statement as the fixture's admin, on 26.8. */
async function asAdmin(query: string): Promise<string> {
  const admin = CH_FIXTURE_USERS.admin;
  const response = await fetch(`http://${chFixtureHost()}:${CH_SERVERS.ch268.port}/`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: query
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text);
  return text.trim();
}

/** A fresh table with the rows 1 `a`, 2 `b`, 3 `c`; `extra` goes after the columns. */
async function table(name: string, extra = ''): Promise<string> {
  const full = `${DB}.${t(name)}`;
  made.push(full);
  await asAdmin(`DROP TABLE IF EXISTS ${full}`);
  await asAdmin(
    `CREATE TABLE ${full} (id UInt32, label String${extra}) ENGINE = MergeTree ORDER BY id`
  );
  await asAdmin(`INSERT INTO ${full} VALUES (1, 'a'), (2, 'b'), (3, 'c')`);
  return full;
}

async function labels(full: string): Promise<Record<string, unknown>[]> {
  const text = await asAdmin(`SELECT id, label FROM ${full} ORDER BY id FORMAT JSONEachRow`);
  return text === '' ? [] : text.split('\n').map((line) => JSON.parse(line));
}

beforeAll(async () => {
  if (!up) return;
  harness = await createIntegrationHarness();
  const created = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'clickhouse',
      name: `ch-edit-${RUN}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: chFixtureHost(),
        port: CH_SERVERS.ch268.port,
        database: DB,
        username: WRITER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-write'
      },
      secrets: {
        password: { action: 'set', value: WRITER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  connectionId = created.id;
}, 180_000);

afterAll(async () => {
  if (!up) return;
  for (const full of made) await asAdmin(`DROP TABLE IF EXISTS ${full}`).catch(() => '');
  await harness.dispose();
  await stopSharedSidecar();
});

/** A draft of `full`, run, with its edit facts read. */
async function editableRead(full: string): Promise<ProviderQueryApi> {
  const text = `SELECT * FROM ${full} ORDER BY id`;
  const tab = await harness.trpc.providerTabs.create.mutate({
    connectionId,
    request: {
      version: 1,
      providerId: 'clickhouse',
      kind: 'sql',
      database: DB,
      schema: null,
      text,
      parameters: []
    }
  });
  await waitFor(() => harness.root.api.tabs.get(tab.id) !== undefined, { label: 'the member' });
  const member = harness.root.api.tabs.get(tab.id) as unknown as ProviderQueryApi;
  member.setActive(true);
  await waitFor(() => member.request.peek()?.text === text, { label: 'the record' });
  harness.fakes.editorBuffer.reportSql(tab.id, {
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0
  });
  member.run();
  await waitFor(() => member.outcome.peek().kind === 'success', {
    label: 'the read',
    timeoutMs: 30_000
  });
  await waitFor(() => member.mutation.facts.peek() !== null, {
    label: 'the edit facts',
    timeoutMs: 15_000
  });
  return member;
}

const tokenAt = (member: ProviderQueryApi, row: number) => {
  const facts = member.mutation.facts.peek();
  if (!facts?.editable) throw new Error('not editable');
  return facts.rowTokens[row]!;
};

const fieldOf = (member: ProviderQueryApi, name: string) => {
  const facts = member.mutation.facts.peek();
  if (!facts?.editable) throw new Error('not editable');
  return facts.insert.fields.find((field) => field.name === name)!.fieldId;
};

describe.skipIf(!up)('a ClickHouse grid edit through the sidecar', () => {
  it('stages, reviews the stages, applies, and the rows change on the server', async () => {
    const full = await table('apply');
    const member = await editableRead(full);
    expect(member.mutation.facts.peek()?.editable).toBe(true);
    const spent = tokenAt(member, 0);
    expect(member.mutation.setCell(spent, 'c1', { kind: 'value', text: "it's mine" })).toBeNull();
    expect(member.mutation.deleteRows([tokenAt(member, 2)])).toBeNull();
    harness.fakes.mutationReview.answers.push('apply');
    await member.review.review();
    const shown = harness.fakes.mutationReview.shown.at(-1);
    expect(shown).toMatchObject({ providerId: 'clickhouse', transaction: false });
    expect(shown?.changes.map((change) => [change.kind, change.target])).toEqual([
      ['delete', '`id` = 3'],
      ['update', '`id` = 1']
    ]);
    expect(shown?.statements.map((statement) => statement.kind)).toEqual(['delete', 'update']);
    expect(shown?.statements[1]?.sql).toContain('ALTER TABLE');
    const outcome = member.review.outcome.peek();
    expect(outcome).toMatchObject({ kind: 'committed', count: '2', refreshed: true });
    expect(outcome?.kind === 'committed' ? outcome.notes?.[0] : '').toContain(
      'ClickHouse cannot lock rows.'
    );
    expect(member.mutation.count.peek()).toBe(0);
    expect(await labels(full)).toEqual([
      { id: 1, label: "it's mine" },
      { id: 2, label: 'b' }
    ]);
    await waitFor(
      () => {
        const facts = member.mutation.facts.peek();
        return facts?.editable === true && facts.rowTokens[0] !== spent;
      },
      { label: 'the read runs again with new tokens', timeoutMs: 15_000 }
    );
  }, 90_000);

  it('a row another session changed sends no write, names the row and keeps the draft', async () => {
    const full = await table('conflict');
    const member = await editableRead(full);
    member.mutation.setCell(tokenAt(member, 1), 'c1', { kind: 'value', text: 'late' });
    await asAdmin(
      `ALTER TABLE ${full} UPDATE label = 'theirs' WHERE id = 2 SETTINGS mutations_sync = 2`
    );
    harness.fakes.mutationReview.answers.push('apply');
    await member.review.review();
    expect(member.review.outcome.peek()).toMatchObject({
      kind: 'rolled-back',
      conflict: true,
      row: '`id` = 2',
      message: expect.stringContaining('nothing was applied')
    });
    expect(member.mutation.count.peek()).toBe(1);
    expect((await labels(full))[1]).toEqual({ id: 2, label: 'theirs' });
  }, 90_000);

  it('a stage the server refuses after another went out ends the batch in part', async () => {
    const full = await table('partial', ", CONSTRAINT no_bad CHECK label != 'bad'");
    const member = await editableRead(full);
    member.mutation.setCell(tokenAt(member, 0), 'c1', { kind: 'value', text: 'mine' });
    const added = member.mutation.addRow();
    if (!('draftId' in added)) throw new Error(added.reason);
    expect(
      member.mutation.setNewValue(added.draftId, fieldOf(member, 'id'), {
        kind: 'value',
        text: '9'
      })
    ).toBeNull();
    expect(
      member.mutation.setNewValue(added.draftId, fieldOf(member, 'label'), {
        kind: 'value',
        text: 'bad'
      })
    ).toBeNull();
    await member.review.applyNow();
    const outcome = member.review.outcome.peek();
    if (outcome?.kind !== 'unknown' || !outcome.partial) throw new Error('no partial outcome');
    expect(outcome.partial.message).toContain('each stage commits on its own');
    expect(outcome.partial.changes.map((change) => [change.kind, change.status])).toEqual([
      ['update', 'applied'],
      ['insert', 'not-applied']
    ]);
    // An INSERT can save a block before its error, so the read after the write decides: the row is
    // not there.
    expect(outcome.partial.changes[1]?.detail).toBe('The new row is not in the table.');
    expect(member.mutation.reloadable.peek()).toBe(false);
    expect(await labels(full)).toEqual([
      { id: 1, label: 'mine' },
      { id: 2, label: 'b' },
      { id: 3, label: 'c' }
    ]);
  }, 90_000);

  it('rows that share a key are read only, with the reason', async () => {
    const full = `${DB}.${t('dupes')}`;
    made.push(full);
    await asAdmin(`DROP TABLE IF EXISTS ${full}`);
    await asAdmin(
      `CREATE TABLE ${full} (id UInt32, label String, ver UInt64) ENGINE = ReplacingMergeTree(ver) ORDER BY id`
    );
    await asAdmin(`INSERT INTO ${full} VALUES (1, 'a', 1), (2, 'b', 1)`);
    // A second part: the merge has not run, so the read shows both versions of id 2.
    await asAdmin(`INSERT INTO ${full} VALUES (2, 'b2', 2)`);
    const member = await editableRead(full);
    const facts = member.mutation.facts.peek();
    if (!facts?.editable) throw new Error('not editable');
    const doubled = facts.rowTokens.filter((token) => facts.rowRefusals?.[token]);
    expect(doubled).toHaveLength(2);
    expect(member.mutation.setCell(doubled[0]!, 'c1', { kind: 'value', text: 'x' })).toBe(
      'Another row has the same key, so this row cannot be found again.'
    );
    expect(
      member.mutation.setCell(tokenAt(member, 0), 'c1', { kind: 'value', text: 'x' })
    ).toBeNull();
    member.mutation.discard();
  }, 90_000);

  it('Run asks before it drops pending edits; Cancel keeps them', async () => {
    const full = await table('leave');
    const member = await editableRead(full);
    member.mutation.setCell(tokenAt(member, 0), 'c1', { kind: 'value', text: 'kept' });
    const asked = harness.fakes.confirm.asked.length;
    harness.fakes.confirm.answer = false;
    member.run();
    await waitFor(() => harness.fakes.confirm.asked.length > asked, { label: 'the question' });
    expect(harness.fakes.confirm.asked.at(-1)?.title).toBe('Pending Grid Changes');
    expect(member.mutation.count.peek()).toBe(1);
    harness.fakes.confirm.answer = true;
    member.mutation.discard();
  }, 90_000);
});
