/**
 * The strict schemas of the providerProfiles routes. Every object is strict, so an unknown key is
 * refused, and every non-secret field is required, with `null` for "not set".
 */
import type { OfferedHostKey } from '@shared/connectionTypes';
import { OIDC_NO_PASSWORD_TEXT, oidcRedirectUriProblem } from '@shared/oidcSignIn';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import type {
  FavoritesChoice,
  MongoProfileInput,
  SecretUpdate
} from '@shared/providers/mongodb/mongoProfileInput';
import type { PostgresqlProfileInput } from '@shared/providers/postgresql/postgresqlProfile';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import type { SqliteProfileRequest } from '@shared/providers/sqlite/sqliteProfile';
import {
  TREE_FILTER_NAME_MAX,
  TREE_FILTER_NAMES_MAX,
  TREE_FILTER_PATH_MAX,
  TREE_FILTER_RULES_MAX
} from '@shared/tree/treeChildFilters';
import z from 'zod';
import { readPreferenceSchema } from '../../schema/schemas';
import { clickhouseConfigSchema } from '../clickhouse/clickhouseConfigSchema';
import { postgresqlConfigSchema } from '../postgresql/contract/postgresqlConfigSchema';
import { redisConfigSchema } from '../redis/redisConfigSchema';
import { sqliteConfigInputSchema } from '../sqlite/sqliteConfigSchema';

const secretUpdateSchema: z.ZodType<SecretUpdate> = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('keep') }),
  z.strictObject({ action: z.literal('set'), value: z.string().min(1), persist: z.boolean() }),
  z.strictObject({ action: z.literal('clear') })
]);

const nullableStrings = z.array(z.string()).nullable();
const filterMode = z.enum(['ignore', 'allow']).nullable();

const filterName = z.string().min(1).max(TREE_FILTER_NAME_MAX);
/** The tree's child rules (`@shared/tree/treeChildFilters`), bounded as the stored value is read. */
export const childFiltersSchema = z
  .array(
    z.strictObject({
      path: z.array(filterName).min(1).max(TREE_FILTER_PATH_MAX),
      mode: z.enum(['ignore', 'allow']),
      names: z.array(filterName).max(TREE_FILTER_NAMES_MAX)
    })
  )
  .max(TREE_FILTER_RULES_MAX);

/**
 * A strict schema the profile union can choose by `providerId`. Zod 4 keeps a refined object's
 * shape, so `z.discriminatedUnion` reads the `providerId` literal of each schema below.
 */
type ProfileSchema<I> = z.ZodType<I> & z.core.$ZodTypeDiscriminable;

