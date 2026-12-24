import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { createAuthStrategy } from '@sidecar/providers/mongodb/auth/createAuthStrategy';
import { AWSIAMAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/awsiamAuthStrategy';
import { KerberosAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/kerberosAuthStrategy';
import { LDAPAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/ldapAuthStrategy';
import { NoAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/noAuthStrategy';
import { ScramAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/scramAuthStrategy';
import { UsernamePasswordAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/usernamePasswordAuthStrategy';
import { X509AuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/x509AuthStrategy';

function makeConnection(overrides: Partial<ConnectionData> = {}): ConnectionData {
  return {
    id: 'test',
    name: 'Test',
    uri: 'mongodb://localhost:27017',
    databases: [],
    ...overrides
  } as ConnectionData;
}

describe('createAuthStrategy', () => {
  it('returns NoAuthStrategy for authMethod "none"', () => {
    const strategy = createAuthStrategy(makeConnection({ authMethod: 'none' }));
    expect(strategy).toBeInstanceOf(NoAuthStrategy);
  });

  it('returns NoAuthStrategy when authMethod is undefined', () => {
    const strategy = createAuthStrategy(makeConnection());
    expect(strategy).toBeInstanceOf(NoAuthStrategy);
  });

  it('returns ScramAuthStrategy for "scram-sha-1"', () => {
    const strategy = createAuthStrategy(makeConnection({ authMethod: 'scram-sha-1' }));
    expect(strategy).toBeInstanceOf(ScramAuthStrategy);
    expect(strategy.getAuthMechanism()).toBe('SCRAM-SHA-1');
  });

  it('returns ScramAuthStrategy for "scram-sha-256"', () => {
    const strategy = createAuthStrategy(makeConnection({ authMethod: 'scram-sha-256' }));
    expect(strategy).toBeInstanceOf(ScramAuthStrategy);
    expect(strategy.getAuthMechanism()).toBe('SCRAM-SHA-256');
  });

  it('returns UsernamePasswordAuthStrategy for "username-password"', () => {
    const strategy = createAuthStrategy(makeConnection({ authMethod: 'username-password' }));
    expect(strategy).toBeInstanceOf(UsernamePasswordAuthStrategy);
  });

  it('returns X509AuthStrategy for "x509"', () => {
    const strategy = createAuthStrategy(makeConnection({ authMethod: 'x509' }));
    expect(strategy).toBeInstanceOf(X509AuthStrategy);
  });

  it('returns LDAPAuthStrategy for "ldap"', () => {
    const strategy = createAuthStrategy(makeConnection({ authMethod: 'ldap' }));
    expect(strategy).toBeInstanceOf(LDAPAuthStrategy);
  });

  it('returns KerberosAuthStrategy for "kerberos"', () => {
    const strategy = createAuthStrategy(makeConnection({ authMethod: 'kerberos' }));
    expect(strategy).toBeInstanceOf(KerberosAuthStrategy);
  });

  it('returns AWSIAMAuthStrategy for "aws-iam"', () => {
    const strategy = createAuthStrategy(makeConnection({ authMethod: 'aws-iam' }));
    expect(strategy).toBeInstanceOf(AWSIAMAuthStrategy);
  });

  it('throws for unsupported auth method', () => {
    expect(() => createAuthStrategy(makeConnection({ authMethod: 'magic' as any }))).toThrow(
      'Unsupported authentication method: magic'
    );
  });
});
