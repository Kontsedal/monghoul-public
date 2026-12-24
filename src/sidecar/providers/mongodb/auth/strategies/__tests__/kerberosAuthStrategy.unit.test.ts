import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { KerberosAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/kerberosAuthStrategy';
import { GSSAPICanonicalizationValue } from 'mongodb';

/**
 * Host canonicalization has its own setting. Without one, a credential-cache path turns it on.
 *
 * That fallback stays because a connection saved before the setting existed carries none, and
 * dropping those to the driver default would be a silent connection failure in the one auth mode
 * this repo cannot test. The path itself never reaches the driver: `authMechanismProperties`
 * accepts only SERVICE_NAME, SERVICE_REALM, SERVICE_HOST and CANONICALIZE_HOST_NAME.
 */

const strategy = new KerberosAuthStrategy();

function connection(over: Partial<ConnectionData> = {}): ConnectionData {
  return {
    id: 'c1',
    name: 'Kerb',
    uri: 'mongodb://kdc.example.com:27017',
    authMethod: 'kerberos',
    username: 'testuser@TEST.LOCAL',
    ...over
  } as ConnectionData;
}

function canonicalization(over: Partial<ConnectionData> = {}) {
  return strategy.buildOptions(connection(over)).authMechanismProperties?.CANONICALIZE_HOST_NAME;
}

describe('KerberosAuthStrategy — host canonicalization', () => {
  it('sets nothing when neither the setting nor a cache path is present', () => {
    expect(canonicalization()).toBeUndefined();
  });

  /** Back-compat: a connection saved before the setting existed. */
  it('keeps the old rule for a connection saved with a cache path and no setting', () => {
    expect(canonicalization({ kerberosCredentialCache: '/tmp/krb5cc_1000' })).toBe(
      GSSAPICanonicalizationValue.on
    );
  });

  it('takes the setting over the cache path when both are present', () => {
    expect(
      canonicalization({
        kerberosCredentialCache: '/tmp/krb5cc_1000',
        kerberosCanonicalizeHostName: 'off'
      })
    ).toBe(GSSAPICanonicalizationValue.off);
  });

  it('turns canonicalization on for a connection with no cache path', () => {
    expect(canonicalization({ kerberosCanonicalizeHostName: 'forwardAndReverse' })).toBe(
      GSSAPICanonicalizationValue.forwardAndReverse
    );
  });

  it('passes forward through as the driver spells it', () => {
    expect(canonicalization({ kerberosCanonicalizeHostName: 'forward' })).toBe(
      GSSAPICanonicalizationValue.forward
    );
  });

  /*
   * `on` is the driver's `true` and `forwardAndReverse` is the string; the driver takes the same
   * branch for both. So a connection that moves from the fallback to the explicit setting does not
   * change what the driver does.
   */
  it('the old default and the explicit choice reach the same driver branch', () => {
    const oldWay = canonicalization({ kerberosCredentialCache: '/tmp/krb5cc_1000' });
    expect(oldWay === true || oldWay === GSSAPICanonicalizationValue.forwardAndReverse).toBe(true);
  });
});

describe('KerberosAuthStrategy — the rest of the options', () => {
  it('asks for GSSAPI against $external', () => {
    const options = strategy.buildOptions(connection());
    expect(options.authMechanism).toBe('GSSAPI');
    expect(options.authSource).toBe('$external');
  });

  it('defaults the service name to mongodb', () => {
    expect(strategy.buildOptions(connection()).authMechanismProperties?.SERVICE_NAME).toBe(
      'mongodb'
    );
  });

  it('takes the service name the connection names', () => {
    expect(
      strategy.buildOptions(connection({ kerberosServiceName: 'mongo-alt' }))
        .authMechanismProperties?.SERVICE_NAME
    ).toBe('mongo-alt');
  });

  it('refuses a connection with no principal', () => {
    expect(() => strategy.validate(connection({ username: undefined }))).toThrow(
      'Username (Kerberos principal) is required'
    );
  });
});
