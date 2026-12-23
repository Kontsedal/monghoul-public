/**
 * The connection editor's controller: validate, test, save, and the pending gauges behind Cancel.
 * The form lives in `connectionModal.form.ts`. The modal holds the safe view, never a stored
 * secret.
 */

import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { seedOfView } from '@renderer/data/queries/connections/profileRecords';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { refreshSidebarSection } from '@renderer/data/queries/sidebarTree';
import type {
  MongoProfileInput,
  MongoSecretField
} from '@shared/providers/mongodb/mongoProfileInput';
import { stripUriPassword } from '@shared/providers/mongodb/mongoUriEndpoint';
import { DEFAULT_TIMEOUT_MS, generateConnectionName } from '../connectionModal.helpers';
import { createConnectionModalHostKey } from '../connectionModal.hostKey';
import { createProfileState, isStaleSave } from '../connectionModal.profile';
import type {
  ConnectionFormErrors,
  ConnectionModalControllerProps,
  TabType,
  TestStatus
} from '../connectionModal.types';
import { createConnectionModalWrites } from '../connectionModal.writes';
import { createAttempts } from './connectionModal.attempts';
import { createAuthMethodGate } from './connectionModal.authMethods';
import { createConnectionForm } from './connectionModal.form';
import {
  OIDC_MACHINE_SIGN_IN_TEXT,
  redirectUriProblemOf,
  serverNeedsOidcTrust,
  uriAsksForOidcMachineSignIn,
  uriUsesOidcBrowserSignIn
} from './connectionModal.oidc';
import { pendingGauge, tracked } from './connectionModal.pending';
import { buildProfileInput, changesDisplayOnly } from './connectionModal.profileInput';
import { createSignInWait } from './connectionModal.signInWait';
import { saveProblems, testProblems } from './connectionModal.validate';

