/**
 * The collection validation-rules editor. The form is an edit over the server's state: `edits` is
 * `null` until the user touches something, so a refetch cannot clobber an edit, and
 * `edits.set(null)` after a save clears the dirty flag and re-derives the form.
 * `connectionTree.getCollectionValidation` is read only here and this controller's writes
 * invalidate it; the sidebar's strip does not, so a re-open within `staleTime` after it shows the
 * old rules.
 */

import { computed, createQuery, debounced, defineController, signal } from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import { fetchListing } from '@renderer/data/queries/catalog/providerCatalog';
import { collectionValidationQuery } from '@renderer/data/queries/connections/connectionTree';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { type AdminProtection, adminProtection } from '@renderer/utils/writeProtection';
import {
  DEFAULT_VALIDATOR,
  formFromServer,
  hasRules,
  jsonErrorOf
} from './validationRulesModal.helpers';
import type {
  CollectionValidation,
  ValidationAction,
  ValidationForm,
  ValidationLevel,
  ValidationRulesModalProps
} from './validationRulesModal.types';

export type ValidationRulesControllerProps = ValidationRulesModalProps & {
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
};

/** Long enough to stop an error flashing between keystrokes. */
const JSON_DEBOUNCE_MS = 300;

export const validationRulesController = defineController(
  (ctx, props: ValidationRulesControllerProps) => {
    const { connectionId, connectionName, dbName, collectionName, modalId } = props;

    const validation = createQuery(
      ctx,
      collectionValidationQuery,
      () => [connectionId, dbName, collectionName] as [string, string, string]
    );
    /** The server's current rules, derived off the subscription. */
    const serverState = computed<CollectionValidation | null>(() => validation.data.value ?? null);
    /**
     * Read only at write time, to answer whether this collection is write-protected. The root
     * holds the same subscription for the app's lifetime, so this re-acquires the cached entry
     * rather than refetching.
     */
    const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });

    /** `null` until the user edits something. That *is* "no changes". */
    const edits = signal<ValidationForm | null>(null);

    const form = computed<ValidationForm>(() => edits.value ?? formFromServer(serverState.value));
    const hasChanges = computed(() => edits.value !== null);

    const validatorJSON = computed(() => form.value.validatorJSON);
    const pendingJson = debounced(validatorJSON, JSON_DEBOUNCE_MS);
    ctx.onDispose(() => pendingJson.dispose());

    // From the debounced text, so it does not flash between keystrokes. `handleSave` parses the
    // raw text instead.
    const jsonError = computed(() => jsonErrorOf(pendingJson.value));

    const hasValidator = computed(() => hasRules(serverState.value?.validator));
    const isActive = computed(
      () => serverState.value?.validationLevel !== 'off' && hasValidator.value
    );

    const update = trpcMutation(ctx, ctx.deps.trpc.connectionTree.updateCollectionValidation, {
      name: 'connectionTree.updateCollectionValidation',
      errorFallback: 'Unknown error',
      errorPrefix: 'Failed to set validation rules'
    });

    const remove = trpcMutation(ctx, ctx.deps.trpc.connectionTree.removeCollectionValidation, {
      name: 'connectionTree.removeCollectionValidation',
      errorFallback: 'Unknown error',
      errorPrefix: 'Failed to remove validation'
    });

    /**
     * The database's collections listed again: the listing carries each collection's validation,
     * and its commit re-reads the catalog reads.
     */
    const relistCollections = trpcMutation(
      ctx,
      {
        mutate: (_vars: Record<string, never>, opts?: { signal?: AbortSignal }) =>
          fetchListing(ctx.deps.trpc, connectionId, dbName, {
            refresh: true,
            signal: opts?.signal
          })
      },
      {
        name: 'providerCatalog.listChildren',
        errorFallback: 'Unknown error',
        errorPrefix: 'Failed to sync collections'
      }
    );

    /**
     * List the collections again so the sidebar's validation badge updates. Deliberately not
     * awaited by its callers, so the failure path is the mutation's own toast.
     */
    function refreshTree(): void {
      relistCollections.run({}).catch(() => {});
    }

    function edit(patch: Partial<ValidationForm>): void {
      edits.set({ ...form.value, ...patch });
    }

    function handleLevelChange(value: string): void {
      edit({ validationLevel: value as ValidationLevel });
    }

    function handleActionChange(value: string): void {
      edit({ validationAction: value as ValidationAction });
    }

    function handleValidatorChange(value: string): void {
      edit({ validatorJSON: value });
    }

    function handleInsertTemplate(): void {
      edit({ validatorJSON: DEFAULT_VALIDATOR });
      // The template is valid by construction, so clear any stale error now
      // rather than 300ms from now.
      pendingJson.flush();
    }

    /**
     * The collection's write-protection scope, read fresh at the moment of the write.
     *
     * A validator is the user's own guard on the data, so changing one on a protected collection
     * is refused by the sidecar unless the flag rides along. Asking here is what makes the
     * refusal a dialog rather than an error toast on a form the user just filled in.
     */
    function protectionOf(): AdminProtection {
      return adminProtection(
        connectionsSub.data.peek()?.find((c) => c.id === connectionId),
        dbName,
        collectionName
      );
    }

    /** The one confirm both removal paths ask — clearing rules cannot be undone in the app. */
    function confirmRemoval(protection: AdminProtection): Promise<boolean> {
      return ctx.deps.confirm.ask({
        title: 'Remove Validation Rules',
        message: `This will remove all validation rules from "${collectionName}". Documents will no longer be validated on insert or update. Continue?`,
        ...protection.confirmProps
      });
    }

    /**
     * Clearing the validator and saving is a removal and is sent as one:
     * `updateCollectionValidation` omits an empty `validator` from its `collMod`, so the rules
     * would survive. Only when there are rules: otherwise an empty box is a level or action change,
     * and Remove would force the level to `off`.
     */
    async function saveAsRemoval(): Promise<void> {
      const protection = protectionOf();
      if (!(await confirmRemoval(protection))) return;
      try {
        await remove.run({
          connectionId,
          dbName,
          collectionName,
          bypassWriteProtection: protection.bypass
        });
        ctx.deps.toast.success('Validation rules removed');
        edits.set(null);
        await bindFor(ctx.deps.trpc, collectionValidationQuery).invalidate(
          connectionId,
          dbName,
          collectionName
        );
        refreshTree();
        ctx.deps.modals.close(modalId);
      } catch {
        // Error toast already raised by the mutation's onError.
      }
    }

    async function handleSave(): Promise<void> {
      const { validationLevel, validationAction, validatorJSON: text } = form.value;

      let validator: Record<string, unknown> | null = null;
      if (text.trim()) {
        try {
          validator = JSON.parse(text);
        } catch {
          ctx.deps.toast.error('Invalid JSON in validator');
          return;
        }
      }

      if (!validator && hasValidator.peek()) {
        await saveAsRemoval();
        return;
      }

      const protection = protectionOf();
      if (protection.bypass) {
        const confirmed = await ctx.deps.confirm.ask({
          title: 'Set Validation Rules',
          message: `Change the validation rules on "${collectionName}" anyway?`,
          confirmLabel: 'Change Anyway',
          ...protection.confirmProps
        });
        if (!confirmed) return;
      }

      try {
        await update.run({
          connectionId,
          dbName,
          collectionName,
          validator: validator ?? {},
          validationLevel,
          validationAction,
          bypassWriteProtection: protection.bypass
        });
        ctx.deps.toast.success('Validation rules updated successfully');
        // Back to "showing the server's state", whatever it now is.
        edits.set(null);
        await bindFor(ctx.deps.trpc, collectionValidationQuery).invalidate(
          connectionId,
          dbName,
          collectionName
        );
        refreshTree();
        ctx.deps.modals.close(modalId);
      } catch {
        // Error toast already raised by the mutation's onError.
      }
    }

    async function handleRemove(): Promise<void> {
      const protection = protectionOf();
      if (!(await confirmRemoval(protection))) return;

      try {
        await remove.run({
          connectionId,
          dbName,
          collectionName,
          bypassWriteProtection: protection.bypass
        });
        ctx.deps.toast.success('Validation rules removed');
        edits.set(null);
        await bindFor(ctx.deps.trpc, collectionValidationQuery).invalidate(
          connectionId,
          dbName,
          collectionName
        );
        refreshTree();
        // No close: the modal stays open showing the empty rules.
      } catch {
        // Error toast already raised by the mutation's onError.
      }
    }

    return {
      connectionId,
      connectionName,
      dbName,
      collectionName,
      modalId,
      closeModal: (id: string) => ctx.deps.modals.close(id),

      /** The subscription, unwrapped by the bridge for loading/error/refetch. */
      validation,
      serverState,
      validationLevel: computed(() => form.value.validationLevel),
      validationAction: computed(() => form.value.validationAction),
      validatorJSON,
      hasChanges,
      jsonError,

      hasValidator,
      isActive,
      isPending: computed(() => update.isPending.value || remove.isPending.value),

      handleLevelChange,
      handleActionChange,
      handleValidatorChange,
      handleInsertTemplate,
      handleSave,
      handleRemove
    };
  }
);
