import { isLogicFile } from '@tests/helpers/client/fileKind';
import { rendererFiles } from '@tests/helpers/client/sourceText';
import { type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { describe, expect, it } from 'vitest';

/**
 * The renderer reads profiles only through the safe routes: `providerProfiles.list` and
 * `providerProfiles.get`, which carry no secret value. The typed tRPC client holds the route half:
 * a call to a route the sidecar does not register does not type-check. This file holds the other
 * half: no logic file outside the screens that own a secret reads a secret field.
 */

const files = rendererFiles().map((file) =>
  Object.assign(file, { short: file.name.slice('src/renderer/'.length) })
);

/**
 * The places a secret field is named on purpose. The connection modal holds the boxes the user
 * types into (never a stored value: it opens with the safe view). The user-management screens
 * name a MongoDB user's password, which is no profile secret.
 */
const SECRET_OWNERS = [
  'features/modals/system/connectionModal/',
  'features/modals/users/',
  'features/userManagement/'
];

const FIELD =
  /\.(password|awsSecretAccessKey|awsSessionToken|x509CertificatePassphrase|proxyPassword|tlsCertificateKeyFilePassword|uriAwsSessionToken)\b/;

/** Whether the code reads a secret field: a comment or a string does not count. */
const readsSecret = (file: SourceFile) => FIELD.test(file.bare);

describe('profile reads', { timeout: 30_000 }, () => {
  it('no logic file outside the connection modal reads a profile secret field', () => {
    const readers = files.filter(
      (f) =>
        isLogicFile(f.short) &&
        !SECRET_OWNERS.some((owner) => f.short.startsWith(owner)) &&
        readsSecret(f)
    );
    expect(readers.map((f) => f.short)).toEqual([]);
  });

  it('the control: the connection modal reads a secret field the check sees', () => {
    const modal = files.find((f) =>
      f.short.endsWith('connectionModal/mongodb/connectionModal.profileInput.ts')
    );
    expect(modal && readsSecret(modal)).toBe(true);
  });

  it('the check catches a read and skips a comment or a string', () => {
    const planted = (text: string) =>
      readsSecret(sampleSource('src/renderer/features/x/x.ts', text));
    expect(planted('const p = profile.password;')).toBe(true);
    expect(planted('const k = profile?.awsSecretAccessKey;')).toBe(true);
    expect(planted('// profile.password is never read here\nexport {};')).toBe(false);
    expect(planted("const label = 'Enter the .password';")).toBe(false);
  });
});