export const connectionModalController = defineController(
  (ctx, props: ConnectionModalControllerProps) => {
    const { profile: view, mode, modalId } = props;
    /** The opened profile's configuration, the form's seed; no secret value (`seedOfView`). */
    const connection = view ? seedOfView(view) : undefined;

    // ── The edited profile (`connectionModal.profile.ts`) ───────────────────
    const profile = createProfileState(ctx, {
      view,
      boxOf: (field: MongoSecretField) => secretBoxes[field],
      reseed: (seed) => reseed(seed),
      recordedHostKey: { set: (key) => hostKey.recorded.set(key) }
    });

    /**
     * The form model. `fields` is what the tabs edit, with the pickers and the autocomplete lists;
     * `formSnapshot()` is all the pure builders see.
     */
    const {
      extraParams: _extraParams,
      childFilters: _childFilters,
      collectionAutocompleteList,
      formSnapshot,
      seededSnapshot,
      reseed,
      ...fields
    } = createConnectionForm(ctx, {
      connection,
      mode,
      hasKeptPassword: profile.hasKeptPassword,
      carry: props.carry
    });
    const { connectionMode, name, uri, color, host, port, defaultDatabase } = fields;

    /** The box behind each secret, for Clear; the password's Clear also strips it from the URI. */
    const secretBoxes = {
      password: {
        set: (value: string) => {
          fields.password.set(value);
          const typed = stripUriPassword(uri.peek());
          if (typed.password !== undefined) uri.set(typed.uri);
        }
      },
      sshPassword: fields.sshPassword,
      x509CertificatePassphrase: fields.x509Passphrase,
      awsSecretAccessKey: fields.awsSecretAccessKey,
      awsSessionToken: fields.awsSessionToken
    };

    /** The form as the strict input, with the secrets' intents. */
    const profileInput = (effectiveName?: string): MongoProfileInput =>
      buildProfileInput(formSnapshot(), profile.cleared.peek(), effectiveName);

    const activeTab = signal<TabType>('general');

    const errors = signal<ConnectionFormErrors>({});
    const testStatus = signal<TestStatus>('idle');

    /** One gauge per mutation, independent of each other. */
    const testPending = pendingGauge();
    const addPending = pendingGauge();
    const editPending = pendingGauge();

    // Its dispose stops a running Test.
    const attempts = createAttempts(ctx);

    /** Saved names, to deduplicate a generated name. */
    const profilesSub = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
    const existingConnections = computed<{ id: string; name: string }[]>(
      () => profilesSub.data.value?.map((p) => ({ id: p.id, name: p.name })) ?? []
    );

    /** The method pick and the URI-switch question (`connectionModal.authMethods.ts`). */
    const { selectAuthMethod, confirmUriSwitch } = createAuthMethodGate(ctx, {
      authMethod: fields.authMethod,
      testStatus
    });

    /** The SSH host key: the trust of this editor session and the recorded key. */
    const hostKey = createConnectionModalHostKey(ctx, connection);

    /** Raw mutations: every message is bespoke. */
    const { testConnection, cancelTask, addConnection, editConnection, saveDisplay } =
      createConnectionModalWrites(ctx, {
        connectionId: connection?.id,
        trustedInput: () => hostKey.trustedInput(),
        revision: () => profile.revision.peek()
      });

    /** The browser sign-in the running Test waits for (`connectionModal.signInWait.ts`). */
    const signInWait = createSignInWait(ctx, attempts.runningTestId);

    /** The name, generated when empty and written back into the field at submit. */
    function getEffectiveName(): string {
      if (name.value.trim()) return name.value.trim();

      const existingNames = new Set(
        existingConnections.value.filter((c) => c.id !== connection?.id).map((c) => c.name)
      );
      const generated = generateConnectionName({
        connectionMode: connectionMode.value,
        uri: uri.value,
        host: host.value,
        port: port.value,
        defaultDatabase: defaultDatabase.value,
        existingNames
      });
      name.set(generated);
      return generated;
    }

    function validate(): boolean {
      const newErrors = saveProblems(formSnapshot());
      errors.set(newErrors);

      // Switch to General tab if there are connection-specific errors
      if (newErrors.uri || newErrors.host || newErrors.oidcRedirectUri) {
        activeTab.set('general');
      }

      return Object.keys(newErrors).length === 0;
    }

    /**
     * Cancel during a test: abort the token and ask the sidecar to stop, since the test ignores
     * `req.signal`. Not a new attempt.
     */
    function handleCancelRequest(): void {
      attempts.abort();
      const runningTestId = attempts.runningTestId();
      if (runningTestId) {
        // Fire and forget: the UI is already idle, and an operation that settled a moment
        // before this lands simply answers `stopped: false`. A sign-in the Test waits for
        // stops with it: the sidecar ends a sign-in that no caller waits for.
        void cancelTask.run({ operationId: runningTestId }).catch(() => {});
        signInWait.end(runningTestId);
        attempts.setRunningTest(null);
      }
      testStatus.set('idle');
      testPending.active.set(false);
      addPending.active.set(false);
      editPending.active.set(false);
    }

    /** One test behind the host-key dialog; it names its operation so Cancel works at once. */
    function runTest(input: MongoProfileInput, attempt: AbortController): Promise<boolean> {
      return hostKey.withTrust(
        async () => {
          const operationId = crypto.randomUUID();
          attempts.setRunningTest(operationId);
          signInWait.begin(operationId);
          try {
            await tracked(testPending, () => testConnection.run({ profile: input, operationId }));
          } finally {
            if (attempts.runningTestId() === operationId) attempts.setRunningTest(null);
            signInWait.end(operationId);
          }
        },
        // A Cancel during the trust question aborts the attempt: no second test runs.
        () => !attempt.signal.aborted
      );
    }

    async function handleTestConnection(): Promise<void> {
      const problems = testProblems(formSnapshot());
      if (problems) {
        errors.set(problems);
        activeTab.set('general');
        return;
      }

      const controller = attempts.startAttempt();

      testStatus.set('testing');
      errors.set({});
      try {
        const trusted = await runTest(profileInput(), controller);
        if (controller.signal.aborted) return;
        if (!trusted) {
          testStatus.set('idle');
          return;
        }
        testStatus.set('success');
        ctx.deps.toast.success('Connection successful!');
      } catch (error) {
        if (controller.signal.aborted) return;
        signInWait.failed(error);
        testStatus.set('error');
        if (error instanceof Error) {
          ctx.deps.toast.error('Connection failed', { detail: error.message });
        } else {
          ctx.deps.toast.error('Connection failed');
        }
      } finally {
        attempts.finishAttempt(controller);
      }
    }

    /** The form event stops at the bridge — this takes no argument. */
    async function submit(): Promise<void> {
      // A Reload found the profile deleted: there is nothing left to save.
      if (profile.deleted.peek()) return;
      if (!validate()) return;

      // Resolve the name before any async work — auto-generates if empty
      const effectiveName = getEffectiveName();

      const controller = attempts.startAttempt();

      // For add mode, test connection first with full config
      if (mode === 'add') {
        // Save's own test is as cancellable as the Test button's, through the same `runTest`.
        testStatus.set('testing');
        errors.set({});
        try {
          const trusted = await runTest(profileInput(effectiveName), controller);
          if (controller.signal.aborted) return;
          if (!trusted) {
            // The user did not trust the server's key: nothing is saved, and nothing failed.
            testStatus.set('idle');
            attempts.finishAttempt(controller);
            return;
          }
          testStatus.set('success');
        } catch (error) {
          if (controller.signal.aborted) return;
          signInWait.failed(error);
          testStatus.set('error');
          // A different pair of strings from the standalone Test button, for the same procedure.
          // Both are user-visible.
          if (error instanceof Error) {
            ctx.deps.toast.error('Connection test failed', { detail: error.message });
          } else {
            ctx.deps.toast.error('Connection test failed');
          }
          return; // Don't proceed with adding if test fails
        }
      }

      if (controller.signal.aborted) return;

      try {
        const input = profileInput(effectiveName);

        if (mode === 'add') {
          await tracked(addPending, () => addConnection.run(input));
          if (controller.signal.aborted) return;
          ctx.deps.toast.success(`Connection "${effectiveName}" added successfully`);
        } else {
          const id = connection!.id;
          const base = buildProfileInput(seededSnapshot(), new Set());
          // A name or colour change alone saves through `updateDisplay`.
          const displayOnly =
            changesDisplayOnly(base, input) && !('trustedHostKey' in hostKey.trustedInput());
          await tracked(editPending, () =>
            displayOnly
              ? saveDisplay.run({ connectionId: id, name: input.name, color: input.color })
              : editConnection.run({ id, input })
          );
          if (controller.signal.aborted) return;
          ctx.deps.toast.success(`Connection "${effectiveName}" updated successfully`);
        }
        // Awaited, so the modal closes over a refreshed tree.
        await bindFor(ctx.deps.trpc, profilesQuery).invalidate();
        await refreshSidebarSection(ctx.deps.trpc, 'connections');
        ctx.deps.modals.close(modalId);
      } catch (error) {
        if (controller.signal.aborted) return;
        // A stale save (another window saved first) says so and offers Reload.
        if (isStaleSave(error)) {
          profile.staleSave.set(true);
          return;
        }
        if (error instanceof Error) {
          errors.set({ name: error.message });
          ctx.deps.toast.error(error.message);
        } else {
          ctx.deps.toast.error('An unexpected error occurred');
        }
      } finally {
        attempts.finishAttempt(controller);
      }
    }

    function handleCancel(): void {
      ctx.deps.modals.close(modalId);
    }

    // Not `mutation.isPending`: olas's `reset()` aborts the in-flight request, so these gauges
    // are owned here and release the UI without touching the request.
    const isLoading = computed(
      () => addPending.active.value || editPending.active.value || testPending.active.value
    );

    const securityActive = computed(() => fields.sshEnabled.value || fields.sslEnabled.value);
    /** The Advanced tab's dot lights for any non-default value, `storeResultDocs` above all. */
    const advancedActive = computed(
      () =>
        fields.connectionType.value === 'replica-set' ||
        fields.writeProtectionEnabled.value ||
        fields.storeResultDocs.value !== 'default' ||
        fields.autoSchemaAnalysis.value !== 'default' ||
        fields.schemaSampleSize.value !== 'default' ||
        fields.resultCap.value !== undefined ||
        !fields.autoExplain.value ||
        !fields.autoRunOnOpen.value ||
        fields.stageEdits.value ||
        fields.timeoutMs.value !== DEFAULT_TIMEOUT_MS
    );
    const generalHasError = computed(
      () => !!errors.value.uri || !!errors.value.host || !!errors.value.oidcRedirectUri
    );

    /** A Test waits for the person in the browser: Escape may close, and closing cancels it. */
    const dismissable = computed(() => !isLoading.value || signInWait.waiting.value !== null);

    /**
     * Fields to URI: X.509, LDAP, Kerberos and AWS IAM settings would be lost, so it asks first.
     */
    async function switchToUriMode(): Promise<void> {
      if (connectionMode.value === 'uri') return;
      if (!(await confirmUriSwitch())) return;

      /**
       * Built with a typed password; the save strips it and persists it only with "Save password".
       */
      uri.set(fields.buildUriFromForm());
      connectionMode.set('uri');
      testStatus.set('idle');
    }

    return {
      // Meta
      mode,
      modalId,

      // The edited profile: secret boxes and a stale save
      secrets: profile.secrets,
      clearSecret: profile.clearSecret,
      undoClearSecret: profile.undoClearSecret,
      staleSave: profile.staleSave,
      reloadProfile: profile.reloadProfile,
      reloading: profile.reloading,
      profileDeleted: profile.deleted,

      // Tab navigation
      activeTab,

      // Tab indicators
      securityActive,
      advancedActive,
      generalHasError,

      // Every tab's fields, their file pickers and autocomplete lists (`connectionModal.form.ts`)
      ...fields,
      collectionAutocompleteOptions: collectionAutocompleteList,
      errors,
      selectAuthMethod,

      // General tab — OIDC, in either mode (`connectionModal.oidc.ts`)
      oidcRedirectUriProblem: computed(() => redirectUriProblemOf(fields.oidcRedirectUri.value)),
      oidcServerNeedsTrust: computed(() => serverNeedsOidcTrust(formSnapshot())),
      uriUsesOidc: computed(() => uriUsesOidcBrowserSignIn(uri.value)),
      uriProblem: computed(() =>
        uriAsksForOidcMachineSignIn(uri.value) ? OIDC_MACHINE_SIGN_IN_TEXT : null
      ),
      signInWaitingAt: signInWait.waitingAt,
      signInEndedMessage: signInWait.endedMessage,
      openSignInPageAgain: signInWait.openPageAgain,
      dismissable,

      // Security tab — SSH
      recordedHostKey: hostKey.recorded,
      forgetHostKey: hostKey.forget,

      // Actions
      submit,
      handleTestConnection,
      handleCancelRequest,
      handleCancel,
      switchToUriMode,
      testStatus,

      // Pushed in by the bridge
      existingConnections,

      // Status
      isLoading,

      // The connection modal's shell
      providerId: 'mongodb' as const,
      /** Whether a Database type switch would discard a field the user changed. */
      hasEngineChanges: (): boolean => {
        const { name: _n, color: _c, ...current } = formSnapshot();
        const { name: _sn, color: _sc, ...seed } = seededSnapshot();
        return JSON.stringify(current) !== JSON.stringify(seed) || profile.cleared.peek().size > 0;
      },
      /** The name and color a Database type switch keeps. */
      carry: () => ({ name: name.peek(), color: color.peek() })
    };
  }
);
