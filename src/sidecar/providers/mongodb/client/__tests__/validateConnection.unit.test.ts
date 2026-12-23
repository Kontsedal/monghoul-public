import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { validateConnection } from '@sidecar/providers/mongodb/client/validateConnection';

function makeConnection(overrides: Partial<ConnectionData> = {}): ConnectionData {
  return {
    id: 'test',
    name: 'Test',
    uri: 'mongodb://localhost:27017',
    databases: [],
    ...overrides
  } as ConnectionData;
}

describe('validateConnection', () => {
  it('passes for valid URI', () => {
    expect(() => validateConnection(makeConnection())).not.toThrow();
  });

  it('throws when URI is empty', () => {
    expect(() => validateConnection(makeConnection({ uri: '' }))).toThrow(
      'Connection URI is required'
    );
  });

  it('throws when URI is malformed', () => {
    expect(() => validateConnection(makeConnection({ uri: 'not-a-url' }))).toThrow(
      'Invalid connection URI'
    );
  });

  it('throws when SCRAM auth is missing username', () => {
    expect(() =>
      validateConnection(makeConnection({ authMethod: 'scram-sha-256', password: 'p' }))
    ).toThrow('Username is required');
  });

  it('passes for no-auth connections', () => {
    expect(() => validateConnection(makeConnection({ authMethod: 'none' }))).not.toThrow();
  });

  it('throws when SSH is enabled without host', () => {
    expect(() =>
      validateConnection(
        makeConnection({
          sshConfig: {
            enabled: true,
            host: '',
            port: 22,
            username: 'user',
            authMethod: 'password',
            password: 'pass'
          }
        })
      )
    ).toThrow('SSH host is required');
  });

  it('throws when SSH is enabled without username', () => {
    expect(() =>
      validateConnection(
        makeConnection({
          sshConfig: {
            enabled: true,
            host: 'bastion.example.com',
            port: 22,
            username: '',
            authMethod: 'password',
            password: 'pass'
          }
        })
      )
    ).toThrow('SSH username is required');
  });

  it('throws when SSH password auth is missing password', () => {
    expect(() =>
      validateConnection(
        makeConnection({
          sshConfig: {
            enabled: true,
            host: 'bastion.example.com',
            port: 22,
            username: 'user',
            authMethod: 'password'
          }
        })
      )
    ).toThrow('SSH password is required');
  });

  it('throws when SSH key auth is missing private key path', () => {
    expect(() =>
      validateConnection(
        makeConnection({
          sshConfig: {
            enabled: true,
            host: 'bastion.example.com',
            port: 22,
            username: 'user',
            authMethod: 'privateKey'
          }
        })
      )
    ).toThrow('SSH private key path is required');
  });

  it('passes when SSH config is valid with password', () => {
    expect(() =>
      validateConnection(
        makeConnection({
          sshConfig: {
            enabled: true,
            host: 'bastion.example.com',
            port: 22,
            username: 'user',
            authMethod: 'password',
            password: 'secret'
          }
        })
      )
    ).not.toThrow();
  });

  it('passes when SSH config is valid with private key', () => {
    expect(() =>
      validateConnection(
        makeConnection({
          sshConfig: {
            enabled: true,
            host: 'bastion.example.com',
            port: 22,
            username: 'user',
            authMethod: 'privateKey',
            privateKeyPath: '/home/user/.ssh/id_rsa'
          }
        })
      )
    ).not.toThrow();
  });

  it('skips SSH validation when SSH is disabled', () => {
    expect(() =>
      validateConnection(
        makeConnection({
          sshConfig: {
            enabled: false,
            host: '',
            port: 22,
            username: '',
            authMethod: 'password'
          }
        })
      )
    ).not.toThrow();
  });

  it('throws when replica-set type is missing replicaSetName', () => {
    expect(() => validateConnection(makeConnection({ connectionType: 'replica-set' }))).toThrow(
      'Replica set name is required'
    );
  });

  it('passes for replica-set with name', () => {
    expect(() =>
      validateConnection(makeConnection({ connectionType: 'replica-set', replicaSetName: 'rs0' }))
    ).not.toThrow();
  });

  it('passes for direct connection type', () => {
    expect(() => validateConnection(makeConnection({ connectionType: 'direct' }))).not.toThrow();
  });
});
