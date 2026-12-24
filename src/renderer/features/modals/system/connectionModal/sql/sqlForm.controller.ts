/**
 * A SQL connection form for every SQL engine, owned by the modal shell; `createSqlFormController`
 * builds the engine's from its adapter. Every field is one value of `draft` (rules in
 * `sqlForm.draft.ts` with the engine's `SqlFormEngine`). A Test belongs to the draft fingerprint it
 * captured, so an edit to a field it reads resets it to `idle` and a stale success never shows; a
 * Test and a Save block each other; Cancel stops the server operation and keeps the draft. Save
 * needs no Test (a valid offline profile saves); a name or colour change keeps the revision; an
 * overtaken save offers Reload. A stored secret never returns to a box; Apply moves a pasted URL
 * into the draft and clears it.
 */
import { type Ctx, computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { sqlProfileViewQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { refreshSidebarSection } from '@renderer/data/queries/sidebarTree';
import { isLoopbackHost } from '@shared/providers/postgresql/postgresqlConfig';
import type { SecretPresence } from '@shared/providers/providerTypes';
import { createConnectionModalHostKey } from '../connectionModal.hostKey';
import { isStaleSave } from '../connectionModal.profile';
import { tlsStrength, tlsWeakerText } from '../connectionModal.tlsWeaker';
import type { SecretBoxState } from '../connectionModal.types';
import { createConnectionModalWrites } from '../connectionModal.writes';
import {
  applyUrlFields,
  displayOnly,
  editDraft,
  engineFieldsChanged,
  generateSqlName,
  profileInputOf,
  type SqlDraft,
  type SqlFormEngine,
  type SqlFormErrors,
  type SqlFormTab,
  type SqlSecretField,
  type SqlUrlFields,
  seedDraft,
  tabOfErrors,
  validateDraft
} from './sqlForm.draft';
import { createSqlFormTest } from './sqlForm.testRun';
import type { SqlFormTree } from './sqlForm.tree';
import type { AppliedUrl, PasteUrlState, SqlFormProps } from './sqlForm.types';

/** What an engine gives its form: the engine's rules, its URL parser and its tree options. */
export interface SqlFormAdapter {
  engine: SqlFormEngine;
  parseUrl(
    text: string
  ): { ok: true; fields: SqlUrlFields; notes: string[] } | { ok: false; error: string };
  /** The URL the form shows after Apply, with no credential. */
  urlSummary(fields: SqlUrlFields): string;
  /** `ownDatabase` reads the database the form connects to: the tree always shows it. */
  createTree(
    ctx: Ctx,
    connectionId: string | undefined,
    ownDatabase: () => string | undefined
  ): SqlFormTree;
}

const SECRET_FIELDS: readonly SqlSecretField[] = ['password', 'sshPassword'];
const NOTHING_STORED: Record<SqlSecretField, SecretPresence> = {
  password: 'none',
  sshPassword: 'none'
};
const CLOSED_PASTE: PasteUrlState = { open: false, value: '', error: null, returnFocus: false };
/** The box after Apply or Cancel: the focus goes back to Paste URL. */
const DONE_PASTE: PasteUrlState = { ...CLOSED_PASTE, returnFocus: true };

export function createSqlFormController(adapter: SqlFormAdapter) {
  const { engine } = adapter;
  return defineController((ctx, props: SqlFormProps) => {
    const { mode, modalId, profile: view } = props;
    const seed = seedDraft(engine, view, props.carry);
    const draft = signal<SqlDraft>(seed);
    /** The values the form was last seeded with: a Reload compares against them. */
    let seeded = seed;
    const errors = signal<SqlFormErrors>({});
    const formError = signal<string | null>(null);
    const activeTab = signal<SqlFormTab>('general');

    const presence = signal(view?.secrets ?? NOTHING_STORED);
    const cleared = signal<ReadonlySet<SqlSecretField>>(new Set());
    const secrets = computed(() => {
      const state = {} as Record<SqlSecretField, SecretBoxState>;
      for (const field of SECRET_FIELDS) {
        state[field] = cleared.value.has(field) ? 'cleared' : presence.value[field];
      }
      return state;
    });

    /** The stored profile's TLS strength; a Reload reads it again. */
    const storedTls = signal(view ? tlsStrength(view.config.tls.mode) : 0);
    /** A change to a weaker TLS while the saved password stays saved (`connectionModal.tlsWeaker`). */
    const tlsWeaker = computed(() =>
      tlsWeakerText({
        mode,
        passwordKept: secrets.value.password === 'stored',
        savePassword: draft.value.savePassword,
        before: storedTls.value,
        after: tlsStrength(draft.value.tlsMode),
        loopback: isLoopbackHost(draft.value.host)
      })
    );

    function clearSecret(field: SqlSecretField): void {
      draft.set(
        field === 'password'
          ? editDraft(engine, draft.peek(), { password: '' })
          : { ...draft.peek(), sshPassword: '' }
      );
      cleared.set(new Set([...cleared.peek(), field]));
    }

    function undoClearSecret(field: SqlSecretField): void {
      const next = new Set(cleared.peek());
      next.delete(field);
      cleared.set(next);
    }

    const revision = signal(view?.configRevision ?? 1);
    const staleSave = signal(false);
    const reloading = signal(false);
    const profileDeleted = signal(false);

    const hostKey = createConnectionModalHostKey(
      ctx,
      view ? { id: view.id, sshConfig: view.config.ssh } : undefined
    );
    const writes = createConnectionModalWrites(ctx, {
      connectionId: view?.id,
      trustedInput: hostKey.trustedInput,
      revision: () => revision.peek()
    });
    const treeOptions = adapter.createTree(ctx, view?.id, () => draft.value.database || undefined);

    /**
     * Reads the profile again after a stale save and takes it into every field the user did not
     * change since the last seed; the user's edits and Clear presses stay.
     */
    async function reloadProfile(): Promise<void> {
      if (!view || reloading.peek()) return;
      reloading.set(true);
      try {
        const next = await ctx.deps.trpc.providerProfiles.get.query({ connectionId: view.id });
        if (next.availability !== 'available' || next.providerId !== engine.providerId) {
          throw new Error('This version of Monghoul cannot edit this connection.');
        }
        const values = seedDraft(engine, next as typeof view);
        const current = draft.peek();
        const merged = { ...current };
        for (const key of Object.keys(values) as (keyof SqlDraft)[]) {
          if (JSON.stringify(current[key]) === JSON.stringify(seeded[key])) {
            (merged as Record<string, unknown>)[key] = values[key];
          }
        }
        draft.set(merged);
        seeded = values;
        presence.set(next.secrets);
        storedTls.set(tlsStrength(next.config.tls.mode));
        revision.set(next.configRevision);
        hostKey.recorded.set(next.config.ssh?.hostKey ?? null);
        // A Test of an empty box read the stored password, which the reload may have changed, and
        // the fingerprint holds only the draft.
        resetTest();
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

    function update(patch: Partial<SqlDraft>): void {
      draft.set(editDraft(engine, draft.peek(), patch));
      // A field's error goes when the user edits it; the others stay until the next check.
      const keys = Object.keys(patch);
      const current = errors.peek();
      if (keys.some((key) => key in current)) {
        const next = { ...current };
        for (const key of keys) delete next[key as keyof SqlFormErrors];
        errors.set(next);
      }
    }

    async function browseInto(
      fileType: 'ca-certificate' | 'ssh-private-key',
      field: 'caPath' | 'sshPrivateKeyPath'
    ): Promise<void> {
      const path = await ctx.deps.dialog.openFile(fileType);
      if (path) update({ [field]: path });
    }

    const pasteUrl = signal<PasteUrlState>(CLOSED_PASTE);
    const appliedUrl = signal<AppliedUrl | null>(null);

    function openPasteUrl(): void {
      pasteUrl.set({ open: true, value: '', error: null, returnFocus: false });
    }

    function setPasteUrl(value: string): void {
      pasteUrl.set({ open: true, value, error: null, returnFocus: false });
    }

    function cancelPasteUrl(): void {
      pasteUrl.set(DONE_PASTE);
    }

    /**
     * Shows a tab. The focus goes back to Paste URL only right after the box closed: a later
     * return to General does not move the focus.
     */
    function showTab(tab: SqlFormTab): void {
      activeTab.set(tab);
      if (pasteUrl.peek().returnFocus) pasteUrl.set(CLOSED_PASTE);
    }

    /**
     * Moves the URL's fields into the draft and clears the box. A parse error shows inline and
     * names no credential; the URL text goes nowhere else.
     */
    function applyPasteUrl(): void {
      const result = adapter.parseUrl(pasteUrl.peek().value);
      if (!result.ok) {
        pasteUrl.set({ ...pasteUrl.peek(), error: result.error });
        return;
      }
      draft.set(applyUrlFields(engine, draft.peek(), result.fields));
      // A pasted password replaces the stored one, as a typed one does.
      if (result.fields.password !== undefined && cleared.peek().has('password')) {
        undoClearSecret('password');
      }
      errors.set({});
      pasteUrl.set(DONE_PASTE);
      appliedUrl.set({ summary: adapter.urlSummary(result.fields), notes: result.notes });
    }

    const profilesSub = createQuery(ctx, providerProfilesListQuery, { key: () => [] });

    /** The typed name, or one from the endpoint that no other profile has. */
    function effectiveName(): string {
      const typed = draft.peek().name.trim();
      if (typed !== '') return typed;
      const existing = new Set(
        (profilesSub.data.value ?? []).filter((p) => p.id !== view?.id).map((p) => p.name)
      );
      const name = generateSqlName(engine, draft.peek(), existing);
      draft.set({ ...draft.peek(), name });
      return name;
    }

    /** Checks the draft; on an error it shows the first tab that holds one. */
    function check(): boolean {
      const found = validateDraft(engine, draft.peek());
      errors.set(found);
      const tab = tabOfErrors(found);
      if (tab) showTab(tab);
      // The name's error is on no tab: it shows over the tabs.
      return Object.keys(found).length === 0;
    }

    /** A Test and a Save start the same way: the last form error goes, then the draft is checked. */
    function canStart(): boolean {
      if (profileDeleted.peek()) return false;
      formError.set(null);
      return check();
    }

    const saving = signal(false);
    const { isLoading, testState, testConnection, cancelTest, resetTest } = createSqlFormTest(ctx, {
      engine,
      draft,
      cleared,
      saving,
      canStart,
      hostKey,
      writes
    });

    async function submit(event?: { preventDefault(): void }): Promise<void> {
      event?.preventDefault();
      if (isLoading.peek() || !canStart()) return;
      const name = effectiveName();
      const current = draft.peek();
      const input = profileInputOf(engine, current, cleared.peek(), name);
      saving.set(true);
      try {
        if (!view) {
          const created = await writes.addConnection.run(input);
          if (await treeOptions.save(created.id)) {
            ctx.deps.toast.success(`Connection "${name}" added successfully`);
          }
        } else {
          const noHostKey = hostKey.trustedInput().trustedHostKey === undefined;
          if (displayOnly(current, seeded, cleared.peek()) && noHostKey) {
            await writes.saveDisplay.run({ connectionId: view.id, name, color: input.color });
          } else {
            await writes.editConnection.run({ id: view.id, input });
          }
          if (await treeOptions.save(view.id)) {
            ctx.deps.toast.success(`Connection "${name}" updated successfully`);
          }
        }
        // The summaries and the sidebar's connections section read again before the close.
        await bindFor(ctx.deps.trpc, profilesQuery).invalidate();
        // The hover card and the editor's options read the profile's view.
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
      providerId: engine.providerId,
      engine,
      mode,
      modalId,
      draft,
      update,
      errors,
      formError,
      tlsWeaker,
      activeTab,
      showTab,
      secrets,
      clearSecret,
      undoClearSecret,
      recordedHostKey: hostKey.recorded,
      forgetHostKey: hostKey.forget,
      browseCaFile: () => browseInto('ca-certificate', 'caPath'),
      browseSshKey: () => browseInto('ssh-private-key', 'sshPrivateKeyPath'),
      pasteUrl,
      openPasteUrl,
      setPasteUrl,
      cancelPasteUrl,
      applyPasteUrl,
      appliedUrl,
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
      tree: treeOptions.tree,
      updateTree: treeOptions.updateTree,
      treeFilter: treeOptions.treeFilter,
      /** The shell's question before a Database type switch: did the user change a field? */
      hasEngineChanges: () => engineFieldsChanged(draft.peek(), seeded) || cleared.peek().size > 0,
      /** The name and color a Database type switch keeps. */
      carry: () => ({ name: draft.peek().name, color: draft.peek().color })
    };
  });
}
