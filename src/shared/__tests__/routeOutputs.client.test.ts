import type { AppRouter } from '@shared/appRouter';
import type { SecretPresence } from '@shared/providers/mongodb/mongoProfileInput';
import type { inferRouterOutputs } from '@trpc/server';
import { describe, expect, it } from 'vitest';

/**
 * No route answers a profile secret. The check is a type: the typecheck fails when any procedure's
 * output holds one of these keys, at any depth up to six, so a route that answers a decoded profile
 * again cannot compile. A route typed `any` would pass it; none is.
 */

type Out = inferRouterOutputs<AppRouter>;

type SecretKey =
  | 'password'
  | 'x509CertificatePassphrase'
  | 'awsSecretAccessKey'
  | 'awsSessionToken'
  | 'proxyPassword'
  | 'tlsCertificateKeyFilePassword'
  | 'uriAwsSessionToken';

type Depth = [never, 0, 1, 2, 3, 4, 5, 6];
/**
 * True when `T` holds a secret key, in an object, an array or a nested value. A record whose values
 * are all presence words (`stored`, `none`, ...) holds no secret: the safe view names each secret
 * that way.
 */
type HoldsSecret<T, D extends number = 6> = [D] extends [never]
  ? false
  : T extends readonly (infer E)[]
    ? HoldsSecret<E, Depth[D]>
    : T extends Record<string, SecretPresence>
      ? false
      : T extends object
        ? Extract<keyof T, SecretKey> extends never
          ? true extends { [K in keyof T]-?: HoldsSecret<T[K], Depth[D]> }[keyof T]
            ? true
            : false
          : true
        : false;

/** Every route whose output holds a secret, as `router.procedure`; `never` when none does. */
type Leaks = {
  [R in keyof Out]: {
    // `true extends`: a union such as `Profile | undefined` spreads to `true | false`.
    [P in keyof Out[R]]: true extends HoldsSecret<Out[R][P]>
      ? `${R & string}.${P & string}`
      : never;
  }[keyof Out[R]];
}[keyof Out];

/** `true` only when `T` is `never`: a leak makes this `false` and the line below fail. */
type IsNever<T> = [T] extends [never] ? true : false;
const noRouteLeaks: IsNever<Leaks> = true;

// The detector itself finds a secret, also behind `| undefined`, so a `never` above means
// something; a presence record is no secret.
const detectsAProfile: HoldsSecret<{ rows: { sshConfig: { password: string } }[] }> = true;
const detectsAnOptionalProfile: true extends HoldsSecret<{ password: string } | undefined>
  ? true
  : false = true;
const presenceIsNoSecret: HoldsSecret<{ secrets: { password: SecretPresence } }> = false;

// The removed routes stay removed.
const noTreeRead: IsNever<Extract<keyof Out['connectionTree'], 'get'>> = true;
const noSidebarVisibleRead: IsNever<Extract<keyof Out['uiState'], 'getSidebarVisible'>> = true;

describe('route outputs', () => {
  it('hold no profile secret, and the removed reads stay removed (checked by the typecheck)', () => {
    expect([
      noRouteLeaks,
      detectsAProfile,
      detectsAnOptionalProfile,
      presenceIsNoSecret,
      noTreeRead,
      noSidebarVisibleRead
    ]).toEqual([true, true, true, false, true, true]);
  });
});
