/**
 * The connection editor's form model: values, file pickers, the snapshot and the re-seed. No
 * decisions; `formSnapshot()` is the only view the builders get. `connectionModal.applyUri.ts` fills
 * the fields from a string, and `connectionModal.autocomplete.ts` holds the autocomplete lists.
 */

import type { Ctx } from '@kontsedal/olas-core';
import { computed, createField, signal } from '@kontsedal/olas-core';
import type {
  AutoSchemaAnalysisInput,
  KerberosCanonicalizationInput,
  SchemaSampleSizeInput,
  StoreResultDocsInput,
  TreeChildFilter
} from '@shared/connectionTypes';
import { stripUriPassword } from '@shared/providers/mongodb/mongoUriEndpoint';
import type { TreeFilter } from '@shared/tree/treeChildFilters';
import type { AuthMethod, ConnectionType, ReadPreference } from '@shared/types';
import {
  buildUriFromForm as buildUri,
  type ConnectionFormSnapshot,
  DEFAULT_MONGO_PORT,
  DEFAULT_SSH_PORT,
  DEFAULT_TIMEOUT_MS,
  ENDPOINT_FIELDS,
  endpointKey,
  parseMongoUri,
  SYSTEM_DATABASES,
  timeoutMsFromSecondsInput,
  type UriFormFields
} from '../connectionModal.helpers';
import type { ConnectionMode, ConnectionSeed } from '../connectionModal.types';
import { createTreeFilterEditor } from '../treeFilter/treeFilter.editor';
import { TREE_FILTER_ENGINES } from '../treeFilter/treeFilter.rows';
import { mongoTreeFilterSource } from '../treeFilter/treeFilter.sources';
import {
  applyUriToFields,
  type ConnectionFormFields,
  type Settable
} from './connectionModal.applyUri';
import { createConnectionAutocomplete } from './connectionModal.autocomplete';

export interface ConnectionFormCollaborators {
  /** The edited profile's safe configuration, with no secret; `undefined` when adding. */
  connection: ConnectionSeed | undefined;
  /** `'add'` seeds a localhost URI and hides the three system databases; `'edit'` does not. */
  mode: 'add' | 'edit';
  /** A stored, held or unreadable password that is not cleared, for URI mode's "Save password". */
  hasKeptPassword: () => boolean;
  /** The name and color a Database type switch keeps; add mode only. */
  carry?: { name: string; color: string } | undefined;
}

/**
 * Form values from a seed. Secret boxes start empty, which keeps the stored secret. `timeout` and
 * the schema overrides use `??`; the rest coerce empty values to defaults.
 */
