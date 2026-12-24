/**
 * The passwords inside a connection URI, taken out before storage and put back to connect.
 * `connections.uri` is plain text, read without the secrets key, so credentials live only in the
 * encrypted `authConfig`. Parsing is hand-rolled (`new URL()` cannot read seed lists), and every
 * function returns its input unchanged when it cannot parse it.
 */

import { splitUri } from '@shared/providers/mongodb/mongoUriEndpoint';
import {
  AWS_SESSION_TOKEN_KEY,
  decodeOptionValue,
  isEntry,
  isOption,
  optionSection,
  readRecord,
  splitOptions,
  withOptions,
  writeRecord
} from '@shared/providers/mongodb/mongoUriOptions';

/**
 * The parser, `sameEndpoint` and `stripUriPassword` live in `shared/`, because the renderer needs
 * the same answers; they are re-exported here.
 */
export { sameEndpoint, stripUriPassword } from '@shared/providers/mongodb/mongoUriEndpoint';

/** The option layer is shared: the renderer lifts `AWS_SESSION_TOKEN` from a pasted URI too. */

/**
 * Inject a password only when the URI names a user and has no credential: never overwrite one
 * typed.
 */
export function injectUriPassword(uri: string, password: string): string {
  const parts = splitUri(uri);
  if (!parts || parts.userInfo === '' || parts.userInfo.includes(':')) return uri;
  return `${parts.scheme}${parts.userInfo}:${encodeURIComponent(password)}${parts.tail}`;
}

/**
 * Credential-bearing options and their owners. A proxy password without its host is refused by the
 * driver, so `preserveUnchangedSecrets` clears it.
 */
const URI_OPTION_SECRETS = {
  proxyPassword: 'proxyHost',
  tlsCertificateKeyFilePassword: 'tlsCertificateKeyFile'
} as const;

/**
 * `AWS_SESSION_TOKEN` inside `authMechanismProperties`, kept out of the plain column. Matched
 * without case. Its field is not `awsSessionToken`, which rule 1b would clear in URI mode, and its
 * owner is `authMechanism`, since the strip may drop the properties option.
 */
const URI_RECORD_SECRETS = {
  uriAwsSessionToken: {
    option: 'authMechanismProperties',
    key: AWS_SESSION_TOKEN_KEY,
    owner: 'authMechanism'
  }
} as const;

/** A secret the URI carried as a plain `name=value` option. */
type PlainOptionSecret = keyof typeof URI_OPTION_SECRETS;

/** A secret the URI carried as one entry inside a record option. */
type RecordOptionSecret = keyof typeof URI_RECORD_SECRETS;

/** One secret from either map. Also the `authConfig` field the value is kept in. */
export type UriOptionSecret = PlainOptionSecret | RecordOptionSecret;

const PLAIN_SECRET_NAMES = Object.keys(URI_OPTION_SECRETS) as PlainOptionSecret[];
const RECORD_SECRET_NAMES = Object.keys(URI_RECORD_SECRETS) as RecordOptionSecret[];

export const URI_OPTION_SECRET_NAMES: UriOptionSecret[] = [
  ...PLAIN_SECRET_NAMES,
  ...RECORD_SECRET_NAMES
];

function isRecordSecret(secret: UriOptionSecret): secret is RecordOptionSecret {
  return secret in URI_RECORD_SECRETS;
}

/** The option a stored secret belongs to, from whichever map holds it. */
function ownerOption(secret: UriOptionSecret): string {
  return isRecordSecret(secret) ? URI_RECORD_SECRETS[secret].owner : URI_OPTION_SECRETS[secret];
}

