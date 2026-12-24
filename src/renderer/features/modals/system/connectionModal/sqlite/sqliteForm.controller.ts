/**
 * The SQLite connection form, owned by the modal shell while the Database type is SQLite. Open file
 * and New file show the host's dialog and keep its path and grant; requests send the grant, never
 * the path, and an edit sends no grant until another file is picked. Tests work as the network SQL
 * form's (fingerprinted, reset by an edit, Cancel stops the operation); a new file's test says the
 * save creates it. A name or colour change keeps the revision; an overtaken save offers Reload,
 * keeping the user's edits.
 */
import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { sqlProfileViewQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { refreshSidebarSection } from '@renderer/data/queries/sidebarTree';
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqliteProfileView } from '@shared/providers/sqlite/sqliteProfile';
import { isStaleSave } from '../connectionModal.profile';
import { createConnectionModalWrites } from '../connectionModal.writes';
import {
  type SqliteDraft,
  type SqliteFormErrors,
  seedSqliteDraft,
  sqliteDisplayOnly,
  sqliteEngineFieldsChanged,
  sqliteFingerprintOf,
  sqliteNameOf,
  sqliteRequestOf,
  validateSqliteDraft
} from './sqliteForm.draft';

export type SqliteFormTab = 'general' | 'advanced';

/** A Test's state; its answer belongs to the draft it captured (`fingerprint`). */
export type SqliteTestState =
  | { status: 'idle' }
  | { status: 'testing'; fingerprint: string }
  | { status: 'succeeded'; fingerprint: string; text: string }
  | { status: 'failed'; fingerprint: string; message: string }
  | { status: 'cancelled'; fingerprint: string };

export interface SqliteFormProps {
  mode: 'add' | 'edit';
  modalId: string;
  profile?: SqliteProfileView;
  carry?: { name: string; color: string };
}

/** A file size in words: `1.2 MB`. */
function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

