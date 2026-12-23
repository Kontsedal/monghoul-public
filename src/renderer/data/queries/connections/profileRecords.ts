/**
 * The renderer's two mappings of a profile's safe view: the seed a
 * connection form starts from, and the record every profile reader reads. Only the renderer calls
 * them, so they live here rather than in `shared/` (the server's coverage counts `shared/`).
 */
import {
  fromMongoProfileInput,
  type MongoProfilePayload,
  type MongoProfileRecord,
  type MongoProfileView,
  type MongoSecretField,
  type SecretUpdate
} from '@shared/providers/mongodb/mongoProfileInput';

/** Every secret kept: the intents of a save that leaves each stored secret alone. */
export const KEEP_EVERY_SECRET: Record<MongoSecretField, SecretUpdate> = {
  password: { action: 'keep' },
  sshPassword: { action: 'keep' },
  x509CertificatePassphrase: { action: 'keep' },
  awsSecretAccessKey: { action: 'keep' },
  awsSessionToken: { action: 'keep' }
};

/**
 * What a form seeds from for a profile it edits: the view's configuration as today's
 * field shape, with the profile's ID and its trusted SSH host key, and no secret value.
 */
export function seedOfView(view: MongoProfileView): MongoProfilePayload & { id: string } {
  const payload = fromMongoProfileInput({ ...view.profile, secrets: KEEP_EVERY_SECRET });
  const ssh = payload.sshConfig;
  return {
    ...payload,
    id: view.id,
    ...(ssh && view.sshHostKey ? { sshConfig: { ...ssh, hostKey: view.sshHostKey } } : {})
  };
}

/** A view as the renderer's record of the profile (`MongoProfileRecord`). */
export function profileRecordOf(view: MongoProfileView): MongoProfileRecord {
  const {
    password: _password,
    x509CertificatePassphrase: _passphrase,
    awsSecretAccessKey: _secretKey,
    awsSessionToken: _token,
    sshConfig,
    ...rest
  } = seedOfView(view);
  const record: MongoProfileRecord = { ...rest, configRevision: view.configRevision };
  if (sshConfig) {
    const { password: _sshPassword, ...ssh } = sshConfig;
    record.sshConfig = ssh;
  }
  if (view.serverVersion) record.serverVersion = view.serverVersion;
  return record;
}
