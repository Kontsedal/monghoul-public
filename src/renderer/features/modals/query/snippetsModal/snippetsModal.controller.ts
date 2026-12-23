/**
 * The snippets manager.
 *
 * - `deps.confirm` resolves false when its bridge is not mounted, never "go ahead".
 * - `deps.formatter` keeps Prettier behind an interface, so tests need no module mock and the
 *   controller does not decide to load a bundle.
 * - Autosave is `debounced(editForm, 800)` and one effect. The handlers that must not let a pending
 *   save land call `pendingSave.cancel()`. `userEdited` is a plain `let`, so writing the formatted
 *   code back does not re-trigger the effect.
 * - `snippets.getAll` is the same query the root and Sidebar read. Every write invalidates it
 *   directly.
 * - Every write toasts on rejection, and `remove` restores the selection when refused: a silent
 *   failed autosave looks saved while the user keeps typing.
 * - Autosave needs a non-blank name and code. An unformattable snippet is saved as typed.
 */

import {
  computed,
  createMutation,
  createQuery,
  debounced,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { snippetsQuery } from '@renderer/data/queries/snippets';
import { savedCredentialNotice } from '@renderer/data/writes/savedQueryCredentials';
import type { Snippet, SnippetEditForm, SnippetsModalProps } from './snippetsModal.types';

/** How long the edit form must sit still before an autosave fires. */
const AUTOSAVE_DEBOUNCE_MS = 800;

const EMPTY_FORM: SnippetEditForm = { name: '', description: '', code: '' };

const NEW_SNIPPET = {
  name: 'New Snippet',
  description: '',
  code: "db.collection('{{collectionName}}').find({})"
};

export const snippetsModalController = defineController((ctx, _props: SnippetsModalProps) => {
  const snippetsSub = createQuery(ctx, snippetsQuery, { key: () => [] as [] });
  const snippets = computed<Snippet[]>(() => snippetsSub.data.value ?? []);
  const selectedId = signal<string | null>(null);
  const editForm = signal<SnippetEditForm>(EMPTY_FORM);

  /** Not a signal: nothing renders it, and it must not re-trigger the autosave. */
  let userEdited = false;

  /**
   * Snippets already warned about in this modal session, so the debounced autosave warns once per
   * snippet about a stored credential. Reopening the modal warns again.
   */
  const warnedAboutCredential = new Set<string>();

  const selectedSnippet = computed<Snippet | null>(
    () => snippets.value.find((snippet) => snippet.id === selectedId.value) ?? null
  );

  const pendingSave = debounced(editForm, AUTOSAVE_DEBOUNCE_MS);
  ctx.onDispose(() => pendingSave.dispose());

  // No `onError` toast on any of these — the failures are reported by `reportFailure` below.
  const add = createMutation(ctx, {
    id: 'snippets.add',
    mutate: (vars: { name: string; description: string; code: string }, { signal }) =>
      ctx.deps.trpc.snippets.add.mutate(vars, { signal })
  });

  const update = createMutation(ctx, {
    id: 'snippets.update',
    mutate: (
      vars: {
        id: string;
        name?: string;
        description?: string;
        code?: string;
        isDefaultQuery?: boolean;
      },
      { signal }
    ) => ctx.deps.trpc.snippets.update.mutate(vars, { signal })
  });

  const remove = createMutation(ctx, {
    id: 'snippets.remove',
    mutate: (id: string, { signal }) => ctx.deps.trpc.snippets.remove.mutate(id, { signal })
  });

  const reorder = createMutation(ctx, {
    id: 'snippets.reorder',
    mutate: (vars: { ids: string[] }, { signal }) =>
      ctx.deps.trpc.snippets.reorder.mutate(vars, { signal })
  });

  const resetToDefaults = createMutation(ctx, {
    id: 'snippets.resetToDefaults',
    mutate: (_vars: undefined, { signal }) =>
      ctx.deps.trpc.snippets.resetToDefaults.mutate(undefined, { signal })
  });

  /** Every write invalidates the `snippets.getAll` the sidebar and root read. */
  async function refreshSnippets(): Promise<void> {
    await bindFor(ctx.deps.trpc, snippetsQuery).invalidate();
  }

  /** Say what went wrong. Every write below routes its rejection through here. */
  function reportFailure(what: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    ctx.deps.toast.error(`${what}`, { detail: message });
  }

  async function autosave(id: string, form: SnippetEditForm): Promise<void> {
    let code = form.code.trim();
    try {
      code = await ctx.deps.formatter.format(code);
    } catch {
      // Unformattable — save what the user typed.
    }
    // Write the formatted code back so the editor shows what was stored. Cannot re-trigger a save:
    // `userEdited` was cleared before this ran.
    if (editForm.value.code !== code) editForm.set({ ...editForm.value, code });

    try {
      await update.run({
        id,
        name: form.name.trim(),
        description: form.description.trim(),
        code
      });
      await refreshSnippets();
      // After the save, so it describes what is on disk rather than what was about to be.
      const notice = savedCredentialNotice('snippet', code);
      if (notice && !warnedAboutCredential.has(id)) {
        warnedAboutCredential.add(id);
        ctx.deps.toast.warning(notice);
      }
    } catch (error) {
      reportFailure('Failed to save snippet', error);
    }
  }

  ctx.effect(() => {
    const form = pendingSave.value;
    const id = selectedId.value;
    if (id === null || !userEdited) return;
    if (!form.name.trim() || !form.code.trim()) return;
    userEdited = false;
    void autosave(id, form);
  });

  function handleSelect(id: string): void {
    const snippet = snippets.value.find((entry) => entry.id === id);
    if (!snippet) return;
    pendingSave.cancel();
    userEdited = false;
    selectedId.set(id);
    editForm.set({ name: snippet.name, description: snippet.description, code: snippet.code });

    // Formatted for display only, never written back to the server. Dropped if the user typed, or
    // moved on, while Prettier was loading.
    ctx.deps.formatter
      .format(snippet.code)
      .then((formatted) => {
        if (editForm.value.code === snippet.code) {
          editForm.set({ ...editForm.value, code: formatted });
        }
      })
      .catch(() => {});
  }

  function handleUpdateEditForm(field: keyof SnippetEditForm, value: string): void {
    editForm.set({ ...editForm.value, [field]: value });
    userEdited = true;
  }

  async function handleAdd(): Promise<void> {
    try {
      const snippet = await add.run(NEW_SNIPPET);
      await refreshSnippets();
      userEdited = false;
      selectedId.set(snippet.id);
      editForm.set({ name: snippet.name, description: snippet.description, code: snippet.code });
    } catch (error) {
      reportFailure('Failed to add snippet', error);
    }
  }

  async function handleRemove(id: string): Promise<void> {
    // Clear the selection first: waiting for the server would leave the editor showing a snippet
    // that is already on its way out.
    const restore = selectedId.value === id ? { id, form: editForm.value } : null;
    if (restore) {
      pendingSave.cancel();
      userEdited = false;
      selectedId.set(null);
      editForm.set(EMPTY_FORM);
    }
    try {
      await remove.run(id);
      await refreshSnippets();
    } catch (error) {
      // The sidecar refuses to delete the default-query snippet. Clearing the pane up front is
      // right for a delete that lands, but it makes a REFUSED one look like it worked: the editor
      // goes blank, the row stays in the list, and nothing says why.
      if (restore) {
        selectedId.set(restore.id);
        editForm.set(restore.form);
      }
      reportFailure('Failed to delete snippet', error);
    }
  }

  async function handleSetDefault(id: string): Promise<void> {
    try {
      await update.run({ id, isDefaultQuery: true });
      await refreshSnippets();
    } catch (error) {
      reportFailure('Failed to set the default query', error);
    }
  }

  async function handleDragEnd(activeId: string, overId: string): Promise<void> {
    if (activeId === overId) return;
    const ids = snippets.value.map((snippet) => snippet.id);
    const from = ids.indexOf(activeId);
    const to = ids.indexOf(overId);
    if (from < 0 || to < 0) return;
    ids.splice(from, 1);
    ids.splice(to, 0, activeId);
    try {
      await reorder.run({ ids });
      await refreshSnippets();
    } catch (error) {
      reportFailure('Failed to reorder snippets', error);
    }
  }

  async function handleResetToDefaults(): Promise<void> {
    const confirmed = await ctx.deps.confirm.ask({
      title: 'Restore Default Snippets',
      message:
        'This will replace all your custom snippets with the defaults. This cannot be undone.',
      confirmLabel: 'Restore',
      variant: 'danger'
    });
    if (!confirmed) return;

    pendingSave.cancel();
    userEdited = false;
    try {
      // No argument: olas narrows `run` to zero-arg when the variables type is `undefined`, which
      // `snippets.resetToDefaults` takes.
      await resetToDefaults.run();
      await refreshSnippets();
      selectedId.set(null);
      editForm.set(EMPTY_FORM);
      ctx.deps.toast.success('Snippets restored to defaults');
    } catch (error) {
      reportFailure('Failed to restore the default snippets', error);
    }
  }

  return {
    isLoading: snippetsSub.isLoading,
    snippets,
    selectedId,
    selectedSnippet,
    editForm,

    handleSelect,
    handleUpdateEditForm,
    handleAdd,
    handleRemove,
    handleSetDefault,
    handleDragEnd,
    handleResetToDefaults
  };
});