export const sqliteFormController = defineController((ctx, props: SqliteFormProps) => {
  const { mode, modalId, profile: view } = props;
  const seed = seedSqliteDraft(view, props.carry);
  const draft = signal<SqliteDraft>(seed);
  let seeded = seed;
  const errors = signal<SqliteFormErrors>({});
  const formError = signal<string | null>(null);
  const activeTab = signal<SqliteFormTab>('general');

  const revision = signal(view?.configRevision ?? 1);
  const staleSave = signal(false);
  const reloading = signal(false);
  const profileDeleted = signal(false);

  const writes = createConnectionModalWrites(ctx, {
    connectionId: view?.id,
    trustedInput: () => ({}),
    revision: () => revision.peek()
  });

  function update(patch: Partial<SqliteDraft>): void {
    draft.set({ ...draft.peek(), ...patch });
    const keys = Object.keys(patch);
    const current = errors.peek();
    if (keys.some((key) => key in current)) {
      const next = { ...current };
      for (const key of keys) delete next[key as keyof SqliteFormErrors];
      errors.set(next);
    }
  }

  /**
   * The folder of a picked file, which SQLite writes its `-journal`, `-wal` and `-shm` files into.
   * The Mac App Store build asks the user to allow it (`dialogService.folderAccess`); every other
   * build answers at once. The file is kept only when the folder is allowed, because the sidecar
   * cannot open the database without it.
   */
  async function allowFolder(path: string): Promise<boolean> {
    const access = await ctx.deps.dialog.folderAccess(path);
    if (access === 'granted') return true;
    const folder = path.slice(0, Math.max(path.lastIndexOf('/'), 0)) || '/';
    errors.set({
      ...errors.peek(),
      file:
        access === 'other-folder'
          ? `Allow the folder that holds the file: ${folder}`
          : 'Monghoul needs access to the folder of the file. Pick the file again and allow its folder.'
    });
    return false;
  }

  /** Open file: an existing database, through the host's open dialog. A cancel changes nothing. */
  async function openFile(): Promise<void> {
    const picked = await ctx.deps.dialog.openFileGrant('sqlite');
    if (!picked || !(await allowFolder(picked.path))) return;
    update({ file: { path: picked.path, grant: picked.grant, intent: 'open' } });
  }

  /** New file: a new database the save makes, through the host's save dialog. */
  async function newFile(): Promise<void> {
    const name = draft.peek().name.trim() || 'database';
    const picked = await ctx.deps.dialog.saveFileGrant('sqlite', name);
    if (!picked || !(await allowFolder(picked.path))) return;
    update({ file: { path: picked.path, grant: picked.grant, intent: 'create' } });
  }

  /** Reads the profile again after a stale save; the fields the user edited stay. */
  async function reloadProfile(): Promise<void> {
    if (!view || reloading.peek()) return;
    reloading.set(true);
    try {
      const next = await ctx.deps.trpc.providerProfiles.get.query({ connectionId: view.id });
      if (next.availability !== 'available' || next.providerId !== SQLITE_PROVIDER_ID) {
        throw new Error('This version of Monghoul cannot edit this connection.');
      }
      const values = seedSqliteDraft(next);
      const current = draft.peek();
      const merged = { ...current };
      for (const key of Object.keys(values) as (keyof SqliteDraft)[]) {
        if (JSON.stringify(current[key]) === JSON.stringify(seeded[key])) {
          (merged as Record<string, unknown>)[key] = values[key];
        }
      }
      draft.set(merged);
      seeded = values;
      revision.set(next.configRevision);
      test.set({ status: 'idle' });
      staleSave.set(false);
    } catch (error) {
      if ((error as { data?: { code?: string } } | null)?.data?.code === 'NOT_FOUND') {
        profileDeleted.set(true);
        staleSave.set(false);
        return;
      }
      ctx.deps.toast.error('Could not reload the connection', {
        detail: error instanceof Error ? error.message : undefined
      });
    } finally {
      reloading.set(false);
    }
  }

  const profilesSub = createQuery(ctx, providerProfilesListQuery, { key: () => [] });

  /** The typed name, or the file's base name that no other profile has. */
  function effectiveName(): string {
    const taken = new Set(
      (profilesSub.data.value ?? []).filter((p) => p.id !== view?.id).map((p) => p.name)
    );
    const name = sqliteNameOf(draft.peek(), taken);
    if (draft.peek().name.trim() === '') draft.set({ ...draft.peek(), name });
    return name;
  }

  function check(): boolean {
    const found = validateSqliteDraft(draft.peek());
    errors.set(found);
    // The first tab that holds an error shows; the name's error is over the tabs.
    if (found.file) activeTab.set('general');
    else if (found.queryTimeoutSeconds || found.resultCap) activeTab.set('advanced');
    return Object.keys(found).length === 0;
  }

  const test = signal<SqliteTestState>({ status: 'idle' });
  const fingerprint = computed(() => sqliteFingerprintOf(draft.value));
  const testState = computed<SqliteTestState>(() => {
    const state = test.value;
    if (state.status === 'idle' || state.status === 'testing') return state;
    return state.fingerprint === fingerprint.value ? state : { status: 'idle' };
  });
  let running: { operationId: string } | null = null;
  const saving = signal(false);
  const isLoading = computed(() => test.value.status === 'testing' || saving.value);

  async function testConnection(): Promise<void> {
    if (isLoading.peek() || profileDeleted.peek()) return;
    formError.set(null);
    if (!check()) return;
    const tested = draft.peek();
    const testedFingerprint = sqliteFingerprintOf(tested);
    const attempt = { operationId: crypto.randomUUID() };
    running = attempt;
    test.set({ status: 'testing', fingerprint: testedFingerprint });
    try {
      const answer = await writes.testSqlite.run({
        operationId: attempt.operationId,
        profile: sqliteRequestOf(tested, tested.name.trim() || 'SQLite')
      });
      if (running !== attempt) return;
      test.set({
        status: 'succeeded',
        fingerprint: testedFingerprint,
        text: answer.newFile
          ? 'A new database file is made when you save.'
          : `Opened: SQLite ${answer.sqliteVersion}, ${sizeText(answer.fileBytes)}`
      });
    } catch (error) {
      if (running !== attempt) return;
      test.set({
        status: 'failed',
        fingerprint: testedFingerprint,
        message: error instanceof Error ? error.message : 'The test failed.'
      });
    } finally {
      if (running === attempt) running = null;
    }
  }

  // A close while a Test runs stops the server's operation too.
  ctx.onDispose(() => {
    const attempt = running;
    running = null;
    if (attempt) {
      void ctx.deps.trpc.operations.cancelTask
        .mutate({ operationId: attempt.operationId })
        .catch(() => {});
    }
  });

  function cancelTest(): void {
    const attempt = running;
    const state = test.peek();
    if (!attempt || state.status !== 'testing') return;
    running = null;
    void writes.cancelTask.run({ operationId: attempt.operationId }).catch(() => {});
    test.set({ status: 'cancelled', fingerprint: state.fingerprint });
  }

  async function submit(event?: { preventDefault(): void }): Promise<void> {
    event?.preventDefault();
    if (isLoading.peek() || profileDeleted.peek()) return;
    formError.set(null);
    if (!check()) return;
    const name = effectiveName();
    const current = draft.peek();
    const request = sqliteRequestOf(current, name);
    saving.set(true);
    try {
      if (!view) {
        await writes.addConnection.run(request);
        ctx.deps.toast.success(`Connection "${name}" added successfully`);
      } else {
        if (sqliteDisplayOnly(current, seeded)) {
          await writes.saveDisplay.run({ connectionId: view.id, name, color: request.color });
        } else {
          await writes.editConnection.run({ id: view.id, input: request });
        }
        ctx.deps.toast.success(`Connection "${name}" updated successfully`);
      }
      await bindFor(ctx.deps.trpc, profilesQuery).invalidate();
      if (view) await bindFor(ctx.deps.trpc, sqlProfileViewQuery).invalidate(view.id);
      await refreshSidebarSection(ctx.deps.trpc, 'connections');
      ctx.deps.modals.close(modalId);
    } catch (error) {
      if (isStaleSave(error)) {
        staleSave.set(true);
        return;
      }
      formError.set(error instanceof Error ? error.message : 'The connection was not saved.');
    } finally {
      saving.set(false);
    }
  }

  function cancel(): void {
    ctx.deps.modals.close(modalId);
  }

  return {
    providerId: SQLITE_PROVIDER_ID,
    mode,
    modalId,
    draft,
    update,
    errors,
    formError,
    activeTab,
    showTab: (tab: SqliteFormTab) => activeTab.set(tab),
    openFile,
    newFile,
    testState,
    testConnection,
    cancelTest,
    isLoading,
    saving,
    submit,
    cancel,
    staleSave,
    reloading,
    profileDeleted,
    reloadProfile,
    /** The shell's question before a Database type switch: did the user change a field? */
    hasEngineChanges: () => sqliteEngineFieldsChanged(draft.peek(), seeded),
    /** The name and color a Database type switch keeps. */
    carry: () => ({ name: draft.peek().name, color: draft.peek().color })
  };
});