/** Strip option-borne passwords; returns the URI and the secrets by option. Empty values stay. */
export function stripUriOptionSecrets(uri: string): {
  uri: string;
  secrets: Partial<Record<UriOptionSecret, string>>;
} {
  const section = optionSection(uri);
  if (!section) return { uri, secrets: {} };

  const options = splitOptions(uri.slice(section.start + 1, section.end));
  const secrets: Partial<Record<UriOptionSecret, string>> = {};
  const kept: string[] = [];

  for (const option of options) {
    const plain = PLAIN_SECRET_NAMES.find((secret) => isOption(option, secret));
    if (plain) {
      // A repeated option is not a choice between two values: the driver refuses the whole URI
      // with `URI option "proxyPassword" cannot appear more than once in the connection string`
      // (measured on mongodb@7.6.0). So the last one is stored to keep this loop simple, and
      // nothing downstream can act on it, because such a URI never opens a client.
      if (option.value !== '') secrets[plain] = decodeOptionValue(option.value);
      continue;
    }

    const record = RECORD_SECRET_NAMES.find((secret) =>
      isOption(option, URI_RECORD_SECRETS[secret].option)
    );
    if (!record) {
      kept.push(option.text);
      continue;
    }

    const { key } = URI_RECORD_SECRETS[record];
    const entries = readRecord(option.value);
    const held = entries.filter((entry) => isEntry(entry, key));
    if (held.length === 0) {
      kept.push(option.text);
      continue;
    }

    // The LAST entry wins for a repeated key, which is what the record's own parser answers.
    const value = held[held.length - 1]?.value ?? '';
    if (value !== '') secrets[record] = value;

    // The option is dropped when the entry was all it held, rather than left empty:
    // `authMechanismProperties=` with no value is a parse error the driver refuses.
    const left = entries.filter((entry) => !isEntry(entry, key));
    if (left.length > 0) kept.push(`${option.name}=${writeRecord(left)}`);
  }

  if (Object.keys(secrets).length === 0) return { uri, secrets: {} };
  return { uri: withOptions(uri, section, kept), secrets };
}

/** The `authMechanism` value; MONGODB-AWS changes how credentials reach the driver. */
function uriAuthMechanism(uri: string): string | undefined {
  const section = optionSection(uri);
  if (!section) return undefined;
  const options = splitOptions(uri.slice(section.start + 1, section.end));
  const named = options.filter((option) => isOption(option, 'authMechanism'));
  const last = named[named.length - 1];
  return last ? decodeOptionValue(last.value) : undefined;
}

/** True when the URI asks for MONGODB-AWS, the one mechanism that refuses its own credentials. */
export function uriUsesAwsMechanism(uri: string): boolean {
  return uriAuthMechanism(uri)?.toUpperCase() === 'MONGODB-AWS';
}

/**
 * True when the URI asks for MONGODB-OIDC with the browser sign-in. A URI that names a machine
 * `ENVIRONMENT` (Azure, GCP, a token file) is the driver's own flow and is left to it.
 */
export function uriUsesOidcHumanFlow(uri: string): boolean {
  if (uriAuthMechanism(uri)?.toUpperCase() !== 'MONGODB-OIDC') return false;
  return !/[?&]authMechanismProperties=[^&]*ENVIRONMENT(:|%3A)/i.test(uri);
}

/** MONGODB-AWS only: the driver refuses a username, which is the access key id. */
export function stripUriUserInfo(uri: string): string {
  const parts = splitUri(uri);
  if (!parts || parts.userInfo === '') return uri;
  // `tail` begins with the `@`, which goes with the userinfo it separated.
  return `${parts.scheme}${parts.tail.slice(1)}`;
}

/** True when the URI still names the option a stored secret belongs to. */
export function ownsUriOptionSecret(uri: string, secret: UriOptionSecret): boolean {
  const section = optionSection(uri);
  if (!section) return false;
  const owner = ownerOption(secret);
  return splitOptions(uri.slice(section.start + 1, section.end)).some((option) =>
    isOption(option, owner)
  );
}

/**
 * Put option-borne passwords back when the owner is still named and the URI lacks one. Record
 * secrets go through `AWS_CREDENTIAL_PROVIDER` instead.
 */
export function injectUriOptionSecrets(
  uri: string,
  secrets: Partial<Record<UriOptionSecret, string>>
): string {
  const section = optionSection(uri);
  // No option section at all, so no secret has an owner in this URI to belong to.
  if (!section) return uri;

  const options = splitOptions(uri.slice(section.start + 1, section.end));
  const names = (name: string): boolean => options.some((option) => isOption(option, name));

  const added: string[] = [];
  for (const secret of PLAIN_SECRET_NAMES) {
    const value = secrets[secret];
    if (!value) continue;
    if (!names(URI_OPTION_SECRETS[secret])) continue;
    if (names(secret)) continue;
    added.push(`${secret}=${encodeURIComponent(value)}`);
  }

  if (added.length === 0) return uri;
  return withOptions(uri, section, [...options.map((option) => option.text), ...added]);
}
