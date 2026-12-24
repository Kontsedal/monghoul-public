/**
 * The system modals: snippets, hotkeys, report-issue, rename-panel and rename-favourite.
 * `mcpAndUserModals.client.integration.test.ts` takes the other three (`mcpModal`, `userModal`, `roleModal`).
 *
 * These five have almost nothing in common except the mechanism that opens them, which is why
 * they share a file: `openModal()` through `deps.modals.openRegistry`, the path a controller
 * command takes. What differs is where each one's branches live:
 *
 *  - **snippets: S and C.** Real `snippets.*` rows on the sidecar, and the **real formatter**
 *    (Prettier is isomorphic, so `deps.formatter` is production's here, not a stand-in) behind
 *    an 800ms autosave debounce.
 *  - **hotkeys: P and C.** The overrides are a published signal and the four writes are
 *    registered commands (`installPublishedServices()`), and `platform.isMac` decides how a
 *    chord is *formatted*, which decides what the search finds.
 *  - **report-issue: C.** `deps.diagnostics` is handed in per-file: its real implementation
 *    reaches for `navigator`, `window.open` and a Tauri dialog import, so it is a capability
 *    like any other even though `createFakeDeps()` does not fake it by default.
 *  - **rename-panel: S.** A real panel, renamed on the sidecar, with the modal closing itself.
 *  - **rename-favourite: S, plus one F.** A real favourite row, renamed on the sidecar and then
 *    read back out of the SIDEBAR's own section: `favoriteQueries.update` broadcasts nothing, so
 *    the controller's own invalidate-and-refresh is the only thing that makes the rename visible,
 *    and that is what the case asserts. The refusal is F because the procedure is a bare `UPDATE`
 *    with nothing a client can make it reject on.
 *
 * Needs `mongodb-plain` only for the harness's usual boot; nothing here touches Mongo. Run with
 * `bun run test:client:integration`.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import type { editFavoriteQueryModalController } from '@renderer/features/modals/query/editFavoriteQueryModal/editFavoriteQueryModal.controller';
import type { snippetsModalController } from '@renderer/features/modals/query/snippetsModal/snippetsModal.controller';
import type { hotkeysModalController } from '@renderer/features/modals/system/hotkeysModal/hotkeysModal.controller';
import type { renamePanelModalController } from '@renderer/features/modals/system/renamePanelModal/renamePanelModal.controller';
import type { reportIssueModalController } from '@renderer/features/modals/system/reportIssueModal/reportIssueModal.controller';
import type { AppDeps } from '@renderer/platform/deps';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openModal,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import {
  installPublishedServices,
  type PublishedServices
} from '@tests/helpers/client/publishedServices';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

type SnippetsApi = CtrlApi<typeof snippetsModalController>;
type HotkeysApi = CtrlApi<typeof hotkeysModalController>;
type ReportIssueApi = CtrlApi<typeof reportIssueModalController>;
type RenamePanelApi = CtrlApi<typeof renamePanelModalController>;
type EditFavouriteApi = CtrlApi<typeof editFavoriteQueryModalController>;

let harness: IntegrationHarness;
let published: PublishedServices;

const diagnostics = {
  collected: [] as (string | undefined)[],
  downloaded: [] as string[],
  emails: [] as (string | undefined)[],
  failWith: null as Error | null,
  /** What the native save dialog answered — `'cancelled'` is the user dismissing it. */
  downloadOutcome: 'saved' as 'saved' | 'cancelled'
};

const diagnosticsService: AppDeps['diagnostics'] = {
  collect: async (opts) => {
    diagnostics.collected.push(opts?.description);
    if (diagnostics.failWith) throw diagnostics.failWith;
    return { timestamp: 'now', app: 'Monghoul' } as Awaited<
      ReturnType<AppDeps['diagnostics']['collect']>
    >;
  },
  download: async (_bundle, prefix) => {
    diagnostics.downloaded.push(prefix ?? '');
    return diagnostics.downloadOutcome;
  },
  openReportEmail: (description) => {
    diagnostics.emails.push(description);
  }
};

