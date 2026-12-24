import { describe, expect, it } from 'bun:test';
import type { PeerCertificate } from 'node:tls';
import {
  postgresDialHost,
  postgresHostOf,
  postgresTlsOptions
} from '@sidecar/providers/postgresql/client/postgresqlTls';

/** The `pg` TLS settings of a PostgreSQL profile. */

const CERT_FOR = (names: string): PeerCertificate =>
  ({ subject: { CN: 'x' }, subjectaltname: names }) as unknown as PeerCertificate;

describe('postgresTlsOptions', () => {
  it('disable is no TLS; require is TLS with no check, and refuses a CA', () => {
    expect(postgresTlsOptions({ mode: 'disable', savedHost: 'db.example.com' })).toBe(false);
    expect(postgresTlsOptions({ mode: 'require', savedHost: 'db.example.com' })).toEqual({
      rejectUnauthorized: false
    });
    expect(() =>
      postgresTlsOptions({ mode: 'require', savedHost: 'db.example.com', caPem: 'PEM' })
    ).toThrow('A CA needs the verify-full mode: require does not check the chain.');
  });

  it('verify-full checks a DNS name through servername, with the profile CA when given', () => {
    expect(postgresTlsOptions({ mode: 'verify-full', savedHost: 'db.example.com' })).toEqual({
      rejectUnauthorized: true,
      servername: 'db.example.com'
    });
    expect(
      postgresTlsOptions({ mode: 'verify-full', savedHost: 'db.example.com', caPem: 'PEM' })
    ).toEqual({ rejectUnauthorized: true, ca: 'PEM', servername: 'db.example.com' });
    // SNI has no case and no trailing dot.
    expect(postgresTlsOptions({ mode: 'verify-full', savedHost: 'DB.Example.COM.' })).toEqual({
      rejectUnauthorized: true,
      servername: 'db.example.com'
    });
  });

  it('verify-full checks an IP literal against the IP, and sends no IP as SNI', () => {
    for (const savedHost of ['10.1.2.3', '::1', '[::1]', 'fe80::1%eth0']) {
      const options = postgresTlsOptions({ mode: 'verify-full', savedHost });
      if (options === false) throw new Error('expected TLS');
      expect(options.servername).toBeUndefined();
      expect(options.rejectUnauthorized).toBe(true);
      const ip = savedHost.replace(/^\[(.*)\]$/, '$1').replace(/%.*$/, '');
      // The dial host does not matter: the check uses the saved IP, without a zone.
      expect(
        options.checkServerIdentity?.('127.0.0.1', CERT_FOR(`IP Address:${ip}`))
      ).toBeUndefined();
      expect(options.checkServerIdentity?.(ip, CERT_FOR('IP Address:10.9.9.9'))).toBeInstanceOf(
        Error
      );
    }
  });

  it('refuses an empty host or one with outer whitespace', () => {
    for (const savedHost of ['', ' 10.0.0.1', 'db.example.com ', '\tdb']) {
      expect(() => postgresTlsOptions({ mode: 'verify-full', savedHost })).toThrow(
        'A PostgreSQL host must not be empty or have outer whitespace.'
      );
      expect(() => postgresDialHost(savedHost, false)).toThrow();
    }
  });
});

describe('the dial host', () => {
  it('is 127.0.0.1 through a tunnel, else the saved host without IPv6 brackets', () => {
    expect(postgresDialHost('db.example.com', true)).toBe('127.0.0.1');
    expect(postgresDialHost('db.example.com', false)).toBe('db.example.com');
    expect(postgresDialHost('[::1]', false)).toBe('::1');
    expect(postgresHostOf('[2001:db8::5]')).toBe('2001:db8::5');
    expect(postgresHostOf('fe80::1%eth0')).toBe('fe80::1%eth0');
  });
});
