/**
 * Unwraps `connectionModalController`'s signals into the plain-value controller the view expects,
 * and owns the form event (`preventDefault()` is React's, `submit()` the controller's). Setters are
 * wrapped by convention; olas binds them. The memo depends on the stable `api` and the plain
 * values, and on a `useField()` result's `value`, because the result itself is new each render.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type { ConnectionModalController } from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import type { connectionModalController } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.controller';
import { useMemo } from 'react';
import { useOidcBridge } from './connectionModal.oidc.bridge';

type Api = CtrlApi<typeof connectionModalController>;

export function useConnectionModalBridge(api: Api): ConnectionModalController {
  const activeTab = useValue(api.activeTab);
  const securityActive = useValue(api.securityActive);
  const advancedActive = useValue(api.advancedActive);
  const generalHasError = useValue(api.generalHasError);

  const name = useField(api.name);
  const color = useValue(api.color);
  const connectionMode = useValue(api.connectionMode);

  const uri = useField(api.uri);
  const errors = useValue(api.errors);

  const host = useField(api.host);
  const port = useValue(api.port);
  const srvMode = useValue(api.srvMode);
  const defaultDatabase = useField(api.defaultDatabase);

  const authMethod = useValue(api.authMethod);
  const username = useField(api.username);
  const password = useField(api.password);
  const authSource = useField(api.authSource);
  const savePassword = useValue(api.savePassword);
  const uriHasPassword = useValue(api.uriHasPassword);

  const x509CertificatePath = useField(api.x509CertificatePath);
  const x509Passphrase = useField(api.x509Passphrase);

  const ldapUsername = useField(api.ldapUsername);

  const kerberosServiceName = useField(api.kerberosServiceName);
  const kerberosCredentialCache = useField(api.kerberosCredentialCache);
  const kerberosCanonicalizeHostName = useField(api.kerberosCanonicalizeHostName);

  const awsAccessKeyId = useField(api.awsAccessKeyId);
  const awsSecretAccessKey = useField(api.awsSecretAccessKey);
  const awsSessionToken = useField(api.awsSessionToken);

  const oidcPart = useOidcBridge(api);

  const sshEnabled = useValue(api.sshEnabled);
  const sshHost = useField(api.sshHost);
  const sshPort = useValue(api.sshPort);
  const sshUsername = useField(api.sshUsername);
  const sshAuthMethod = useValue(api.sshAuthMethod);
  const sshPassword = useField(api.sshPassword);
  const sshPrivateKeyPath = useField(api.sshPrivateKeyPath);
  const recordedHostKey = useValue(api.recordedHostKey);

  const sslEnabled = useValue(api.sslEnabled);
  const allowInvalidCertificates = useValue(api.allowInvalidCertificates);
  const caCertificatePath = useField(api.caCertificatePath);

  const timeoutMs = useValue(api.timeoutMs);
  const resultCap = useValue(api.resultCap);
  const autoExplain = useValue(api.autoExplain);
  const autoRunOnOpen = useValue(api.autoRunOnOpen);
  const stageEdits = useValue(api.stageEdits);
  const autoSchemaAnalysis = useValue(api.autoSchemaAnalysis);
  const storeResultDocs = useValue(api.storeResultDocs);
  const schemaSampleSize = useValue(api.schemaSampleSize);

  const connectionType = useValue(api.connectionType);
  const replicaSetName = useField(api.replicaSetName);
  const readPreference = useValue(api.readPreference);

  const writeProtectionEnabled = useValue(api.writeProtectionEnabled);
  const protectedDatabases = useValue(api.protectedDatabases);
  const protectedCollections = useValue(api.protectedCollections);
  const newProtectedDbInput = useField(api.newProtectedDbInput);
  const newProtectedCollInput = useField(api.newProtectedCollInput);
  const protectedDbAutocompleteOptions = useValue(api.protectedDbAutocompleteOptions);
  const protectedCollAutocompleteOptions = useValue(api.protectedCollAutocompleteOptions);
  const protectedCollectionDatabases = useValue(api.protectedCollectionDatabases);

  const collectionFilterMode = useValue(api.collectionFilterMode);
  const filteredCollections = useValue(api.filteredCollections);
  const newCollectionInput = useField(api.newCollectionInput);
  const collectionAutocompleteOptions = useValue(api.collectionAutocompleteOptions);

  const testStatus = useValue(api.testStatus);
  const isLoading = useValue(api.isLoading);

  const secrets = useValue(api.secrets);
  const staleSave = useValue(api.staleSave);
  const reloading = useValue(api.reloading);
  const profileDeleted = useValue(api.profileDeleted);

  return useMemo(
    () => ({
      mode: api.mode,
      modalId: api.modalId,

      secrets,
      clearSecret: api.clearSecret,
      undoClearSecret: api.undoClearSecret,
      staleSave,
      reloadProfile: () => void api.reloadProfile(),
      reloading,
      profileDeleted,

      activeTab,
      setActiveTab: (tab) => api.activeTab.set(tab),

      securityActive,
      advancedActive,
      generalHasError,

      name: name.value,
      setName: (value) => api.name.set(value),
      color,
      setColor: (value) => api.color.set(value),
      connectionMode,
      setConnectionMode: (value) => api.connectionMode.set(value),
      switchToUriMode: () => void api.switchToUriMode(),

      uri: uri.value,
      setUri: (value) => api.uri.set(value),
      errors,

      host: host.value,
      setHost: (value) => api.host.set(value),
      port,
      setPort: (value) => api.port.set(value),
      srvMode,
      setSrvMode: (value) => api.srvMode.set(value),
      defaultDatabase: defaultDatabase.value,
      setDefaultDatabase: (value) => api.defaultDatabase.set(value),

      authMethod,
      setAuthMethod: api.selectAuthMethod,
      username: username.value,
      setUsername: (value) => api.username.set(value),
      password: password.value,
      setPassword: (value) => api.password.set(value),
      authSource: authSource.value,
      setAuthSource: (value) => api.authSource.set(value),
      savePassword,
      setSavePassword: (value) => api.savePassword.set(value),
      uriHasPassword,

      x509CertificatePath: x509CertificatePath.value,
      setX509CertificatePath: (value) => api.x509CertificatePath.set(value),
      x509Passphrase: x509Passphrase.value,
      setX509Passphrase: (value) => api.x509Passphrase.set(value),
      browseX509Certificate: () => void api.browseX509Certificate(),

      ldapUsername: ldapUsername.value,
      setLDAPUsername: (value) => api.ldapUsername.set(value),

      kerberosServiceName: kerberosServiceName.value,
      setKerberosServiceName: (value) => api.kerberosServiceName.set(value),
      kerberosCredentialCache: kerberosCredentialCache.value,
      setKerberosCredentialCache: (value) => api.kerberosCredentialCache.set(value),
      kerberosCanonicalizeHostName: kerberosCanonicalizeHostName.value,
      setKerberosCanonicalizeHostName: (value) => api.kerberosCanonicalizeHostName.set(value),
      browseKerberosCredentialCache: () => void api.browseKerberosCredentialCache(),

      awsAccessKeyId: awsAccessKeyId.value,
      setAwsAccessKeyId: (value) => api.awsAccessKeyId.set(value),
      awsSecretAccessKey: awsSecretAccessKey.value,
      setAwsSecretAccessKey: (value) => api.awsSecretAccessKey.set(value),
      awsSessionToken: awsSessionToken.value,
      setAwsSessionToken: (value) => api.awsSessionToken.set(value),

      ...oidcPart,

      sshEnabled,
      setSshEnabled: (value) => api.sshEnabled.set(value),
      sshHost: sshHost.value,
      setSshHost: (value) => api.sshHost.set(value),
      sshPort,
      setSshPort: (value) => api.sshPort.set(value),
      sshUsername: sshUsername.value,
      setSshUsername: (value) => api.sshUsername.set(value),
      sshAuthMethod,
      setSshAuthMethod: (value) => api.sshAuthMethod.set(value),
      sshPassword: sshPassword.value,
      setSshPassword: (value) => api.sshPassword.set(value),
      sshPrivateKeyPath: sshPrivateKeyPath.value,
      setSshPrivateKeyPath: (value) => api.sshPrivateKeyPath.set(value),
      browseSSHPrivateKey: () => void api.browseSSHPrivateKey(),
      recordedHostKey,
      forgetHostKey: () => void api.forgetHostKey(),

      sslEnabled,
      setSslEnabled: (value) => api.sslEnabled.set(value),
      allowInvalidCertificates,
      setAllowInvalidCertificates: (value) => api.allowInvalidCertificates.set(value),
      caCertificatePath: caCertificatePath.value,
      setCaCertificatePath: (value) => api.caCertificatePath.set(value),
      browseCACertificate: () => void api.browseCACertificate(),

      timeoutMs,
      setTimeoutSeconds: (input) => api.setTimeoutSeconds(input),
      resultCap,
      setResultCap: (value) => api.resultCap.set(value),
      autoExplain,
      setAutoExplain: (value) => api.autoExplain.set(value),
      autoRunOnOpen,
      setAutoRunOnOpen: (value) => api.autoRunOnOpen.set(value),
      stageEdits,
      setStageEdits: (value) => api.stageEdits.set(value),
      autoSchemaAnalysis,
      setAutoSchemaAnalysis: (value) => api.autoSchemaAnalysis.set(value),
      storeResultDocs,
      setStoreResultDocs: (value) => api.storeResultDocs.set(value),
      schemaSampleSize,
      setSchemaSampleSize: (value) => api.schemaSampleSize.set(value),

      connectionType,
      setConnectionType: (value) => api.connectionType.set(value),
      replicaSetName: replicaSetName.value,
      setReplicaSetName: (value) => api.replicaSetName.set(value),
      readPreference,
      setReadPreference: (value) => api.readPreference.set(value),

      writeProtectionEnabled,
      setWriteProtectionEnabled: (value) => api.writeProtectionEnabled.set(value),
      protectedDatabases,
      setProtectedDatabases: (value) => api.protectedDatabases.set(value),
      protectedCollections,
      setProtectedCollections: (value) => api.protectedCollections.set(value),
      newProtectedDbInput: newProtectedDbInput.value,
      setNewProtectedDbInput: (value) => api.newProtectedDbInput.set(value),
      newProtectedCollInput: newProtectedCollInput.value,
      setNewProtectedCollInput: (value) => api.newProtectedCollInput.set(value),
      protectedDbAutocompleteOptions,
      protectedCollAutocompleteOptions,
      protectedCollectionDatabases,

      treeFilter: api.treeFilter,
      collectionFilterMode,
      setCollectionFilterMode: (value) => api.collectionFilterMode.set(value),
      filteredCollections,
      setFilteredCollections: (value) => api.filteredCollections.set(value),
      newCollectionInput: newCollectionInput.value,
      setNewCollectionInput: (value) => api.newCollectionInput.set(value),
      collectionAutocompleteOptions,

      // The form event stops here.
      handleSubmit: (e) => {
        e.preventDefault();
        void api.submit();
      },
      handleTestConnection: () => void api.handleTestConnection(),
      handleCancelRequest: api.handleCancelRequest,
      handleCancel: api.handleCancel,
      applyParsedUri: api.applyParsedUri,
      buildUriFromForm: api.buildUriFromForm,
      setTestStatus: (status) => api.testStatus.set(status),
      setErrors: (value) => api.errors.set(value),

      testStatus,
      isLoading
    }),
    [
      api,
      activeTab,
      securityActive,
      advancedActive,
      generalHasError,
      name.value,
      color,
      connectionMode,
      uri.value,
      errors,
      host.value,
      port,
      srvMode,
      defaultDatabase.value,
      authMethod,
      username.value,
      password.value,
      authSource.value,
      savePassword,
      uriHasPassword,
      x509CertificatePath.value,
      x509Passphrase.value,
      ldapUsername.value,
      kerberosServiceName.value,
      kerberosCredentialCache.value,
      kerberosCanonicalizeHostName.value,
      awsAccessKeyId.value,
      awsSecretAccessKey.value,
      awsSessionToken.value,
      oidcPart,
      sshEnabled,
      sshHost.value,
      sshPort,
      sshUsername.value,
      sshAuthMethod,
      sshPassword.value,
      sshPrivateKeyPath.value,
      recordedHostKey,
      sslEnabled,
      allowInvalidCertificates,
      caCertificatePath.value,
      timeoutMs,
      resultCap,
      autoExplain,
      autoRunOnOpen,
      stageEdits,
      autoSchemaAnalysis,
      storeResultDocs,
      schemaSampleSize,
      connectionType,
      replicaSetName.value,
      readPreference,
      writeProtectionEnabled,
      protectedDatabases,
      protectedCollections,
      newProtectedDbInput.value,
      newProtectedCollInput.value,
      protectedDbAutocompleteOptions,
      protectedCollAutocompleteOptions,
      protectedCollectionDatabases,
      collectionFilterMode,
      filteredCollections,
      newCollectionInput.value,
      collectionAutocompleteOptions,
      testStatus,
      isLoading,
      secrets,
      staleSave,
      reloading,
      profileDeleted
    ]
  );
}