async function closeTopModal(id: string): Promise<void> {
  if (harness.root.api.modal.api.peek() === null) return;
  harness.fakes.deps.modals?.close(id);
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: `${id} disposed` });
}

function wireCalls(path: string): number {
  return harness.faults.observed.filter((op) => op.path === path).length;
}

function lastToast() {
  return harness.fakes.toasts.at(-1);
}

beforeAll(async () => {
  await installModalCatalog();
  published = installPublishedServices();
  harness = await createIntegrationHarness({ deps: { diagnostics: diagnosticsService } });
}, 90_000);

afterEach(async () => {
  // The stack is module-global and `close(id)` pops only that id, so a case that failed before
  // its own close would leave an entry underneath and every later "the modal closed" wait would
  // watch the wrong member (slice 23's lesson).
  harness.fakes.deps.modals?.closeAll();
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the stack empties' });
  harness.faults.clear();
  harness.fakes.reset();
  published.keybindings.setOverrides({});
  published.keybindings.conflicts = [];
  diagnostics.failWith = null;
  diagnostics.collected.length = 0;
  diagnostics.downloaded.length = 0;
  diagnostics.emails.length = 0;
  diagnostics.downloadOutcome = 'saved';
});

afterAll(async () => {
  published?.dispose();
  resetModalCatalog();
  await harness?.dispose();
  await stopSharedSidecar();
});

