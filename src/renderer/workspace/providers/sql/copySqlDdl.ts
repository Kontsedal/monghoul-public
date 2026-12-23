/**
 * Copy DDL on a SQL relation's tree row or pin: read `providerCatalog.ddl`
 * for the captured target, and write the text to the clipboard. A profile that saves no password
 * asks for it once and reads again. Each outcome has its toast: copied, copied but cut at the
 * cap, or why not. Nothing is copied in part without saying so. It is a read, so a protected
 * profile and a read-only grant copy too. A SQLite object reads `providerCatalog.sqliteDdl`, the
 * text the file keeps.
 */

import { catalogErrorCode } from '@renderer/data/queries/catalog/postgresqlCatalog';
import type { AppDeps } from '@renderer/platform/deps';
import { refusedPasswordText } from '../passwordRefusal';
import { askSessionPassword } from '../sessionPassword';

export type SqlDdlInput =
  | Parameters<AppDeps['trpc']['providerCatalog']['ddl']['query']>[0]
  | ({ providerId: 'sqlite' } & Parameters<
      AppDeps['trpc']['providerCatalog']['sqliteDdl']['query']
    >[0]);

export const COPIED_DDL_TEXT = 'Copied DDL';
export const COPIED_CUT_DDL_TEXT = 'Copied DDL, cut at 1 MiB';
export const DDL_FAILED_TEXT = 'Could not read the DDL';

export async function copySqlDdl(
  deps: Pick<AppDeps, 'trpc' | 'clipboard' | 'toast' | 'passwordPrompt'>,
  input: SqlDdlInput,
  profile: { id: string; name: string; configRevision: number } | undefined
): Promise<void> {
  const read = () =>
    input.providerId === 'sqlite'
      ? deps.trpc.providerCatalog.sqliteDdl.query({
          connectionId: input.connectionId,
          locator: input.locator
        })
      : deps.trpc.providerCatalog.ddl.query(input);
  let ddl: Awaited<ReturnType<typeof read>>;
  try {
    ddl = await read();
  } catch (error) {
    if (catalogErrorCode(error) !== 'PASSWORD_REQUIRED' || !profile) {
      deps.toast.error(DDL_FAILED_TEXT, { detail: messageOf(error) });
      return;
    }
    if (!(await askSessionPassword(deps, profile, refusedPasswordText(error)))) return;
    try {
      ddl = await read();
    } catch (again) {
      deps.toast.error(DDL_FAILED_TEXT, { detail: messageOf(again) });
      return;
    }
  }
  if (ddl.text.trim() === '') {
    deps.toast.error(DDL_FAILED_TEXT, { detail: 'The server gave no CREATE text.' });
    return;
  }
  try {
    await deps.clipboard.writeText(ddl.text);
    deps.toast.success(ddl.truncated ? COPIED_CUT_DDL_TEXT : COPIED_DDL_TEXT);
  } catch {
    deps.toast.error('Failed to copy to clipboard');
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
