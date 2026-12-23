/**
 * The PostgreSQL connection form's values and its pure rules: the SQL form's
 * rules (`../sql/sqlForm.draft.ts`) with PostgreSQL's engine. The TLS mode follows the host until
 * the user chooses one, a CA file means `verify-full`, and the port is 5432 until the user types
 * another.
 */
import {
  defaultTlsMode,
  type PostgresqlConfig,
  type PostgresqlTlsMode
} from '@shared/providers/postgresql/postgresqlConfig';
import {
  PG_CONNECT_TIMEOUT_MS,
  PG_DEFAULT_DATABASE,
  PG_PORT,
  PG_QUERY_TIMEOUT_MS
} from '@shared/providers/postgresql/postgresqlLimits';
import type {
  PostgresqlProfileInput,
  PostgresqlProfileView,
  PostgresqlSecretField
} from '@shared/providers/postgresql/postgresqlProfile';
import type { PostgresqlUrlFields } from '@shared/providers/postgresql/postgresqlUrl';
import type { SecretUpdate } from '@shared/providers/providerTypes';
import * as sql from '../sql/sqlForm.draft';

export { FIELD_TABS, tabOfErrors } from '../sql/sqlForm.draft';

export type PostgresqlDraft = Omit<sql.SqlDraft, 'tlsMode' | 'portChosen'> & {
  tlsMode: PostgresqlTlsMode;
};
export type PostgresqlFormTab = sql.SqlFormTab;
export type PostgresqlFieldError = sql.SqlFieldError;
export type PostgresqlFormErrors = sql.SqlFormErrors;

export const POSTGRESQL_FORM: sql.SqlFormEngine = {
  providerId: 'postgresql',
  displayName: 'PostgreSQL',
  defaults: {
    database: PG_DEFAULT_DATABASE,
    username: '',
    connectTimeoutMs: PG_CONNECT_TIMEOUT_MS.default,
    queryTimeoutMs: PG_QUERY_TIMEOUT_MS.default
  },
  limits: {
    port: PG_PORT,
    connectTimeoutMs: PG_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: PG_QUERY_TIMEOUT_MS
  },
  tlsDefault: defaultTlsMode,
  portFor: () => PG_PORT.default,
  portFollowsTls: false,
  caMode: 'verify-full',
  caModeNeedsFile: false,
  caModeError: 'A CA file needs the Verify full mode. Choose it, or remove the CA file.',
  urlWithoutTls: 'host-default'
};

export function seedDraft(
  view: PostgresqlProfileView | undefined,
  carry?: { name: string; color: string }
): PostgresqlDraft {
  return sql.seedDraft(POSTGRESQL_FORM, view, carry) as PostgresqlDraft;
}

export function editDraft(
  draft: PostgresqlDraft,
  patch: Partial<PostgresqlDraft>
): PostgresqlDraft {
  return sql.editDraft(POSTGRESQL_FORM, draft, patch) as PostgresqlDraft;
}

export function applyUrlFields(
  draft: PostgresqlDraft,
  fields: PostgresqlUrlFields
): PostgresqlDraft {
  return sql.applyUrlFields(POSTGRESQL_FORM, draft, fields) as PostgresqlDraft;
}

export function validateDraft(draft: PostgresqlDraft): PostgresqlFormErrors {
  return sql.validateDraft(POSTGRESQL_FORM, draft);
}

export function configOf(draft: PostgresqlDraft): PostgresqlConfig {
  return sql.configOf(POSTGRESQL_FORM, draft) as PostgresqlConfig;
}

export function secretsOf(
  draft: PostgresqlDraft,
  cleared: ReadonlySet<PostgresqlSecretField>
): Record<PostgresqlSecretField, SecretUpdate> {
  return sql.secretsOf(draft, cleared);
}

export function profileInputOf(
  draft: PostgresqlDraft,
  cleared: ReadonlySet<PostgresqlSecretField>,
  name: string
): PostgresqlProfileInput {
  return sql.profileInputOf(POSTGRESQL_FORM, draft, cleared, name) as PostgresqlProfileInput;
}

export function fingerprintOf(
  draft: PostgresqlDraft,
  cleared: ReadonlySet<PostgresqlSecretField>
): string {
  return sql.fingerprintOf(draft, cleared);
}

export function engineFieldsChanged(draft: PostgresqlDraft, seed: PostgresqlDraft): boolean {
  return sql.engineFieldsChanged(draft, seed);
}

export function displayOnly(
  draft: PostgresqlDraft,
  seed: PostgresqlDraft,
  cleared: ReadonlySet<PostgresqlSecretField>
): boolean {
  return sql.displayOnly(draft, seed, cleared);
}

/**
 * A name from the endpoint for an empty Name field: `host`, then `:port` when it is not 5432,
 * then `/database` when it is not `postgres`, with ` (2)` and up for a name that is taken.
 */
export function generatePostgresqlName(
  draft: PostgresqlDraft,
  existing: ReadonlySet<string>
): string {
  return sql.generateSqlName(POSTGRESQL_FORM, draft, existing);
}