describe('the snippets modal (S · C)', () => {
  it('selects a snippet, formats it for display, and autosaves an edit', async () => {
    const modal = await openModal<SnippetsApi, 'snippets'>(harness, 'snippets', {});
    await waitFor(() => modal.snippets.peek().length > 0, { label: 'the default snippets load' });
    expect(modal.isLoading.peek()).toBe(false);

    // A snippet nobody knows is not selectable — the guard before the form is touched.
    modal.handleSelect('no-such-snippet');
    expect(modal.selectedId.peek()).toBeNull();

    const first = modal.snippets.peek()[0]!;
    modal.handleSelect(first.id);
    expect(modal.selectedId.peek()).toBe(first.id);
    expect(modal.selectedSnippet.peek()?.id).toBe(first.id);
    // The formatter is production's (Prettier is isomorphic), and its result is display-only:
    // it lands in the form without a write.
    await waitFor(() => modal.editForm.peek().code.length > 0, { label: 'the code is formatted' });
    const savesBefore = wireCalls('snippets.update');

    // A blank name parks the edit rather than saving it — the autosave needs both fields.
    modal.handleUpdateEditForm('name', '   ');
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(wireCalls('snippets.update')).toBe(savesBefore);

    // A real edit: 800ms of quiet, then one write, then the list refreshed through the query
    // the sidebar and the root share.
    modal.handleUpdateEditForm('name', 'Renamed by the sweep');
    modal.handleUpdateEditForm('code', 'db.collection("orders").find(   {} )');
    await waitFor(() => wireCalls('snippets.update') > savesBefore, {
      timeoutMs: 8000,
      label: 'the debounced autosave fires'
    });
    await waitFor(
      () => modal.snippets.peek().find((s) => s.id === first.id)?.name === 'Renamed by the sweep',
      { label: 'the list refreshes off the write' }
    );
    // Prettier rewrote the code before it was stored, and the form shows what was stored.
    const stored = modal.snippets.peek().find((s) => s.id === first.id)!;
    expect(stored.code).toBe(modal.editForm.peek().code);
    expect(stored.code).toContain("db.collection('orders').find({})");

    // A second edit that touches only the NAME: the code is already formatted, so the
    // write-back finds nothing to change and the form is left alone (the other arm of the
    // same guard — an edit that DID reformat is above).
    const saves = wireCalls('snippets.update');
    const settled = modal.editForm.peek().code;
    modal.handleUpdateEditForm('description', 'renamed and described');
    await waitFor(() => wireCalls('snippets.update') > saves, {
      timeoutMs: 8000,
      label: 'the second autosave fires'
    });
    expect(modal.editForm.peek().code).toBe(settled);
  }, 30_000);

  it('drops the display-only formatting when the user types under it', async () => {
    const modal = await openModal<SnippetsApi, 'snippets'>(harness, 'snippets', {});
    await waitFor(() => modal.snippets.peek().length > 0, { label: 'the default snippets load' });
    const target = modal.snippets.peek()[0]!;

    // `handleSelect` formats for display and writes the result back only if the form still
    // holds what it selected. Typing before Prettier resolves is the race it guards against —
    // synchronous here, which is exactly the ordering a fast typist produces.
    modal.handleSelect(target.id);
    modal.handleUpdateEditForm('code', 'typed while prettier was loading');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(modal.editForm.peek().code).toBe('typed while prettier was loading');
  }, 20_000);

  it('adds, sets a default, reorders and removes — each read back off the sidecar', async () => {
    const modal = await openModal<SnippetsApi, 'snippets'>(harness, 'snippets', {});
    await waitFor(() => modal.snippets.peek().length > 0, { label: 'the default snippets load' });
    const before = modal.snippets.peek().length;

    await modal.handleAdd();
    expect(modal.snippets.peek()).toHaveLength(before + 1);
    const added = modal.selectedId.peek()!;
    expect(modal.editForm.peek().name).toBe('New Snippet');

    await modal.handleSetDefault(added);
    await waitFor(
      () => modal.snippets.peek().find((s) => s.id === added)?.isDefaultQuery === true,
      { label: 'the default flag lands' }
    );

    // Reorder: the same id twice is a no-op, and so is an id the list does not hold.
    const reorders = wireCalls('snippets.reorder');
    await modal.handleDragEnd(added, added);
    await modal.handleDragEnd(added, 'ghost-id');
    expect(wireCalls('snippets.reorder')).toBe(reorders);

    const firstId = modal.snippets.peek()[0]!.id;
    await modal.handleDragEnd(added, firstId);
    expect(wireCalls('snippets.reorder')).toBe(reorders + 1);
    await waitFor(() => modal.snippets.peek()[0]?.id === added, { label: 'the new order lands' });

    // **The default snippet cannot be removed, and the refusal says so.** The sidecar throws
    // "Cannot remove the default query snippet" (`snippetsModel.ts`), and the controller restores
    // the selection it cleared and says why, rather than leaving a cleared editor and saying
    // nothing.
    const editedBefore = modal.editForm.peek();
    await modal.handleRemove(added);
    expect(modal.selectedId.peek()).toBe(added);
    expect(modal.editForm.peek()).toEqual(editedBefore);
    // The sidecar's reason travels as the toast's `detail`, under a short message.
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to delete snippet'
    });
    expect(harness.fakes.toasts.at(-1)?.detail).toContain(
      'Cannot remove the default query snippet'
    );
    expect(modal.snippets.peek().some((s) => s.id === added)).toBe(true);

    // Hand the default to another snippet and the removal goes through — this time the editor
    // really is cleared, because the write landed.
    const survivor = modal.snippets.peek().find((s) => s.id !== added)!;
    await modal.handleSetDefault(survivor.id);
    await modal.handleRemove(added);
    await waitFor(() => modal.snippets.peek().every((s) => s.id !== added), {
      label: 'the snippet is gone'
    });
    expect(modal.selectedId.peek()).toBeNull();

    // Removing one that is NOT selected leaves the selection alone.
    modal.handleSelect(modal.snippets.peek()[0]!.id);
    const keep = modal.selectedId.peek();
    const other = modal.snippets.peek()[1]!.id;
    await modal.handleRemove(other);
    expect(modal.selectedId.peek()).toBe(keep);
  }, 30_000);

  it('restores the defaults, in both confirm answers', async () => {
    const modal = await openModal<SnippetsApi, 'snippets'>(harness, 'snippets', {});
    await waitFor(() => modal.snippets.peek().length > 0, { label: 'the default snippets load' });

    await modal.handleAdd();
    const added = modal.selectedId.peek()!;

    harness.fakes.confirm.answer = false;
    await modal.handleResetToDefaults();
    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({ title: 'Restore Default Snippets' });
    expect(wireCalls('snippets.resetToDefaults')).toBe(0);
    expect(modal.selectedId.peek()).toBe(added);

    harness.fakes.confirm.answer = true;
    await modal.handleResetToDefaults();
    expect(wireCalls('snippets.resetToDefaults')).toBe(1);
    expect(lastToast()).toMatchObject({
      level: 'success',
      message: 'Snippets restored to defaults'
    });
    expect(modal.selectedId.peek()).toBeNull();
    await waitFor(() => modal.snippets.peek().every((s) => s.id !== added), {
      label: 'the custom snippet is gone'
    });
  }, 30_000);
});