export const mongoProfileInputSchema: ProfileSchema<MongoProfileInput> = z
  .strictObject({
    providerId: z.literal('mongodb'),
    name: z.string(),
    color: z.string().nullable(),
    storeResultDocs: z.enum(['on', 'off']).nullable(),
    writeProtection: z
      .strictObject({ enabled: z.boolean(), protectedDatabases: nullableStrings })
      .nullable(),
    native: z.strictObject({
      uri: z.string(),
      connectionMode: z.enum(['uri', 'form']).nullable(),
      host: z.string().nullable(),
      port: z.number().nullable(),
      defaultDatabase: z.string().nullable(),
      connectionType: z.enum(['direct', 'replica-set']).nullable(),
      replicaSetName: z.string().nullable(),
      readPreference: readPreferenceSchema.nullable(),
      timeout: z.number().nullable(),
      resultCap: z.number().min(1).nullable(),
      autoExplain: z.boolean().nullable(),
      autoRunOnOpen: z.boolean().nullable(),
      autoSchemaAnalysis: z.enum(['on', 'off']).nullable(),
      schemaSampleSize: z.union([z.literal(50), z.literal(100), z.literal(500)]).nullable(),
      // The one field an input may leave out: an assistant's `profile_create` written before the
      // setting existed still passes, and absent is off.
      stageEdits: z.boolean().nullable().default(null),
      filter: z.strictObject({
        dbFilterMode: filterMode,
        filteredDatabases: nullableStrings,
        collectionFilterMode: filterMode,
        filteredCollections: nullableStrings,
        // Absent or null keeps the stored rules: the connection form has no field for them.
        childFilters: childFiltersSchema.nullable().optional()
      }),
      ssh: z
        .strictObject({
          enabled: z.boolean(),
          host: z.string(),
          port: z.number(),
          username: z.string(),
          authMethod: z.enum(['password', 'privateKey']),
          privateKeyPath: z.string().nullable()
        })
        .nullable(),
      ssl: z
        .strictObject({
          enabled: z.boolean(),
          allowInvalidCertificates: z.boolean(),
          caCertificatePath: z.string().nullable()
        })
        .nullable(),
      protectedCollections: nullableStrings,
      auth: z.strictObject({
        authMethod: z
          .enum([
            'none',
            'username-password',
            'scram-sha-1',
            'scram-sha-256',
            'x509',
            'ldap',
            'kerberos',
            'aws-iam',
            'oidc'
          ])
          .nullable(),
        authSource: z.string().nullable(),
        username: z.string().nullable(),
        savePassword: z.boolean().nullable(),
        x509CertificatePath: z.string().nullable(),
        ldapUsername: z.string().nullable(),
        kerberosServiceName: z.string().nullable(),
        kerberosCredentialCache: z.string().nullable(),
        kerberosCanonicalizeHostName: z.enum(['off', 'forward', 'forwardAndReverse']).nullable(),
        awsAccessKeyId: z.string().nullable(),
        oidcRedirectUri: z.string().nullable(),
        oidcTrustServer: z.boolean().nullable(),
        oidcStaySignedIn: z.boolean().nullable()
      })
    }),
    secrets: z.strictObject({
      password: secretUpdateSchema,
      sshPassword: secretUpdateSchema,
      x509CertificatePassphrase: secretUpdateSchema,
      awsSecretAccessKey: secretUpdateSchema,
      awsSessionToken: secretUpdateSchema
    })
  })
  .superRefine((input, issues) => {
    const { password, sshPassword } = input.secrets;
    // A stored password follows the save-password setting; the other secrets always persist.
    if (
      password.action === 'set' &&
      password.persist !== (input.native.auth.savePassword !== false)
    ) {
      issues.addIssue({
        code: 'custom',
        path: ['secrets', 'password', 'persist'],
        message: 'persist must match savePassword'
      });
    }
    for (const field of [
      'sshPassword',
      'x509CertificatePassphrase',
      'awsSecretAccessKey',
      'awsSessionToken'
    ] as const) {
      const update = input.secrets[field];
      if (update.action === 'set' && !update.persist) {
        issues.addIssue({
          code: 'custom',
          path: ['secrets', field, 'persist'],
          message: 'only the password can be a session secret'
        });
      }
    }
    if (input.native.ssh === null && sshPassword.action !== 'keep') {
      issues.addIssue({
        code: 'custom',
        path: ['secrets', 'sshPassword'],
        message: 'an SSH password needs an SSH configuration'
      });
    }
    if (input.writeProtection === null && input.native.protectedCollections !== null) {
      issues.addIssue({
        code: 'custom',
        path: ['native', 'protectedCollections'],
        message: 'protected collections need write protection'
      });
    }
    addOidcIssues(input, issues);
  });

/** An OIDC profile's rules: a loopback Redirect URI, and no password. */
function addOidcIssues(input: MongoProfileInput, issues: z.core.$RefinementCtx): void {
  const { auth } = input.native;
  const redirectProblem =
    auth.oidcRedirectUri === null ? null : oidcRedirectUriProblem(auth.oidcRedirectUri);
  if (redirectProblem !== null) {
    issues.addIssue({
      code: 'custom',
      path: ['native', 'auth', 'oidcRedirectUri'],
      message: redirectProblem
    });
  }
  if (auth.authMethod === 'oidc' && input.secrets.password.action === 'set') {
    issues.addIssue({
      code: 'custom',
      path: ['secrets', 'password'],
      message: OIDC_NO_PASSWORD_TEXT
    });
  }
}

/** A SQL secret intent: `set` takes an empty value, an empty password. */
const sqlSecretUpdateSchema: z.ZodType<SecretUpdate> = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('keep') }),
  z.strictObject({ action: z.literal('set'), value: z.string(), persist: z.boolean() }),
  z.strictObject({ action: z.literal('clear') })
]);

/**
 * A PostgreSQL, ClickHouse or Redis profile for `create` and `update`. The
 * config is the engine's strict stored config, with no SSH host key: the save records a key only
 * through `trustedHostKey`. The database password's `persist` equals `savePassword`; the SSH
 * password always persists and needs the SSH password method. No text holds a NUL
 * character.
 */
function sqlProfileInputSchema<
  I extends PostgresqlProfileInput | ClickhouseProfileInput | RedisProfileInput
