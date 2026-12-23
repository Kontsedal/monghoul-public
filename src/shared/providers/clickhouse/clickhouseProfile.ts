/**
 * The ClickHouse profile as the routes answer it and take it: PostgreSQL's shapes (`postgresqlProfile.ts`) with
 * ClickHouse's configuration. A secret goes only as an intent; the view says whether one is stored.
 */
import type { SecretPresence, SecretUpdate } from '../providerTypes';
import type { ClickhouseConfig } from './clickhouseConfig';

type ClickhouseSecretField = 'password' | 'sshPassword';

/** The settings every provider's profile has, as PostgreSQL's view reads them. */
export interface ClickhouseProfileSettings {
  /** Whether the profile's query results reach disk; NULL is `on`. */
  storeResultDocs: 'on' | 'off';
  /** Whether a write needs the user's approval. */
  writeProtection: boolean;
}

export interface ClickhouseProfileView {
  id: string;
  providerId: 'clickhouse';
  availability: 'available';
  configRevision: number;
  name: string;
  color: string | null;
  config: ClickhouseConfig;
  settings: ClickhouseProfileSettings;
  secrets: Record<ClickhouseSecretField, SecretPresence>;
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

export interface ClickhouseProfileInput {
  providerId: 'clickhouse';
  name: string;
  color: string | null;
  storeResultDocs: 'on' | 'off' | null;
  writeProtection: { enabled: boolean } | null;
  savePassword: boolean;
  config: ClickhouseConfig;
  secrets: Record<ClickhouseSecretField, SecretUpdate>;
}