describe('the hotkeys modal (P · C)', () => {
  it('searches titles, descriptions and the FORMATTED keys', async () => {
    const modal = await openModal<HotkeysApi, 'hotkeys'>(harness, 'hotkeys', {});

    // No query: every group with rows is offered.
    const all = modal.groups.peek();
    expect(all.length).toBeGreaterThan(0);
    const total = all.reduce((sum, group) => sum + group.rows.length, 0);
    expect(total).toBeGreaterThan(10);

    // A title match, and an empty result — the filter drops whole groups.
    modal.search.set('command palette');
    expect(modal.groups.peek().flatMap((g) => g.rows)).not.toHaveLength(0);
    modal.search.set('zzzz-no-such-command');
    expect(modal.groups.peek()).toHaveLength(0);

    // A key match, and it is the formatted chord that is searched: on a non-Mac the modifier
    // renders as 'Ctrl', which is why `platform.isMac` decides what this finds.
    expect(modal.isMac).toBe(false);
    modal.search.set('ctrl');
    expect(modal.groups.peek().length).toBeGreaterThan(0);
    modal.search.set('');
  });

  it('records a chord, commits it through the provider, and resets it again', async () => {
    const modal = await openModal<HotkeysApi, 'hotkeys'>(harness, 'hotkeys', {});
    const row = modal.groups
      .peek()
      .flatMap((g) => g.rows)
      .find((r) => r.editable)!;
    const id = row.command.id;

    // Nothing recorded yet: no conflicts to report.
    expect(modal.conflicts.peek()).toEqual([]);

    modal.startRecording(id);
    expect(modal.recordingId.peek()).toBe(id);
    expect(modal.pendingChord.peek()).toBeNull();
    // A chord with no pending value asks nobody; with one, the provider answers.
    expect(modal.conflicts.peek()).toEqual([]);

    published.keybindings.conflicts = [row.command];
    modal.capturePending({ key: 'k', ctrl: true, shift: true, alt: false, meta: false });
    expect(modal.conflicts.peek()).toEqual([row.command]);

    // Commit: the write goes through the registered command, and the published overrides are
    // what make the row re-derive as customized.
    modal.commit();
    expect(published.keybindings.assigned.at(-1)?.id).toBe(id);
    expect(modal.recordingId.peek()).toBeNull();
    expect(modal.pendingChord.peek()).toBeNull();
    const customized = modal.groups
      .peek()
      .flatMap((g) => g.rows)
      .find((r) => r.command.id === id);
    expect(customized?.customized).toBe(true);

    // Commit with nothing recorded is a no-op that still cancels.
    const assigns = published.keybindings.assigned.length;
    modal.commit();
    expect(published.keybindings.assigned).toHaveLength(assigns);

    // Reset while recording the SAME row cancels the recording; resetting another does not.
    modal.startRecording(id);
    modal.resetBinding(id);
    expect(published.keybindings.resetBindings.at(-1)).toBe(id);
    expect(modal.recordingId.peek()).toBeNull();

    modal.startRecording(id);
    const otherId = modal.groups
      .peek()
      .flatMap((g) => g.rows)
      .find((r) => r.editable && r.command.id !== id)!.command.id;
    modal.resetBinding(otherId);
    expect(modal.recordingId.peek()).toBe(id);

    // Restore defaults with nothing customized does nothing, and asks nothing: the reset above
    // took away the only override.
    expect(modal.customizedCount.peek()).toBe(0);
    await modal.resetAll();
    expect(harness.fakes.confirm.asked).toEqual([]);
    expect(published.keybindings.resetAllCount).toBe(0);
    expect(modal.recordingId.peek()).toBe(id);

    // With one override it asks first, because it throws away every change at once. A no keeps
    // the override and the recording.
    published.keybindings.conflicts = [];
    modal.capturePending({ key: 'k', ctrl: true, shift: true, alt: false, meta: false });
    modal.commit();
    expect(modal.customizedCount.peek()).toBe(1);
    modal.startRecording(id);
    harness.fakes.confirm.answer = false;
    await modal.resetAll();
    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({
      title: 'Restore Default Shortcuts',
      message: 'This will restore the one shortcut you changed to its default.'
    });
    expect(published.keybindings.resetAllCount).toBe(0);
    expect(modal.recordingId.peek()).toBe(id);

    // A yes restores every default and cancels the recording.
    harness.fakes.confirm.answer = true;
    await modal.resetAll();
    expect(published.keybindings.resetAllCount).toBe(1);
    expect(modal.customizedCount.peek()).toBe(0);
    expect(modal.recordingId.peek()).toBeNull();
  });
});