export function seedSnapshot(
  connection: ConnectionSeed | undefined,
  mode: 'add' | 'edit'
): ConnectionFormSnapshot {
  return {
    connectionMode: connection?.connectionMode || 'uri',
    name: connection?.name || '',
    uri: connection?.uri || (mode === 'add' ? 'mongodb://localhost:27017' : ''),
    color: connection?.color || '',
    host: connection?.host || 'localhost',
    port: connection?.port || DEFAULT_MONGO_PORT,
    srvMode: connection?.uri?.startsWith('mongodb+srv://') ?? false,
    extraParams: connection?.uri ? (parseMongoUri(connection.uri)?.extraParams ?? '') : '',
    defaultDatabase: connection?.defaultDatabase || '',
    authMethod: connection?.authMethod || 'none',
    username: connection?.username || '',
    password: '',
    authSource: connection?.authSource || 'admin',
    savePassword: connection?.savePassword ?? true,
    x509CertificatePath: connection?.x509CertificatePath || '',
    x509Passphrase: '',
    ldapUsername: connection?.ldapUsername || '',
    kerberosServiceName: connection?.kerberosServiceName || 'mongodb',
    kerberosCredentialCache: connection?.kerberosCredentialCache || '',
    kerberosCanonicalizeHostName: connection?.kerberosCanonicalizeHostName ?? 'default',
    awsAccessKeyId: connection?.awsAccessKeyId || '',
    awsSecretAccessKey: '',
    awsSessionToken: '',
    oidcRedirectUri: connection?.oidcRedirectUri || '',
    oidcTrustServer: connection?.oidcTrustServer ?? false,
    // On unless the profile says off: an absent setting means on.
    oidcStaySignedIn: connection?.oidcStaySignedIn ?? true,
    sshEnabled: connection?.sshConfig?.enabled || false,
    sshHost: connection?.sshConfig?.host || '',
    sshPort: connection?.sshConfig?.port || DEFAULT_SSH_PORT,
    sshUsername: connection?.sshConfig?.username || '',
    sshAuthMethod: connection?.sshConfig?.authMethod || 'password',
    sshPassword: '',
    sshPrivateKeyPath: connection?.sshConfig?.privateKeyPath || '',
    sslEnabled: connection?.sslConfig?.enabled || false,
    allowInvalidCertificates: connection?.sslConfig?.allowInvalidCertificates || false,
    caCertificatePath: connection?.sslConfig?.caCertificatePath || '',
    timeoutMs: connection?.timeout ?? DEFAULT_TIMEOUT_MS,
    connectionType: connection?.connectionType || 'direct',
    replicaSetName: connection?.replicaSetName || '',
    readPreference: connection?.readPreference || 'primary',
    resultCap: connection?.resultCap,
    autoExplain: connection?.autoExplain !== false,
    // On by default.
    autoRunOnOpen: connection?.autoRunOnOpen !== false,
    // Off by default: only a profile that says on stages.
    stageEdits: connection?.stageEdits === true,
    autoSchemaAnalysis: connection?.autoSchemaAnalysis ?? 'default',
    storeResultDocs: connection?.storeResultDocs ?? 'default',
    schemaSampleSize: connection?.schemaSampleSize ?? 'default',
    writeProtectionEnabled: connection?.writeProtection?.enabled || false,
    protectedDatabases: connection?.writeProtection?.protectedDatabases || [],
    protectedCollections: connection?.writeProtection?.protectedCollections || [],
    dbFilterMode: connection?.dbFilterMode || 'ignore',
    filteredDatabases:
      connection?.filteredDatabases || (mode === 'add' ? [...SYSTEM_DATABASES] : []),
    collectionFilterMode: connection?.collectionFilterMode || 'ignore',
    filteredCollections: connection?.filteredCollections || [],
    childFilters: connection?.childFilters ?? []
  };
}

/** The Browse buttons: each one opens a file dialog and fills its path field. */
function createFilePickers(
  ctx: Ctx,
  fields: Pick<
    ConnectionFormFields,
    'x509CertificatePath' | 'kerberosCredentialCache' | 'sshPrivateKeyPath' | 'caCertificatePath'
  >
) {
  const { x509CertificatePath, kerberosCredentialCache, sshPrivateKeyPath, caCertificatePath } =
    fields;

  /** File filters live in `services/dialogService.ts`; a cancel leaves the field alone. */
  async function browseInto(
    fileType: Parameters<typeof ctx.deps.dialog.openFile>[0],
    onSelected: (path: string) => void
  ): Promise<void> {
    const result = await ctx.deps.dialog.openFile(fileType);
    if (result) {
      onSelected(result);
    }
  }

  async function browseX509Certificate(): Promise<void> {
    await browseInto('x509-certificate', (path) => x509CertificatePath.set(path));
  }

  async function browseKerberosCredentialCache(): Promise<void> {
    await browseInto('kerberos-ccache', (path) => kerberosCredentialCache.set(path));
  }

  async function browseSSHPrivateKey(): Promise<void> {
    await browseInto('ssh-private-key', (path) => sshPrivateKeyPath.set(path));
  }

  async function browseCACertificate(): Promise<void> {
    await browseInto('ca-certificate', (path) => caCertificatePath.set(path));
  }

  return {
    browseX509Certificate,
    browseKerberosCredentialCache,
    browseSSHPrivateKey,
    browseCACertificate
  };
}

