import { describe, expect, it } from 'bun:test';
import { attemptMessage } from '@sidecar/operations/connectionAttempts';
import { hideSecrets } from '@sidecar/providers/profile/secretText';

/**
 * The message a connection row keeps: no host, port or address in any form a driver writes, and a
 * password that is a common word does not blank the message or show itself through the blanks.
 */

describe('attemptMessage: hiding hosts', () => {
  it('a host in another case is hidden: the driver writes hosts in lowercase', () => {
    expect(
      attemptMessage('getaddrinfo ENOTFOUND nosuch-host.example.invalid', [
        'NoSuch-Host.Example.INVALID'
      ])
    ).toBe('getaddrinfo ENOTFOUND [redacted]');
  });

  it('a replica set member and an SRV shard host the list does not name are hidden', () => {
    expect(attemptMessage('connect ECONNREFUSED mongo-2.internal:27017', [])).toBe(
      'connect ECONNREFUSED [redacted]'
    );
    expect(attemptMessage('getaddrinfo ENOTFOUND cluster0-shard-00-01.ab12c.mongodb.net', [])).toBe(
      'getaddrinfo ENOTFOUND [redacted]'
    );
    expect(attemptMessage('querySrv ENOTFOUND _mongodb._tcp.cluster0.ab12c.mongodb.net', [])).toBe(
      'querySrv ENOTFOUND [redacted]'
    );
  });

  it('a short host is hidden as a word, with its port', () => {
    expect(attemptMessage('getaddrinfo ENOTFOUND cache', ['cache'])).toBe(
      'getaddrinfo ENOTFOUND [redacted]'
    );
    expect(attemptMessage('connect ECONNREFUSED pgdb:5432', ['pgdb'])).toBe(
      'connect ECONNREFUSED [redacted]'
    );
  });

  it('a bare IPv6 address with its port is hidden; a time of day stays', () => {
    expect(attemptMessage('connect ECONNREFUSED 2001:db8::10:5432', [])).toBe(
      'connect ECONNREFUSED [redacted]'
    );
    expect(attemptMessage('connect ECONNREFUSED ::1:6379', [])).toBe(
      'connect ECONNREFUSED [redacted]'
    );
    expect(attemptMessage('the server restarts at 12:30:45 each day', [])).toBe(
      'the server restarts at 12:30:45 each day'
    );
  });
});

describe('attemptMessage: hiding passwords and users', () => {
  it('a password that is a common word keeps the message readable and hidden where echoed', () => {
    expect(
      attemptMessage(
        'password authentication failed for user "postgres"',
        ['postgres'],
        ['password']
      )
    ).toBe('password authentication failed for user "[redacted]"');
    expect(attemptMessage("AUTH failed: 'password'", [], ['password'])).toBe(
      "AUTH failed: '[redacted]'"
    );
  });

  it('a user is hidden as a whole word only, never inside a longer word', () => {
    expect(attemptMessage('role "postgres" cannot read postgresql_app', ['postgres'], [])).toBe(
      'role "[redacted]" cannot read postgresql_app'
    );
  });

  it('a password that is no common word is hidden anywhere', () => {
    expect(attemptMessage('bad key s3cr3t-77 in AUTH', [], ['s3cr3t-77'])).toBe(
      'bad key [redacted] in AUTH'
    );
  });

  it("hideSecrets keeps Redis's WRONGPASS words when the password is the word password", () => {
    expect(
      hideSecrets('WRONGPASS invalid username-password pair or user is disabled.', ['password'])
    ).toBe('WRONGPASS invalid username-password pair or user is disabled.');
    expect(hideSecrets("ERR 'password'", ['password'])).toBe("ERR '[redacted]'");
  });
});