describe('the report-issue modal (C)', () => {
  it('collects diagnostics, copies the address, and cancels both timers on dispose', async () => {
    const modal = await openModal<ReportIssueApi, 'report-issue'>(harness, 'report-issue', {});

    // The failure arm first: the toast is the only trace, and neither flag moves. The error
    // travels as the toast's `detail`, not inside its message.
    diagnostics.failWith = new Error('no logs');
    await modal.downloadDiagnostics();
    expect(lastToast()).toMatchObject({
      level: 'error',
      message: 'Failed to export diagnostics',
      detail: 'no logs'
    });
    expect(modal.exported.peek()).toBe(false);
    expect(modal.exporting.peek()).toBe(false);

    // A CANCELLED save dialog: the bundle was collected and nothing was written, so nothing is
    // claimed: no toast, and the button stays untouched.
    diagnostics.failWith = null;
    diagnostics.downloadOutcome = 'cancelled';
    const beforeCancel = lastToast();
    await modal.downloadDiagnostics();
    expect(diagnostics.downloaded.at(-1)).toBe('monghoul-report');
    expect(modal.exported.peek()).toBe(false);
    expect(lastToast()).toBe(beforeCancel);

    // The success arm: the description is trimmed into the bundle, the download is awaited,
    // and the flag flips.
    diagnostics.downloadOutcome = 'saved';
    modal.description.set('  the sidebar forgets my folders  ');
    await modal.downloadDiagnostics();
    expect(diagnostics.collected.at(-1)).toBe('the sidebar forgets my folders');
    expect(diagnostics.downloaded.at(-1)).toBe('monghoul-report');
    expect(modal.exported.peek()).toBe(true);
    expect(lastToast()).toMatchObject({ level: 'success', message: 'Diagnostics downloaded' });

    await modal.copyEmail();
    expect(harness.fakes.clipboard.written).toEqual(['kontsedalbohdan@gmail.com']);
    expect(modal.emailCopied.peek()).toBe(true);

    modal.openEmail();
    expect(diagnostics.emails.at(-1)).toBe('the sidebar forgets my folders');
    // An empty description is sent as `undefined`, not as ''.
    modal.description.set('   ');
    modal.openEmail();
    expect(diagnostics.emails.at(-1)).toBeUndefined();

    // Close the modal inside both windows (4s and 3s). The dispose hook clears the timers, so
    // the flags stay where they are — if it did not, both would go false under a disposed
    // controller, which is the leak the React version had.
    await closeTopModal('report-issue');
    await new Promise((resolve) => setTimeout(resolve, 4500));
    expect(modal.exported.peek()).toBe(true);
    expect(modal.emailCopied.peek()).toBe(true);
  }, 30_000);

  it('disposes cleanly when nothing was clicked', async () => {
    const modal = await openModal<ReportIssueApi, 'report-issue'>(harness, 'report-issue', {});
    expect(modal.exported.peek()).toBe(false);

    // The other side of both dispose guards: no timer was ever armed, so there is nothing to
    // clear — the ordinary case, and the one a `!== undefined` check exists for.
    await closeTopModal('report-issue');
    expect(harness.fakes.toasts).toHaveLength(0);
  });
});

