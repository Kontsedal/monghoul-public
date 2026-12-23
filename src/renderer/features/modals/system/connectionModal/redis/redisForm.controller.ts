/**
 * The Redis connection form, owned by the modal shell while the Database type is Redis: a trimmed
 * copy of `sql/sqlForm.controller.ts` with its own draft (`redisForm.draft.ts`) and no tree options
 * (separator, scan batch and database list are profile fields). Same rules: a Test belongs to the
 * draft fingerprint it captured, so an edit to a field it reads resets it to `idle`; a Test and a
 * Save block each other; Cancel stops the server operation and keeps the draft. Save needs no Test;
 * a name or colour change keeps the revision; an overtaken save offers Reload. A stored secret
 * never returns to a box, and Apply moves a pasted URL's fields into the draft and clears it.
 */
import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { sqlProfileViewQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { refreshSidebarSection } from '@renderer/data/queries/sidebarTree';
import type { SecretPresence } from '@shared/providers/providerTypes';
import type { RedisProfileView, RedisSecretField } from '@shared/providers/redis/redisProfile';
import { parseRedisUrl, redisUrlSummary } from '@shared/providers/redis/redisUrl';
import { createConnectionModalHostKey } from '../connectionModal.hostKey';
import { isStaleSave } from '../connectionModal.profile';
import { tlsStrength, tlsWeakerText } from '../connectionModal.tlsWeaker';
import type { SecretBoxState } from '../connectionModal.types';
import { createConnectionModalWrites } from '../connectionModal.writes';
import type { AppliedUrl, PasteUrlState } from '../sql/sqlForm.types';
import {
  applyRedisUrl,
  editRedisDraft,
  generateRedisName,
  isLoopbackHost,
  type RedisDraft,
  type RedisFormErrors,
  type RedisFormTab,
  redisEngineFieldsChanged,
  redisFingerprintOf,
  redisProfileInputOf,
  seedRedisDraft,
  shownErrors,
  tabOfRedisErrors,
  validateRedisDraft
} from './redisForm.draft';
import type { RedisFormProps, RedisTestAnswer, RedisTestState } from './redisForm.types';

const SECRET_FIELDS: readonly RedisSecretField[] = ['password', 'sshPassword'];
const NOTHING_STORED: Record<RedisSecretField, SecretPresence> = {
  password: 'none',
  sshPassword: 'none'
};
const CLOSED_PASTE: PasteUrlState = { open: false, value: '', error: null, returnFocus: false };
const DONE_PASTE: PasteUrlState = { ...CLOSED_PASTE, returnFocus: true };

/** The file dialog of each path field: the certificate and key files reuse the CA dialog. */
const FILE_TYPES = {
  caPath: 'ca-certificate',
  clientCertPath: 'ca-certificate',
  clientKeyPath: 'ca-certificate',
  sshPrivateKeyPath: 'ssh-private-key'
} as const;

export const redisFormController = defineController((ctx, props: RedisFormProps) => {
  const { mode, modalId, profile: view } = props;
  const seed = seedRedisDraft(view, props.carry);
  const draft = signal<RedisDraft>(seed);
  /** The values the form was last seeded with: a Reload compares against them. */
  let seeded = seed;
  const errors = signal<RedisFormErrors>({});
  const formError = signal<string | null>(null);
  const activeTab = signal<RedisFormTab>('general');

  const presence = signal(view?.secrets ?? NOTHING_STORED);
  const cleared = signal<ReadonlySet<RedisSecretField>>(new Set());
  const secrets = computed(() => {
    const state = {} as Record<RedisSecretField, SecretBoxState>;
    for (const field of SECRET_FIELDS) {
      state[field] = cleared.value.has(field) ? 'cleared' : presence.value[field];
    }
    return state;
  });

  /** The stored profile's TLS strength; a Reload reads it again. */
  const storedTls = signal(
    view ? tlsStrength(view.config.tls.mode, view.config.tls.skipHostCheck === true) : 0
  );
  /** A change to a weaker TLS while the saved password stays saved (`connectionModal.tlsWeaker`). */
  const tlsWeaker = computed(() => {
    const now = draft.value;
    return tlsWeakerText({
      mode,
      passwordKept: secrets.value.password === 'stored',
      savePassword: now.savePassword,
      before: storedTls.value,
      after: tlsStrength(now.tlsMode, now.skipHostCheck),
      loopback: isLoopbackHost(now.host)
    });
  });

  function clearSecret(field: RedisSecretField): void {
    draft.set(
      field === 'password'
        ? editRedisDraft(draft.peek(), { password: '' })
        : { ...draft.peek(), sshPassword: '' }
    );
    cleared.set(new Set([...cleared.peek(), field]));
  }

  function undoClearSecret(field: RedisSecretField): void {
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

  /**
   * Reads the profile again after a stale save and takes it into every field the user did not
   * change since the last seed; the user's edits and Clear presses stay.
   */
  async function reloadProfile(): Promise<void> {
    if (!view || reloading.peek()) return;
    reloading.set(true);
    try {
      const next = await ctx.deps.trpc.providerProfiles.get.query({ connectionId: view.id });
      if (next.availability !== 'available' || next.providerId !== 'redis') {
        throw new Error('This version of Monghoul cannot edit this connection.');
      }
      const values = seedRedisDraft(next as RedisProfileView);
      const current = draft.peek();
      const merged = { ...current };
      for (const key of Object.keys(values) as (keyof RedisDraft)[]) {
        if (JSON.stringify(current[key]) === JSON.stringify(seeded[key])) {
          (merged as Record<string, unknown>)[key] = values[key];
        }
      }
      draft.set(merged);
      seeded = values;
      presence.set((next as RedisProfileView).secrets);
      const tls = (next as RedisProfileView).config.tls;
      storedTls.set(tlsStrength(tls.mode, tls.skipHostCheck === true));
      revision.set(next.configRevision);
      hostKey.recorded.set((next as RedisProfileView).config.ssh?.hostKey ?? null);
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

  function update(patch: Partial<RedisDraft>): void {
    draft.set(editRedisDraft(draft.peek(), patch));
    // A field's error goes when the user edits it or a mode change hides it.
    const current = errors.peek();
    const next = shownErrors(draft.peek(), current);
    for (const key of Object.keys(patch)) delete next[key as keyof RedisFormErrors];
    if (Object.keys(next).length !== Object.keys(current).length) errors.set(next);
  }

  async function browseFile(field: keyof typeof FILE_TYPES): Promise<void> {
    const path = await ctx.deps.dialog.openFile(FILE_TYPES[field]);
    if (path) update({ [field]: path });
  }

  const pasteUrl = signal<PasteUrlState>(CLOSED_PASTE);
  const appliedUrl = signal<AppliedUrl | null>(null);

  function showTab(tab: RedisFormTab): void {
    activeTab.set(tab);
    if (pasteUrl.peek().returnFocus) pasteUrl.set(CLOSED_PASTE);
  }

  /** Moves the URL's fields into the draft and clears the box; the URL goes nowhere else. */
  function applyPasteUrl(): void {
    const result = parseRedisUrl(pasteUrl.peek().value);
    if (!result.ok) {
      pasteUrl.set({ ...pasteUrl.peek(), error: result.error });
      return;
    }
    const applied = applyRedisUrl(draft.peek(), result.fields);
    draft.set(applied.draft);
    // A pasted password replaces the stored one, as a typed one does.
    if (result.fields.password !== undefined && cleared.peek().has('password')) {
      undoClearSecret('password');
    }
    errors.set({});
    pasteUrl.set(DONE_PASTE);
    appliedUrl.set({
      summary: redisUrlSummary(result.fields),
      notes: [...result.notes, ...applied.notes]
    });
  }

  const profilesSub = createQuery(ctx, providerProfilesListQuery, { key: () => [] });

  /** The typed name, or one from the endpoint that no other profile has. */
  function effectiveName(): string {
    const typed = draft.peek().name.trim();
    if (typed !== '') return typed;
    const existing = new Set(
      (profilesSub.data.value ?? []).filter((p) => p.id !== view?.id).map((p) => p.name)
    );
    const name = generateRedisName(draft.peek(), existing);
    draft.set({ ...draft.peek(), name });
    return name;
  }

  /** Checks the draft; on an error it shows the first tab that holds one. */
  function check(): boolean {
    const found = validateRedisDraft(draft.peek());
    errors.set(found);
    const tab = tabOfRedisErrors(found);
    if (tab) showTab(tab);
    return Object.keys(found).length === 0;
  }

  const test = signal<RedisTestState>({ status: 'idle' });
  const fingerprint = computed(() => redisFingerprintOf(draft.value, cleared.value));
  const testState = computed<RedisTestState>(() => {
    const state = test.value;
    if (state.status === 'idle' || state.status === 'testing') return state;
    return state.fingerprint === fingerprint.value ? state : { status: 'idle' };
  });

  /** The running Test, so Cancel and a late answer know which one is current. Not rendered. */
  let running: { operationId: string | null } | null = null;
  const saving = signal(false);
  const isLoading = computed(() => test.value.status === 'testing' || saving.value);

  async function testConnection(): Promise<void> {
    if (isLoading.peek() || profileDeleted.peek()) return;
    formError.set(null);
    if (!check()) return;
    const tested = draft.peek();
    const testedFingerprint = redisFingerprintOf(tested, cleared.peek());
    const input = redisProfileInputOf(tested, cleared.peek(), tested.name.trim());
    const attempt: { operationId: string | null } = { operationId: null };
    running = attempt;
    test.set({ status: 'testing', fingerprint: testedFingerprint });
    try {
      let answer: RedisTestAnswer | undefined;
      const trusted = await hostKey.withTrust(
        async () => {
          const operationId = crypto.randomUUID();
          attempt.operationId = operationId;
          answer = ((await writes.testConnection.run({ operationId, profile: input })) ??
            undefined) as RedisTestAnswer | undefined;
        },
        () => running === attempt
      );
      if (running !== attempt) return;
      test.set(
        trusted && answer
          ? { status: 'succeeded', fingerprint: testedFingerprint, answer }
          : { status: 'idle' }
      );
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
    if (attempt?.operationId) {
      void ctx.deps.trpc.operations.cancelTask
        .mutate({ operationId: attempt.operationId })
        .catch(() => {});
    }
  });

  /** Stops the running Test on the server; the draft stays as it is. */
  function cancelTest(): void {
    const attempt = running;
    const state = test.peek();
    if (!attempt || state.status !== 'testing') return;
    running = null;
    if (attempt.operationId) {
      void writes.cancelTask.run({ operationId: attempt.operationId }).catch(() => {});
    }
    test.set({ status: 'cancelled', fingerprint: state.fingerprint });
  }

  async function submit(event?: { preventDefault(): void }): Promise<void> {
    event?.preventDefault();
    if (isLoading.peek() || profileDeleted.peek()) return;
    formError.set(null);
    if (!check()) return;
    const name = effectiveName();
    const current = draft.peek();
    const input = redisProfileInputOf(current, cleared.peek(), name);
    saving.set(true);
    try {
      if (!view) {
        await writes.addConnection.run(input);
        ctx.deps.toast.success(`Connection "${name}" added successfully`);
      } else {
        const noHostKey = hostKey.trustedInput().trustedHostKey === undefined;
        const displayOnly = cleared.peek().size === 0 && !redisEngineFieldsChanged(current, seeded);
        if (displayOnly && noHostKey) {
          await writes.saveDisplay.run({ connectionId: view.id, name, color: input.color });
        } else {
          await writes.editConnection.run({ id: view.id, input });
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
    providerId: 'redis' as const,
    mode,
    modalId,
    draft,
    update,
    errors,
    formError,
    activeTab,
    showTab,
    tlsWeaker,
    secrets,
    clearSecret,
    undoClearSecret,
    recordedHostKey: hostKey.recorded,
    forgetHostKey: hostKey.forget,
    browseFile,
    pasteUrl,
    openPasteUrl: () => pasteUrl.set({ open: true, value: '', error: null, returnFocus: false }),
    setPasteUrl: (value: string) =>
      pasteUrl.set({ open: true, value, error: null, returnFocus: false }),
    cancelPasteUrl: () => pasteUrl.set(DONE_PASTE),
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
    /** The shell's question before a Database type switch: did the user change a field? */
    hasEngineChanges: () =>
      redisEngineFieldsChanged(draft.peek(), seeded) || cleared.peek().size > 0,
    /** The name and color a Database type switch keeps. */
    carry: () => ({ name: draft.peek().name, color: draft.peek().color })
  };
});