export function createConnectionForm(ctx: Ctx, collaborators: ConnectionFormCollaborators) {
  const { connection, mode, carry } = collaborators;
  const initial = { ...seedSnapshot(connection, mode), ...carry };

  const connectionMode = signal<ConnectionMode>(initial.connectionMode);
  // Annotated: `createField(ctx, '')` narrows to `Field<''>` under strict TS.
  const name = createField<string>(ctx, initial.name);
  const uri = createField<string>(ctx, initial.uri);
  const color = signal(initial.color);
  const host = createField<string>(ctx, initial.host);
  const port = signal(initial.port);
  const srvMode = signal(initial.srvMode);
  /** URI params with no field, kept so a round trip through Individual Fields keeps them. */
  const extraParams = signal(initial.extraParams);
  const defaultDatabase = createField<string>(ctx, initial.defaultDatabase);

  const authMethod = signal<AuthMethod>(initial.authMethod);
  const username = createField<string>(ctx, initial.username);
  const password = createField<string>(ctx, initial.password);
  const authSource = createField<string>(ctx, initial.authSource);
  /**
   * Whether the password is written to disk. `?? true` keeps a stored `false`. Off, a typed
   * password
   * is held for the session only (`providers/profile/sessionPasswords.ts`).
   */
  const savePassword = signal<boolean>(initial.savePassword);

  // X.509
  const x509CertificatePath = createField<string>(ctx, initial.x509CertificatePath);
  const x509Passphrase = createField<string>(ctx, initial.x509Passphrase);

  // LDAP
  const ldapUsername = createField<string>(ctx, initial.ldapUsername);

  // Kerberos
  const kerberosServiceName = createField<string>(ctx, initial.kerberosServiceName);
  const kerberosCredentialCache = createField<string>(ctx, initial.kerberosCredentialCache);
  /*
   * `'default'` keeps the old rule for existing connections; a concrete value would change them
   * all.
   */
  const kerberosCanonicalizeHostName = createField<KerberosCanonicalizationInput>(
    ctx,
    initial.kerberosCanonicalizeHostName
  );

  // AWS IAM
  const awsAccessKeyId = createField<string>(ctx, initial.awsAccessKeyId);
  const awsSecretAccessKey = createField<string>(ctx, initial.awsSecretAccessKey);
  const awsSessionToken = createField<string>(ctx, initial.awsSessionToken);

  // OIDC: the username above is the hint. These three apply to an OIDC string in URI mode too.
  const oidcRedirectUri = createField<string>(ctx, initial.oidcRedirectUri);
  const oidcTrustServer = signal<boolean>(initial.oidcTrustServer);
  const oidcStaySignedIn = signal<boolean>(initial.oidcStaySignedIn);

  const sshEnabled = signal(initial.sshEnabled);
  const sshHost = createField<string>(ctx, initial.sshHost);
  const sshPort = signal(initial.sshPort);
  const sshUsername = createField<string>(ctx, initial.sshUsername);
  const sshAuthMethod = signal<'password' | 'privateKey'>(initial.sshAuthMethod);
  const sshPassword = createField<string>(ctx, initial.sshPassword);
  const sshPrivateKeyPath = createField<string>(ctx, initial.sshPrivateKeyPath);
  const sslEnabled = signal(initial.sslEnabled);
  const allowInvalidCertificates = signal(initial.allowInvalidCertificates);
  const caCertificatePath = createField<string>(ctx, initial.caCertificatePath);

  const timeoutMs = signal(initial.timeoutMs);
  /** Takes the field's raw value; the seconds-to-ms rule and its bounds live in the helper. */
  const setTimeoutSeconds = (input: string | number): void => {
    timeoutMs.set(timeoutMsFromSecondsInput(input));
  };
  const connectionType = signal<ConnectionType>(initial.connectionType);
  const replicaSetName = createField<string>(ctx, initial.replicaSetName);
  const readPreference = signal<ReadPreference>(initial.readPreference);
  const resultCap = signal<number | undefined>(initial.resultCap);
  const autoExplain = signal(initial.autoExplain);
  const autoRunOnOpen = signal(initial.autoRunOnOpen);
  const stageEdits = signal(initial.stageEdits);

  // Schema analysis override
  const autoSchemaAnalysis = signal<AutoSchemaAnalysisInput>(initial.autoSchemaAnalysis);
  /** Whether this connection's result documents reach disk. See `shared/connectionTypes.ts`. */
  const storeResultDocs = signal<StoreResultDocsInput>(initial.storeResultDocs);
  const schemaSampleSize = signal<SchemaSampleSizeInput>(initial.schemaSampleSize);

  // Write protection
  const writeProtectionEnabled = signal(initial.writeProtectionEnabled);
  const protectedDatabases = signal<string[]>(initial.protectedDatabases);
  const protectedCollections = signal<string[]>(initial.protectedCollections);
  const newProtectedDbInput = createField<string>(ctx, '');
  const newProtectedCollInput = createField<string>(ctx, '');

  const dbFilterMode = signal<'ignore' | 'allow'>(initial.dbFilterMode);
  /** A new connection hides the three system databases by default; an edit does not. */
  const filteredDatabases = signal<string[]>(initial.filteredDatabases);
  const collectionFilterMode = signal<'ignore' | 'allow'>(initial.collectionFilterMode);
  const filteredCollections = signal<string[]>(initial.filteredCollections);
  const newCollectionInput = createField<string>(ctx, '');
  /** Each database's rule of its collections (`@shared/tree/treeChildFilters`). */
  const childFilters = signal<TreeChildFilter[]>(initial.childFilters);
  /** The tree select edits the four filter fields as one tree filter. */
  const treeFilter = createTreeFilterEditor(ctx, {
    engine: TREE_FILTER_ENGINES.mongodb,
    connectionId: connection?.id,
    filter: computed<TreeFilter>(() => ({
      dbFilterMode: dbFilterMode.value,
      filteredDatabases: filteredDatabases.value,
      collectionFilterMode: collectionFilterMode.value,
      filteredCollections: filteredCollections.value,
      childFilters: childFilters.value
    })),
    setFilter(next) {
      dbFilterMode.set(next.dbFilterMode ?? 'ignore');
      filteredDatabases.set(next.filteredDatabases ?? []);
      collectionFilterMode.set(next.collectionFilterMode ?? 'ignore');
      filteredCollections.set(next.filteredCollections ?? []);
      childFilters.set(next.childFilters ?? []);
    },
    source: connection?.id ? mongoTreeFilterSource(ctx.deps.trpc, connection.id) : undefined,
    suggestions: computed(() => dbAutocompleteOptions.value)
  });

  const filePickers = createFilePickers(ctx, {
    x509CertificatePath,
    kerberosCredentialCache,
    sshPrivateKeyPath,
    caCertificatePath
  });

  const {
    dbAutocompleteOptions,
    collectionAutocompleteList,
    protectedDbAutocompleteOptions,
    protectedCollAutocompleteOptions,
    protectedCollectionDatabases
  } = createConnectionAutocomplete(ctx, {
    connectionId: connection?.id,
    filteredDatabases,
    filteredCollections,
    protectedDatabases,
    protectedCollections
  });

  /** Each snapshot field's signal, for the snapshot, a pasted string and a re-seed. */
  const fields: ConnectionFormFields = {
    connectionMode,
    uri,
    name,
    color,
    host,
    port,
    srvMode,
    extraParams,
    defaultDatabase,
    authMethod,
    username,
    password,
    authSource,
    savePassword,
    x509CertificatePath,
    x509Passphrase,
    ldapUsername,
    kerberosServiceName,
    kerberosCredentialCache,
    kerberosCanonicalizeHostName,
    awsAccessKeyId,
    awsSecretAccessKey,
    awsSessionToken,
    oidcRedirectUri,
    oidcTrustServer,
    oidcStaySignedIn,
    sshEnabled,
    sshHost,
    sshPort,
    sshUsername,
    sshAuthMethod,
    sshPassword,
    sshPrivateKeyPath,
    sslEnabled,
    allowInvalidCertificates,
    caCertificatePath,
    timeoutMs,
    connectionType,
    replicaSetName,
    readPreference,
    resultCap,
    autoExplain,
    autoRunOnOpen,
    stageEdits,
    autoSchemaAnalysis,
    storeResultDocs,
    schemaSampleSize,
    writeProtectionEnabled,
    protectedDatabases,
    protectedCollections,
    dbFilterMode,
    filteredDatabases,
    collectionFilterMode,
    filteredCollections,
    childFilters
  };
  const fieldKeys = Object.keys(fields) as (keyof ConnectionFormSnapshot)[];

  function applyParsedUri(uriStr: string): void {
    applyUriToFields(ctx, fields, uriStr);
  }

  /** Read every signal once, so the pure builders see one consistent form. */
  function formSnapshot(): ConnectionFormSnapshot {
    const snapshot: Partial<Record<keyof ConnectionFormSnapshot, unknown>> = {};
    for (const key of fieldKeys) snapshot[key] = fields[key].value;
    return snapshot as ConnectionFormSnapshot;
  }

  /** The values the form was last seeded with: the base a re-seed compares against. */
  let seeded = initial;

  /**
   * Take a newer seed into the fields the user did not change. Endpoint fields move as one group,
   * and a typed password counts as an edit of its endpoint.
   */
  function reseed(next: ConnectionSeed): void {
    const values = seedSnapshot(next, mode);
    const current = formSnapshot();
    const typedPassword =
      current.password !== '' || stripUriPassword(current.uri).password !== undefined;
    const endpointKept = !typedPassword && endpointKey(current) === endpointKey(seeded);
    for (const key of fieldKeys) {
      const take = (ENDPOINT_FIELDS as readonly string[]).includes(key)
        ? endpointKept
        : JSON.stringify(current[key]) === JSON.stringify(seeded[key]);
      if (take) (fields[key] as Settable<unknown>).set(values[key]);
    }
    seeded = values;
  }

  /** The snapshot the form was last seeded with, for the display-only check. */
  function seededSnapshot(): ConnectionFormSnapshot {
    return seeded;
  }

  /** `overrides` lets the switch build the URI without the password when it is not saved. */
  function buildUriFromForm(overrides: Partial<UriFormFields> = {}): string {
    return buildUri({ ...formSnapshot(), ...overrides });
  }

  /**
   * A typed URI's inline password, or a saved profile's kept one (`hasKeptPassword`). The checkbox
   * hides when there is none.
   */
  const uriHasPassword = computed(
    () => collaborators.hasKeptPassword() || stripUriPassword(uri.value).password !== undefined
  );

  return {
    // General
    connectionMode,
    name,
    uri,
    color,
    host,
    port,
    srvMode,
    extraParams,
    defaultDatabase,
    // Auth
    authMethod,
    username,
    password,
    authSource,
    savePassword,
    uriHasPassword,
    x509CertificatePath,
    x509Passphrase,
    ldapUsername,
    kerberosServiceName,
    kerberosCredentialCache,
    kerberosCanonicalizeHostName,
    awsAccessKeyId,
    awsSecretAccessKey,
    awsSessionToken,
    oidcRedirectUri,
    oidcTrustServer,
    oidcStaySignedIn,
    // Security
    sshEnabled,
    sshHost,
    sshPort,
    sshUsername,
    sshAuthMethod,
    sshPassword,
    sshPrivateKeyPath,
    sslEnabled,
    allowInvalidCertificates,
    caCertificatePath,
    // Advanced
    timeoutMs,
    setTimeoutSeconds,
    connectionType,
    replicaSetName,
    readPreference,
    resultCap,
    autoExplain,
    autoRunOnOpen,
    stageEdits,
    autoSchemaAnalysis,
    schemaSampleSize,
    storeResultDocs,
    writeProtectionEnabled,
    protectedDatabases,
    protectedCollections,
    newProtectedDbInput,
    newProtectedCollInput,
    // Display & filtering
    dbFilterMode,
    filteredDatabases,
    collectionFilterMode,
    filteredCollections,
    newCollectionInput,
    childFilters,
    treeFilter,
    // Conversions, pickers, autocomplete, snapshot
    applyParsedUri,
    ...filePickers,
    dbAutocompleteOptions,
    collectionAutocompleteList,
    protectedDbAutocompleteOptions,
    protectedCollAutocompleteOptions,
    protectedCollectionDatabases,
    formSnapshot,
    seededSnapshot,
    reseed,
    buildUriFromForm
  };
}