describe('the rename-panel modal (S · P)', () => {
  it('refuses a blank name, renames the real panel, and closes itself', async () => {
    const shell = await harness.trpc.workspace.getShell.query();
    // `panels` is a RECORD keyed by id, not a list — the shell is a layout tree plus a lookup.
    const panelId = Object.keys(shell.panels)[0]!;

    const modal = await openModal<RenamePanelApi, 'rename-panel'>(harness, 'rename-panel', {
      panelId,
      currentName: shell.panels[panelId]?.name ?? undefined
    });

    // Whitespace only: the button is off AND submit refuses, which are two separate rules —
    // the guard exists because the field can be submitted by Enter.
    modal.name.set('   ');
    expect(modal.canRename.peek()).toBe(false);
    await modal.submit();
    expect(lastToast()).toMatchObject({ level: 'error', message: 'Please enter a panel name' });
    expect(wireCalls('panel.rename')).toBe(0);

    // A name over a hundred characters is refused by the gauge but not by `submit` — the pair
    // is deliberately asymmetric, and this pins which half does what.
    modal.name.set('x'.repeat(101));
    expect(modal.canRename.peek()).toBe(false);

    modal.name.set('  Reports  ');
    expect(modal.canRename.peek()).toBe(true);
    await modal.submit();
    expect(wireCalls('panel.rename')).toBe(1);
    expect(modal.submitting.peek()).toBe(false);
    expect(harness.fakes.modals.closed).toContain('rename-panel');
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the modal disposes'
    });

    // Trimmed, persisted, and the shell the app reads has it.
    const after = await harness.trpc.workspace.getShell.query();
    expect(after.panels[panelId]?.name).toBe('Reports');
  }, 20_000);
});

