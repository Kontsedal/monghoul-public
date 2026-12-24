/**
 * What a saved profile's driver messages can echo, for a log row that has no target of its own,
 * such as a catalog row. It reads the profile as a connect
 * would: MongoDB's connection record, a SQL engine's target, SQLite's file path. A profile that
 * cannot be read, such as one that needs a password nobody gave, gives no list: its read fails
 * before any server, so no driver message can echo a secret.
 */
import { MONGODB_PROVIDER_ID, SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { AttemptSecret } from '../../operations/connectionAttempts';
import type { ConnectionService } from '../mongodb/catalog/connectionService';
import { mongoOpenSecrets } from '../mongodb/client/connectionPool';
import { networkConnectionSecrets } from './connectionSecrets';
import { isCodecProvider } from './providerProfilesModel';
import type { ProviderProfilesService } from './providerProfilesService';

export function profileSecretsOf(parts: {
  connectionService: Pick<ConnectionService, 'getById'>;
  profileService: Pick<ProviderProfilesService, 'providerOf' | 'sqlTarget' | 'sqliteTarget'>;
}): (connectionId: string) => Promise<AttemptSecret[]> {
  return async (connectionId) => {
    try {
      const providerId = await parts.profileService.providerOf(connectionId);
      if (providerId === MONGODB_PROVIDER_ID) {
        const connection = await parts.connectionService.getById(connectionId);
        return connection ? mongoOpenSecrets(connection) : [];
      }
      if (providerId === SQLITE_PROVIDER_ID) {
        return [(await parts.profileService.sqliteTarget(connectionId)).config.path];
      }
      if (providerId !== undefined && isCodecProvider(providerId)) {
        const target = await parts.profileService.sqlTarget(providerId, connectionId);
        return networkConnectionSecrets(target as Parameters<typeof networkConnectionSecrets>[0]);
      }
    } catch {
      // A profile that cannot be read gives no list; its read fails before any server.
    }
    return [];
  };
}
