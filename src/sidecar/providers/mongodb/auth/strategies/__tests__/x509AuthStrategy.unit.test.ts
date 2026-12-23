import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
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

// A real temporary certificate file, so `readFileSync` in `validate()` succeeds.
const TEMP_CERT_PATH = join(tmpdir(), 'monghoul-test-x509.pem');
const NONEXISTENT_CERT_PATH = join(tmpdir(), 'monghoul-test-x509-missing.pem');

beforeAll(() => {
  writeFileSync(TEMP_CERT_PATH, '-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n');
});

afterAll(() => {
  try {
    unlinkSync(TEMP_CERT_PATH);
  } catch {
    // best-effort cleanup
  }
});

describe('X509AuthStrategy', () => {
  const strategy = new X509AuthStrategy();

  describe('getAuthMechanism', () => {
    it('returns MONGODB-X509', () => {
      expect(strategy.getAuthMechanism()).toBe('MONGODB-X509');
    });
  });

  describe('buildOptions', () => {
    it('always sets authMechanism to MONGODB-X509', () => {
      const opts = strategy.buildOptions(makeConnection());
      expect(opts.authMechanism).toBe('MONGODB-X509');
    });

    it('always sets authSource to $external', () => {
      const opts = strategy.buildOptions(makeConnection());
      expect(opts.authSource).toBe('$external');
    });

    it('sets tlsCertificateKeyFile when x509CertificatePath is provided', () => {
      const conn = makeConnection({ x509CertificatePath: '/certs/client.pem' } as any);
      const opts = strategy.buildOptions(conn);
      expect(opts.tlsCertificateKeyFile).toBe('/certs/client.pem');
    });

    it('does not set tlsCertificateKeyFile when x509CertificatePath is absent', () => {
      const opts = strategy.buildOptions(makeConnection());
      expect(opts.tlsCertificateKeyFile).toBeUndefined();
    });

    it('sets tlsCertificateKeyFilePassword when passphrase is provided', () => {
      const conn = makeConnection({ x509CertificatePassphrase: 'secret123' } as any);
      const opts = strategy.buildOptions(conn);
      expect(opts.tlsCertificateKeyFilePassword).toBe('secret123');
    });

    it('does not set tlsCertificateKeyFilePassword when passphrase is absent', () => {
      const opts = strategy.buildOptions(makeConnection());
      expect(opts.tlsCertificateKeyFilePassword).toBeUndefined();
    });

    it('sets tlsCAFile when sslConfig.caCertificatePath is provided', () => {
      const conn = makeConnection({
        sslConfig: {
          enabled: true,
          allowInvalidCertificates: false,
          caCertificatePath: '/certs/ca.pem'
        }
      });
      const opts = strategy.buildOptions(conn);
      expect(opts.tlsCAFile).toBe('/certs/ca.pem');
    });

    it('does not set tlsCAFile when sslConfig is absent', () => {
      const opts = strategy.buildOptions(makeConnection());
      expect(opts.tlsCAFile).toBeUndefined();
    });

    it('does not set tlsCAFile when sslConfig has no caCertificatePath', () => {
      const conn = makeConnection({
        sslConfig: {
          enabled: true,
          allowInvalidCertificates: false
        }
      });
      const opts = strategy.buildOptions(conn);
      expect(opts.tlsCAFile).toBeUndefined();
    });

    it('sets auth.username when username is provided', () => {
      const conn = makeConnection({ username: 'CN=myUser,OU=myDepartment,O=myOrganization' });
      const opts = strategy.buildOptions(conn);
      expect(opts.auth?.username).toBe('CN=myUser,OU=myDepartment,O=myOrganization');
    });

    it('does not set auth when username is absent', () => {
      const opts = strategy.buildOptions(makeConnection());
      expect(opts.auth).toBeUndefined();
    });

    it('builds full options with all fields populated', () => {
      const conn = makeConnection({
        username: 'CN=client',
        x509CertificatePath: '/certs/client.pem',
        x509CertificatePassphrase: 'pass',
        sslConfig: {
          enabled: true,
          allowInvalidCertificates: false,
          caCertificatePath: '/certs/ca.pem'
        }
      } as any);
      const opts = strategy.buildOptions(conn);
      expect(opts.authMechanism).toBe('MONGODB-X509');
      expect(opts.authSource).toBe('$external');
      expect(opts.tlsCertificateKeyFile).toBe('/certs/client.pem');
      expect(opts.tlsCertificateKeyFilePassword).toBe('pass');
      expect(opts.tlsCAFile).toBe('/certs/ca.pem');
      expect(opts.auth?.username).toBe('CN=client');
    });
  });

  describe('validate', () => {
    it('throws when x509CertificatePath is not provided', () => {
      expect(() => strategy.validate(makeConnection())).toThrow(
        'X.509 certificate path is required for X.509 authentication'
      );
    });

    it('throws when x509CertificatePath points to a non-existent file', () => {
      const conn = makeConnection({ x509CertificatePath: NONEXISTENT_CERT_PATH } as any);
      expect(() => strategy.validate(conn)).toThrow(
        `X.509 certificate file not found: ${NONEXISTENT_CERT_PATH}`
      );
    });

    it('does not throw when x509CertificatePath points to an existing file', () => {
      const conn = makeConnection({ x509CertificatePath: TEMP_CERT_PATH } as any);
      expect(() => strategy.validate(conn)).not.toThrow();
    });

    it('throws the file-not-found error message (not the original fs error)', () => {
      const conn = makeConnection({ x509CertificatePath: '/no/such/path/cert.pem' } as any);
      let thrownMessage = '';
      try {
        strategy.validate(conn);
      } catch (e) {
        thrownMessage = (e as Error).message;
      }
      expect(thrownMessage).toContain('X.509 certificate file not found');
      expect(thrownMessage).toContain('/no/such/path/cert.pem');
    });
  });
});
