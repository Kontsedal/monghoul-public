/**
 * The connection modal's five writes: the Test, its cancel, the
 * create, the update and the display save. Raw `createMutation`s, because every message the modal
 * shows about them is its own (see the controller's note).
 *
 * No `onSuccess` on any of them: the cache refresh is part of the save flow's ordering (see
 * `submit`), not a fire-and-forget follow-up, and the Test changes nothing to invalidate.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { createMutation } from '@kontsedal/olas-core';
import { askWherePasswordsGo } from '@renderer/platform/secretsFallback/passwordStorage';
import type { OfferedHostKey } from '@shared/connectionTypes';
import type { MongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import type { SqlNetworkProfileInput } from '@shared/providers/sql/sqlProfile';
import type { SqliteProfileRequest } from '@shared/providers/sqlite/sqliteProfile';

/**
 * The input of any engine's form; the routes take the union. A
 * SQLite form sends its request, with the file as a grant.
 */
type ProfileInput =
  MongoProfileInput | SqlNetworkProfileInput | SqliteProfileRequest | RedisProfileInput;

/** A save that would store a typed database password: the question's trigger. */
export function storesTypedPassword(input: unknown): boolean {
  const password = (input as { secrets?: { password?: { action?: string; persist?: boolean } } })
    ?.secrets?.password;
  return password?.action === 'set' && password.persist === true;
}

export interface ConnectionModalWriteCollaborators {
  /** The edited profile's ID; `undefined` in add mode. */
  connectionId: string | undefined;
  /** The SSH host key the user trusted in this editor session, for a write's input. */
  trustedInput: () => { trustedHostKey?: OfferedHostKey };
  /** The revision the next update names: the opened one, or the one a Reload read. */
  revision: () => number;
}

export function createConnectionModalWrites(
  ctx: Ctx,
  collaborators: ConnectionModalWriteCollaborators
) {
  const { connectionId, trustedInput, revision } = collaborators;
  /** The providerProfiles routes; the modal builds their strict input itself. */
  const providerProfiles = ctx.deps.trpc.providerProfiles;

  /**
   * A Test of a saved profile names it: the server adds the stored proxy and TLS key passwords
   * and the secrets the input keeps.
   */
  const testConnection = createMutation(ctx, {
    id: 'providerProfiles.test',
    mutate: (
      { operationId, profile }: { operationId: string; profile: ProfileInput },
      { signal }
    ) =>
      providerProfiles.test.mutate(
        {
          operationId,
          profile,
          saved: connectionId ? { connectionId } : null,
          ...trustedInput()
        },
        { signal }
      )
  });

  /** A SQLite profile's Test: its own route and answer. */
  const testSqlite = createMutation(ctx, {
    id: 'providerProfiles.testSqlite',
    mutate: (
      { operationId, profile }: { operationId: string; profile: SqliteProfileRequest },
      { signal }
    ) =>
      providerProfiles.testSqlite.mutate(
        { operationId, profile, saved: connectionId ? { connectionId } : null },
        { signal }
      )
  });

  /** Cancel's real teeth: the controller's file note says why. */
  const cancelTask = createMutation(ctx, {
    id: 'operations.cancelTask',
    mutate: (vars: { operationId: string }, { signal }) =>
      ctx.deps.trpc.operations.cancelTask.mutate(vars, { signal })
  });

  const addConnection = createMutation(ctx, {
    id: 'providerProfiles.create',
    mutate: async (input: ProfileInput, { signal }) => {
      // With no credential store, the first stored password asks where passwords go.
      await askWherePasswordsGo(ctx.deps, storesTypedPassword(input));
      return providerProfiles.create.mutate({ profile: input, ...trustedInput() }, { signal });
    }
  });

  /**
   * The save names the revision the modal opened, or the one a Reload read: a profile
   * that another window or an assistant saved since answers the stable conflict code, and the
   * modal offers Reload.
   */
  const editConnection = createMutation(ctx, {
    id: 'providerProfiles.update',
    mutate: async ({ id, input }: { id: string; input: ProfileInput }, { signal }) => {
      await askWherePasswordsGo(ctx.deps, storesTypedPassword(input));
      return providerProfiles.update.mutate(
        {
          connectionId: id,
          expectedConfigRevision: revision(),
          profile: input,
          ...trustedInput()
        },
        { signal }
      );
    }
  });

  /** A name or color change alone: no revision change, so running work goes on. */
  const saveDisplay = createMutation(ctx, {
    id: 'providerProfiles.updateDisplay',
    mutate: (vars: { connectionId: string; name: string; color: string | null }, { signal }) =>
      providerProfiles.updateDisplay.mutate(vars, { signal })
  });

  return { testConnection, testSqlite, cancelTask, addConnection, editConnection, saveDisplay };
}