>(providerId: I['providerId'], configSchema: z.ZodType<I['config']>): ProfileSchema<I> {
  return z
    .strictObject({
      providerId: z.literal(providerId),
      name: z
        .string()
        .refine((value) => !value.includes('\u0000'), 'must not contain a NUL character'),
      color: z.string().nullable(),
      storeResultDocs: z.enum(['on', 'off']).nullable(),
      writeProtection: z.strictObject({ enabled: z.boolean() }).nullable(),
      savePassword: z.boolean(),
      config: configSchema,
      secrets: z.strictObject({
        password: sqlSecretUpdateSchema,
        sshPassword: sqlSecretUpdateSchema
      })
    })
    .superRefine((input, issues) => {
      const { password, sshPassword } = input.secrets;
      if (input.config.ssh?.hostKey !== undefined) {
        issues.addIssue({
          code: 'custom',
          path: ['config', 'ssh', 'hostKey'],
          message: 'a host key is recorded only through trustedHostKey'
        });
      }
      if (password.action === 'set' && password.persist !== input.savePassword) {
        issues.addIssue({
          code: 'custom',
          path: ['secrets', 'password', 'persist'],
          message: 'persist must match savePassword'
        });
      }
      if (sshPassword.action === 'set' && !sshPassword.persist) {
        issues.addIssue({
          code: 'custom',
          path: ['secrets', 'sshPassword', 'persist'],
          message: 'only the database password can be a session secret'
        });
      }
      if (input.config.ssh?.authMethod !== 'password' && sshPassword.action === 'set') {
        issues.addIssue({
          code: 'custom',
          path: ['secrets', 'sshPassword'],
          message: 'an SSH password needs the SSH password method'
        });
      }
      // The refined schema's output is the engine's request, which `profileInputSchema.unit.test.ts`
      // decodes; zod cannot tie the generic `I` to the shape it built.
    }) as unknown as ProfileSchema<I>;
}

/** A PostgreSQL profile for `create` and `update`. */
const postgresqlProfileInputSchema = sqlProfileInputSchema<PostgresqlProfileInput>(
  'postgresql',
  postgresqlConfigSchema
);

/** A ClickHouse profile for `create` and `update`: PostgreSQL's rules. */
const clickhouseProfileInputSchema = sqlProfileInputSchema<ClickhouseProfileInput>(
  'clickhouse',
  clickhouseConfigSchema
);

/**
 * A Redis profile for `create`, `update` and `test`: the SQL rules. Redis
 * has no empty password, so the endpoint reads an empty `set` as no password.
 */
export const redisProfileInputSchema = sqlProfileInputSchema<RedisProfileInput>(
  'redis',
  redisConfigSchema
);

/**
 * A SQLite profile for `create`, `update` and `test`: the settings, and the
 * file the user chose as a dialog grant, never a path. `file` is null on an `update` that
 * keeps the saved file. No secret: a file has none.
 */
export const sqliteProfileRequestSchema: ProfileSchema<SqliteProfileRequest> = z.strictObject({
  providerId: z.literal('sqlite'),
  name: z.string().refine((value) => !value.includes('\u0000'), 'must not contain a NUL character'),
  color: z.string().nullable(),
  storeResultDocs: z.enum(['on', 'off']).nullable(),
  writeProtection: z.strictObject({ enabled: z.boolean() }).nullable(),
  config: sqliteConfigInputSchema,
  file: z
    .strictObject({ grant: z.string().min(1).max(512), intent: z.enum(['open', 'create']) })
    .nullable()
  // The shape is `SqliteProfileRequest`, which `profileInputSchema.unit.test.ts` decodes; zod infers
  // the nullable members wider than the request type names them.
}) as unknown as ProfileSchema<SqliteProfileRequest>;

/**
 * The profile of any engine, chosen by `providerId`. A discriminated union, so
 * a refused input reports the issues of its own engine's schema only, not of every engine's.
 */
export const profileInputSchema = z.discriminatedUnion('providerId', [
  mongoProfileInputSchema,
  postgresqlProfileInputSchema,
  clickhouseProfileInputSchema,
  sqliteProfileRequestSchema,
  redisProfileInputSchema
]);

/**
 * An SSH host key the user trusted in the dialog, with the server it came from.
 * The fingerprint is OpenSSH's SHA-256 form: 43 base64 characters with no padding.
 */
export const offeredHostKeySchema: z.ZodType<OfferedHostKey> = z.strictObject({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  keyType: z.string().min(1).max(64),
  sha256: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/)
});

export const favoritesChoiceSchema: z.ZodType<FavoritesChoice> = z.union([
  z.literal('keep'),
  z.strictObject({ moveTo: z.string().min(1) })
]);
