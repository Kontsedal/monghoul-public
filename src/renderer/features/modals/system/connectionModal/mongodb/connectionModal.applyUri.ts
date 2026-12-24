/**
 * Fills the connection editor's fields from a pasted MongoDB connection string, and says in a toast
 * what the fields cannot hold.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { type ConnectionFormSnapshot, parseMongoUri } from '../connectionModal.helpers';
import { OIDC_MACHINE_SIGN_IN_FORM_TEXT } from './connectionModal.oidc';

/** A signal or a field: what a snapshot reads and a re-seed writes. */
export interface Settable<T> {
  readonly value: T;
  peek(): T;
  set(value: T): void;
}

/** Each snapshot field's signal. */
export type ConnectionFormFields = {
  [K in keyof ConnectionFormSnapshot]: Settable<ConnectionFormSnapshot[K]>;
};

export function applyUriToFields(ctx: Ctx, fields: ConnectionFormFields, uriStr: string): void {
  const parsed = parseMongoUri(uriStr);
  // A `return` on its own is what made a malformed paste look like a no-op: the fields
  // stayed on their old values and nothing said the string had not been read.
  if (!parsed) {
    ctx.deps.toast.error('That does not look like a MongoDB connection string.');
    return;
  }
  if (parsed.additionalHosts.length > 0) {
    // The form describes one host. Saying so beats applying the first seed silently, which
    // is a different cluster address than the one the user pasted.
    ctx.deps.toast.warning(
      `Individual Fields describes one host, so only ${parsed.host}:${parsed.port} was taken — ` +
        `${parsed.additionalHosts.join(', ')} ${parsed.additionalHosts.length === 1 ? 'was' : 'were'} dropped. ` +
        'Use Connection String to keep the whole seed list.'
    );
  }
  fields.srvMode.set(parsed.isSrv);
  fields.host.set(parsed.host);
  fields.port.set(parsed.port);

  /**
   * A MONGODB-AWS URI carries the AWS key in its userinfo, so it fills the AWS fields and clears
   * the username fields.
   */
  if (parsed.authMethod === 'aws-iam') {
    fields.awsAccessKeyId.set(parsed.username || fields.awsAccessKeyId.value);
    fields.awsSecretAccessKey.set(parsed.password || fields.awsSecretAccessKey.value);
    fields.awsSessionToken.set(parsed.awsSessionToken || fields.awsSessionToken.value);
    fields.username.set('');
    fields.password.set('');
  } else if (parsed.authMethod === 'oidc') {
    // The string's user is the hint for the identity provider. OIDC sends no password.
    fields.username.set(parsed.username);
    if (parsed.oidcMachineSignIn && fields.connectionMode.peek() === 'form') {
      ctx.deps.toast.warning(OIDC_MACHINE_SIGN_IN_FORM_TEXT);
    }
  } else {
    fields.username.set(parsed.username);
    /**
     * A parsed password wins; a URI without one keeps the field. A stored URI has none, and
     * blanking the field would read as a clear on save.
     */
    fields.password.set(parsed.password || fields.password.value);
  }
  fields.defaultDatabase.set(parsed.defaultDatabase);
  fields.authSource.set(parsed.authSource);
  fields.authMethod.set(parsed.authMethod);
  fields.sslEnabled.set(parsed.sslEnabled);
  fields.allowInvalidCertificates.set(parsed.allowInvalidCertificates);
  fields.connectionType.set(parsed.connectionType);
  fields.replicaSetName.set(parsed.replicaSetName);
  fields.readPreference.set(parsed.readPreference);
  fields.extraParams.set(parsed.extraParams);
}