describe('the rename-favourite modal (S · P)', () => {
  /** A favourite row plus the sidebar section that lists it. */
  async function arrangeFavourite(name: string) {
    const sidebar = harness.root.api.ensureSidebar();
    const favourite = await harness.trpc.favoriteQueries.add.mutate({
      name,
      code: "db.collection('orders').find()"
    });
    // Trap 15 — `favoriteQueries.add` broadcasts nothing, so the list has to be asked.
    await favoriteQueriesQuery.invalidate();
    await waitFor(
      () => sidebar.favoriteQueries.peek().some((row: { id: string }) => row.id === favourite.id),
      { label: 'the favourite in the sidebar' }
    );
    return { sidebar, favourite };
  }

  const open = async (favouriteQueryId: string, currentName: string, currentDescription?: string) =>
    await openModal<EditFavouriteApi, 'edit-favorite'>(harness, 'edit-favorite', {
      favoriteQueryId: favouriteQueryId,
      currentName,
      currentDescription,
      connectionName: 'demo',
      connectionColor: '#38bdf8'
    });

  it('renames a favourite, trims what it sends, and refuses the three names it will not take', async () => {
    const { sidebar, favourite } = await arrangeFavourite('nightly report');
    const modal = await open(favourite.id, 'nightly report');

    // Seeded with the name it already has, which is not a rename.
    expect(modal.newName.peek()).toBe('nightly report');
    expect(modal.canSave.peek()).toBe(false);
    expect(modal.currentName).toBe('nightly report');
    expect(modal.maxNameLength).toBe(200);
    expect(modal.connectionName).toBe('demo');
    expect(modal.connectionColor).toBe('#38bdf8');

    const before = wireCalls('favoriteQueries.update');

    // Whitespace is not a name…
    modal.newName.set('   ');
    expect(modal.canSave.peek()).toBe(false);
    await modal.submit();
    expect(lastToast()).toMatchObject({
      level: 'error',
      message: 'Please enter a name'
    });

    // …and neither is the current name with padding round it, which is what makes the trim
    // load-bearing rather than cosmetic (the database and collection siblings validate the RAW
    // value and would let this through).
    modal.newName.set('  nightly report  ');
    expect(modal.canSave.peek()).toBe(false);
    await modal.submit();
    expect(lastToast()).toMatchObject({
      level: 'error',
      message: 'Nothing to save'
    });

    // Over the cap, refused by the gauge AND by `submit` — Enter can submit past a disabled
    // button, so the second check is not redundant.
    modal.newName.set('x'.repeat(201));
    expect(modal.canSave.peek()).toBe(false);
    await modal.submit();
    expect(lastToast()).toMatchObject({
      level: 'error',
      message: 'Name must be 200 characters or less'
    });
    // Exactly the cap is allowed — the boundary is `>`, not `>=`.
    modal.newName.set('y'.repeat(200));
    expect(modal.canSave.peek()).toBe(true);

    // None of the three reached the wire.
    expect(wireCalls('favoriteQueries.update')).toBe(before);

    // The real rename: the TRIMMED name is what is sent, what is echoed, and what is stored.
    modal.newName.set('  morning report  ');
    const submitting = modal.submit();
    expect(modal.submitting.peek()).toBe(true);
    await submitting;
    expect(modal.submitting.peek()).toBe(false);

    expect(lastToast()).toMatchObject({
      level: 'success',
      message: 'Favorite query saved as "morning report"'
    });
    const rows = await harness.trpc.favoriteQueries.getAll.query();
    expect(rows.find((row) => row.id === favourite.id)?.name).toBe('morning report');

    // And the sidebar's own section shows it, because the CONTROLLER refreshed it: the
    // procedure broadcasts nothing, so nothing else would have.
    await waitFor(
      () =>
        sidebar.favoriteQueries
          .peek()
          .find((row: { id: string; name: string }) => row.id === favourite.id)?.name ===
        'morning report',
      { label: 'the renamed row in the sidebar' }
    );
    expect(harness.fakes.modals.closed).toContain('edit-favorite');
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the modal disposes'
    });
  }, 60_000);

  it('saves a description on its own, then clears it', async () => {
    // The half the modal grew in 1.12.0. The name is untouched throughout, so this also pins
    // that a description-only edit is a real save rather than "nothing changed".
    const { favourite } = await arrangeFavourite('weekly report');
    const modal = await open(favourite.id, 'weekly report');

    modal.newDescription.set('  What the Monday meeting asks for.  ');
    expect(modal.canSave.peek()).toBe(true);
    await modal.submit();

    expect(lastToast()).toMatchObject({ level: 'success', message: 'Favorite query saved' });
    let rows = await harness.trpc.favoriteQueries.getAll.query();
    const saved = rows.find((row) => row.id === favourite.id);
    expect(saved?.description).toBe('What the Monday meeting asks for.');
    // And the name it was opened with is still the name.
    expect(saved?.name).toBe('weekly report');

    // Cleared: the column comes back empty rather than holding a blank string.
    const second = await open(favourite.id, 'weekly report', 'What the Monday meeting asks for.');
    second.newDescription.set('');
    expect(second.canSave.peek()).toBe(true);
    await second.submit();

    rows = await harness.trpc.favoriteQueries.getAll.query();
    expect(rows.find((row) => row.id === favourite.id)?.description).toBeUndefined();
  }, 60_000);

  it('keeps the modal open when the write is refused, and leaves the row alone', async () => {
    const { favourite } = await arrangeFavourite('quarterly report');
    const modal = await open(favourite.id, 'quarterly report');
    modal.newName.set('renamed by a failed write');

    // F — `favoriteQueries.update` has no real failure a client can arrange: the row exists,
    // the name is valid, and the procedure is a bare `UPDATE`.
    harness.faults.failNext('favoriteQueries.update', new Error('database is locked'));
    await modal.submit();

    // `trpcMutation`'s prefix, which is why `submit`'s catch is empty.
    expect(lastToast()).toMatchObject({
      level: 'error',
      message: 'Failed to update favorite',
      detail: 'database is locked'
    });
    expect(modal.submitting.peek()).toBe(false);
    // Still open with the typed name intact, so it can be retried rather than retyped.
    expect(harness.root.api.modal.api.peek()).not.toBeNull();
    expect(modal.newName.peek()).toBe('renamed by a failed write');
    const rows = await harness.trpc.favoriteQueries.getAll.query();
    expect(rows.find((row) => row.id === favourite.id)?.name).toBe('quarterly report');

    // The X closes it without writing anything.
    modal.close();
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the modal disposes'
    });
  }, 60_000);
});
