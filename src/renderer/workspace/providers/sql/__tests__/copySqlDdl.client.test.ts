import {
  COPIED_CUT_DDL_TEXT,
  COPIED_DDL_TEXT,
  copySqlDdl,
  DDL_FAILED_TEXT
} from '@renderer/workspace/providers/sql/copySqlDdl';
import { describe, expect, it, vi } from 'vitest';

/**
 * Copy DDL on a SQL tree row: the text goes to the clipboard with a toast for each outcome, and a
 * profile that saves no password asks once and reads again.
 */

const INPUT = {
  connectionId: 'pg1',
  providerId: 'postgresql',
  locator: {
    version: 1,
    providerId: 'postgresql',
    kind: 'table',
    database: 'shop',
    schema: 'sales',
    name: 'orders'
  }
} as never;

const PROFILE = { id: 'pg1', name: 'Analytics', configRevision: 2 };

function setup(answers: Array<() => Promise<unknown>>, password: string | null = 'secret') {
  const copied: string[] = [];
  const query = vi.fn(() => answers.shift()!());
  const deps = {
    trpc: {
      providerCatalog: { ddl: { query } },
      providerProfiles: { setSessionPassword: { mutate: vi.fn(async () => undefined) } }
    },
    clipboard: { writeText: async (text: string) => void copied.push(text) },
    toast: { success: vi.fn(), error: vi.fn() },
    passwordPrompt: { ask: vi.fn(async () => password) }
  };
  return { deps, copied, query };
}

const passwordRequired = () => Promise.reject(new Error('PASSWORD_REQUIRED'));

describe('copySqlDdl', () => {
  it('copies the text and says so; a cut text says it was cut', async () => {
    const whole = setup([async () => ({ text: 'CREATE TABLE t ();', truncated: false })]);
    await copySqlDdl(whole.deps as never, INPUT, PROFILE);
    expect(whole.copied).toEqual(['CREATE TABLE t ();']);
    expect(whole.deps.toast.success).toHaveBeenCalledWith(COPIED_DDL_TEXT);
    const cut = setup([async () => ({ text: 'CREATE', truncated: true })]);
    await copySqlDdl(cut.deps as never, INPUT, PROFILE);
    expect(cut.deps.toast.success).toHaveBeenCalledWith(COPIED_CUT_DDL_TEXT);
  });

  it('an empty CREATE text copies nothing and says why', async () => {
    const { deps, copied } = setup([async () => ({ text: '  ', truncated: false })]);
    await copySqlDdl(deps as never, INPUT, PROFILE);
    expect(copied).toEqual([]);
    expect(deps.toast.error).toHaveBeenCalledWith(DDL_FAILED_TEXT, {
      detail: 'The server gave no CREATE text.'
    });
  });

  it('a refused read copies nothing and says why', async () => {
    const { deps, copied } = setup([() => Promise.reject(new Error('permission denied'))]);
    await copySqlDdl(deps as never, INPUT, PROFILE);
    expect(copied).toEqual([]);
    expect(deps.toast.error).toHaveBeenCalledWith(DDL_FAILED_TEXT, {
      detail: 'permission denied'
    });
  });

  it('asks the password once and reads again; a cancelled prompt copies nothing', async () => {
    const asked = setup([passwordRequired, async () => ({ text: 'CREATE', truncated: false })]);
    await copySqlDdl(asked.deps as never, INPUT, PROFILE);
    expect(asked.deps.passwordPrompt.ask).toHaveBeenCalledTimes(1);
    expect(asked.query).toHaveBeenCalledTimes(2);
    expect(asked.copied).toEqual(['CREATE']);
    const cancelled = setup([passwordRequired], null);
    await copySqlDdl(cancelled.deps as never, INPUT, PROFILE);
    expect(cancelled.copied).toEqual([]);
    expect(cancelled.query).toHaveBeenCalledTimes(1);
  });
});
