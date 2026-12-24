/** What the profile routes share: their deps, the typed refusals, and the saved profile a route looks up. */

import type { ProfileSummary } from '@shared/providers/mongodb/mongoProfileInput';
import { type ProfileConfig, sshOf } from '@shared/providers/sql/sqlProfile';
import { isFileConfig } from '@shared/providers/sqlite/sqliteConfig';
import { TRPCError } from '@trpc/server';
import { FavoritesTargetError } from '../../connections/profileDelete';
import { HostKeyServerChangedError } from '../../connections/profileHostKey';
import type { GrantRedeemer } from '../../dataTransfer/grantedPaths';
import type { ConnectionAttemptLog } from '../../operations/connectionAttempts';
import type { OperationsModel } from '../../operations/operationsModel';
import type { SSHTunnel } from '../../platform/sshTunnelService';
import { requireConnection } from '../../trpc';
import type { ConnectionService } from '../mongodb/catalog/connectionService';
import type { ProviderRegistry } from '../providerRegistry';
import { ProfileConflictError } from '../providerUnavailable';
import type { RedisConnect } from '../redis/client/redisConnect';
import type { SqlConnect } from '../sql/profile/sqlConnect';
import { isCodecProvider } from './providerProfilesModel';
import {
  ProfileNameTakenError,
  ProfileNotFoundError,
  type ProviderProfilesService
} from './providerProfilesService';

export interface ProviderProfilesDeps {
  profileService: ProviderProfilesService;
  connectionService: ConnectionService;
  operationsModel: OperationsModel;
  /** The runtime's SSH tunnels: a SQL test opens its own tunnel through them. */
  tunnels: SSHTunnel;
  /** The build's registry; a test passes its own. */
  registry?: ProviderRegistry;
  /** The dialog grants: a SQLite profile's file comes as a grant, never a path. */
  dialogGrants?: GrantRedeemer;
  /** Connect for a SQL profile's root; a router built with none refuses it. */
  connectSql?: SqlConnect;
  /** Connect for a Redis profile's root. */
  connectRedis?: RedisConnect;
  /** The recorder a test's `connection.test` row goes through. */
  attempts: ConnectionAttemptLog;
  /**
   * False on a device with no credential store until the user chooses to store passwords: a
   * save then keeps a typed password for the session (`secretsFallback.ts`).
   */
  storesPasswords?: () => Promise<boolean>;
}

/** The transport facts a connection event names: no host, no name, no user. */
export function transportOf(config: ProfileConfig) {
  return {
    has_ssh: sshOf(config) !== undefined,
    has_ssl: !isFileConfig(config) && config.tls.mode !== 'disable'
  };
}

/** The text a stale save shows in the modal's existing save-error toast. */
export const PROFILE_CONFLICT_MESSAGE =
  'The connection changed in another window. Reopen it to see the change.';

/** The refusal of a save that would change a saved connection's database type. */
export const KEEPS_ITS_TYPE =
  'A saved connection keeps its database type. Add a new connection for another type.';

/** The profile service's typed errors, in the words the renderer has always shown. */
export function wordProfileError(error: unknown): never {
  if (error instanceof ProfileNameTakenError) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: `Connection with name ${error.profileName} already exists`
    });
  }
  if (error instanceof ProfileNotFoundError) {
    throw new TRPCError({ code: 'NOT_FOUND', message: `Connection ${error.profileId} not found` });
  }
  if (error instanceof ProfileConflictError) {
    throw new TRPCError({ code: 'CONFLICT', message: PROFILE_CONFLICT_MESSAGE, cause: error });
  }
  if (error instanceof HostKeyServerChangedError) {
    throw new TRPCError({ code: 'CONFLICT', message: error.message });
  }
  if (error instanceof FavoritesTargetError) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: error.message });
  }
  throw error;
}

export function profileLookups(deps: ProviderProfilesDeps, registry: ProviderRegistry) {
  const { profileService, connectionService } = deps;

  /** Check a saved profile exists, by its codec; answers its provider. */
  async function requireProfile(connectionId: string): Promise<string> {
    const providerId = await profileService.providerOf(connectionId);
    if (providerId === undefined) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `Connection ${connectionId} not found` });
    }
    // A build that does not register the engine refuses the row through the MongoDB check.
    if (!isCodecProvider(providerId) || !registry.has(providerId)) {
      await requireConnection(connectionService, connectionId);
    }
    return providerId;
  }

  /** The grant store; a router built with none refuses a SQLite file. */
  const grants = (): GrantRedeemer =>
    deps.dialogGrants ?? {
      redeem: () => {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'This build takes no SQLite file.' });
      }
    };

  /** A saved SQLite profile's path; null for none, or for a profile of another engine. */
  async function savedSqlitePath(connectionId: string | null): Promise<string | null> {
    if (connectionId === null) return null;
    const view = await profileService.get(connectionId).catch(() => undefined);
    return view?.availability === 'available' && view.providerId === 'sqlite'
      ? view.config.path
      : null;
  }

  async function summaryOf(connectionId: string): Promise<ProfileSummary> {
    const summary = (await profileService.list()).find((row) => row.id === connectionId);
    if (!summary) throw new ProfileNotFoundError(connectionId);
    return summary;
  }

  return { requireProfile, grants, savedSqlitePath, summaryOf };
}
