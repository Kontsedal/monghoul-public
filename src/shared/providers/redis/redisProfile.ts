/**
 * The Redis profile as the routes answer it and take it: ClickHouse's shapes (`clickhouseProfile.ts`) with Redis's
 * configuration. A secret goes only as an intent; the view says whether one is stored. Redis
 * keeps two secrets, the password and the SSH password: a client key's passphrase is not one, and
 * an encrypted key file is refused.
 */
import type { SecretPresence, SecretUpdate } from '../providerTypes';
import type { RedisConfig } from './redisConfig';

export type RedisSecretField = 'password' | 'sshPassword';

/** The settings every provider's profile has, as PostgreSQL's view reads them. */
interface RedisProfileSettings {
  /** Whether the profile's results reach disk; NULL is `on`. */
  storeResultDocs: 'on' | 'off';
  /** Whether a write needs the user's approval. */
  writeProtection: boolean;
}

export interface RedisProfileView {
  id: string;
  providerId: 'redis';
  availability: 'available';
  configRevision: number;
  name: string;
  color: string | null;
  config: RedisConfig;
  settings: RedisProfileSettings;
  secrets: Record<RedisSecretField, SecretPresence>;
  passwordSaved: boolean;
  /**
   * The profile's Save password choice itself: `passwordSaved` is true only
   * when a password is also stored, so a profile with no password would seed the box off.
   * Absent in a view built before the field existed.
   */
  savePassword?: boolean;
  hasPassword: boolean;
  /** No saved password, and none typed this session: Test and Connect ask for it. */
  credentialsRequired: boolean;
}

export interface RedisProfileInput {
  providerId: 'redis';
  name: string;
  color: string | null;
  storeResultDocs: 'on' | 'off' | null;
  writeProtection: { enabled: boolean } | null;
  savePassword: boolean;
  config: RedisConfig;
  secrets: Record<RedisSecretField, SecretUpdate>;
}
