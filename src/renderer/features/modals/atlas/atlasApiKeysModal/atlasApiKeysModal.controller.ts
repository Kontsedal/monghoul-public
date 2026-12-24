/**
 * The Atlas API-keys modal, in the bridge shape (`atlasApiKeysModal.bridge.ts` unwraps).
 *
 * - The Project ID prefill is a one-shot `firstFreshValue()` seed: an effect on `configQuery.data`
 *   re-runs on every new data identity and can overwrite typing.
 * - `discoverProject` is a raw `createMutation` with no default error toast, because `autoDetect`
 *   reports the failure itself.
 *
 * `refreshConfig` invalidates `users.getCapability`, or a user modal within its 30s `staleTime`
 * would hide the Atlas-only fields.
 */

import {
  computed,
  createField,
  createMutation,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import { atlasConfigQuery } from '@renderer/data/queries/connections/atlas';
import { userCapabilityQuery } from '@renderer/data/queries/connections/users';
import { firstFreshValue } from '@renderer/data/queries/firstFreshValue';
import { bindFor } from '@renderer/data/queries/rootQueries';
import type {
  AtlasApiKeysProps,
  AtlasAuthType,
  AtlasCredentialsPayload,
  DetectedProject
} from './atlasApiKeysModal.types';

export type AtlasApiKeysControllerProps = AtlasApiKeysProps & {
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
};

export const atlasApiKeysController = defineController(
  (ctx, props: AtlasApiKeysControllerProps) => {
    const { connectionId, modalId } = props;

    /**
     * Two credential kinds, and two SEPARATE field pairs behind the selector rather than one pair
     * relabelled.
     *
     * A key pair and a service account are different values from different Atlas screens, and a
     * shared pair would mean a half-typed client id silently becoming a public key on a switch.
     * `canSubmit` and the payload read only the active pair, so the inactive one is inert.
     */
    const authType = signal<AtlasAuthType>('api-key');
    const publicKey = createField<string>(ctx, '');
    const privateKey = createField<string>(ctx, '');
    const clientId = createField<string>(ctx, '');
    const clientSecret = createField<string>(ctx, '');
    const projectId = createField<string>(ctx, '');
    const revealPrivate = signal(false);
    const detected = signal<DetectedProject | null>(null);

    const config = createQuery(ctx, atlasConfigQuery, () => [connectionId] as [string]);

    // One-shot prefill of the Project ID from stored config (the keys are never
    // returned). Guarded: the seed can resolve after the modal closed.
    let disposed = false;
    ctx.onDispose(() => {
      disposed = true;
    });
    firstFreshValue(config)
      .then((data) => {
        if (disposed || !data?.configured) return;
        if (data.projectId) projectId.set(data.projectId);
        // Open on the kind that is already stored, so "replace my credentials" does not start by
        // asking for the other kind. The credentials themselves are never returned.
        if (data.authType) authType.set(data.authType);
      })
      .catch(() => {
        // Failures surface through the query's error state; the field stays empty.
      });

    const atlas = ctx.deps.trpc.atlas;

    const save = trpcMutation(ctx, atlas.saveCredentials, {
      name: 'atlas.saveCredentials',
      errorFallback: 'Failed to save Atlas credentials'
    });
    const remove = trpcMutation(ctx, atlas.deleteCredentials, {
      name: 'atlas.deleteCredentials',
      errorFallback: 'Failed to remove Atlas credentials'
    });
    // No onError — see the note at the top of this file.
    const discover = createMutation(ctx, {
      id: 'atlas.discoverProject',
      mutate: (vars: { connectionId: string } & AtlasCredentialsPayload, { signal }) =>
        atlas.discoverProject.mutate(vars, { signal })
    });

    /**
     * The active pair, trimmed, in the shape both procedures take.
     *
     * One function so the two call sites cannot drift — `autoDetect` sending a key pair while
     * `submit` sends a service account is exactly the bug a second copy would eventually be.
     */
    function credentials(): AtlasCredentialsPayload {
      return authType.value === 'service-account'
        ? {
            authType: 'service-account',
            clientId: clientId.value.trim(),
            clientSecret: clientSecret.value.trim()
          }
        : {
            authType: 'api-key',
            publicKey: publicKey.value.trim(),
            privateKey: privateKey.value.trim()
          };
    }

    const canSubmit = computed(() => {
      const creds = credentials();
      return creds.authType === 'service-account'
        ? creds.clientId.length > 0 && creds.clientSecret.length > 0
        : creds.publicKey.length > 0 && creds.privateKey.length > 0;
    });

    const isPending = computed(
      () => save.isPending.value || discover.isPending.value || remove.isPending.value
    );

    async function refreshConfig(): Promise<void> {
      bindFor(ctx.deps.trpc, atlasConfigQuery).invalidate(connectionId);
      // The `await` keeps this function's "resolves once the capability has been refreshed"
      // contract for its callers.
      await bindFor(ctx.deps.trpc, userCapabilityQuery).invalidate(connectionId);
    }

    async function autoDetect(): Promise<void> {
      if (!canSubmit.value) {
        ctx.deps.toast.error(
          authType.value === 'service-account'
            ? 'Enter the client ID and secret first'
            : 'Enter both API keys first'
        );
        return;
      }
      try {
        const res = await discover.run({ connectionId, ...credentials() });
        if (res.found && res.projectId) {
          projectId.set(res.projectId);
          detected.set({
            projectId: res.projectId,
            clusterName: res.clusterName,
            projectName: res.projectName
          });
          ctx.deps.toast.success('Atlas project detected');
        } else {
          detected.set(null);
          ctx.deps.toast.error('Could not auto-detect the project. Enter the Project ID manually.');
        }
      } catch (err) {
        ctx.deps.toast.error(err instanceof Error ? err.message : 'Auto-detect failed');
      }
    }

    async function submit(): Promise<void> {
      try {
        const res = await save.run({
          connectionId,
          ...credentials(),
          projectId: projectId.value.trim() || undefined
        });
        ctx.deps.toast.success(
          res.clusterName ? `Connected to Atlas (${res.clusterName})` : 'Connected to Atlas'
        );
        await refreshConfig();
        ctx.deps.modals.close(modalId);
      } catch {
        // Surfaced by the mutation's onError toast.
      }
    }

    async function disconnect(): Promise<void> {
      // Asked because it deletes a stored credential the user has to go back to Atlas to
      // re-issue — the only destructive action in the app that would otherwise not ask.
      const isServiceAccount = config.data.value?.authType === 'service-account';
      const confirmed = await ctx.deps.confirm.ask({
        title: isServiceAccount ? 'Remove Atlas service account?' : 'Remove Atlas API keys?',
        message: isServiceAccount
          ? `The service account stored for "${props.connectionName}" will be deleted. You will need its client ID and secret again to reconnect.`
          : `The keys stored for "${props.connectionName}" will be deleted. You will need the public and private key again to reconnect.`,
        confirmLabel: isServiceAccount ? 'Remove account' : 'Remove keys',
        variant: 'danger'
      });
      if (!confirmed) return;

      try {
        await remove.run({ connectionId });
        ctx.deps.toast.success(
          isServiceAccount ? 'Atlas service account removed' : 'Atlas API keys removed'
        );
        await refreshConfig();
        ctx.deps.modals.close(modalId);
      } catch {
        // Surfaced by the mutation's onError toast.
      }
    }

    return {
      connectionName: props.connectionName,
      modalId,
      config,
      authType,
      publicKey,
      privateKey,
      clientId,
      clientSecret,
      projectId,
      revealPrivate,
      detected,
      canSubmit,
      isPending,
      autoDetect,
      submit,
      disconnect,
      closeModal: (id: string) => ctx.deps.modals.close(id)
    };
  }
);
