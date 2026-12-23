import { describe, expect, it } from 'bun:test';
import { buildUri, modifyUriForTunnel, parseUri } from '@sidecar/providers/mongodb/client/mongoUri';

describe('mongoUri', () => {
  describe('parseUri', () => {
    it('extracts host and port from standard URI', () => {
      const result = parseUri('mongodb://myhost:12345');
      expect(result.host).toBe('myhost');
      expect(result.port).toBe(12345);
    });

    it('defaults to localhost:27017 for minimal URI', () => {
      const result = parseUri('mongodb://localhost');
      expect(result.host).toBe('localhost');
      expect(result.port).toBe(27017);
    });

    it('falls back to localhost:27017 for malformed URI', () => {
      const result = parseUri('not-a-uri');
      expect(result.host).toBe('localhost');
      expect(result.port).toBe(27017);
    });

    it('falls back for empty string', () => {
      const result = parseUri('');
      expect(result.host).toBe('localhost');
      expect(result.port).toBe(27017);
    });

    it('handles URI with credentials', () => {
      const result = parseUri('mongodb://user:pass@db.example.com:27018');
      expect(result.host).toBe('db.example.com');
      expect(result.port).toBe(27018);
    });

    it('handles URI with database path', () => {
      const result = parseUri('mongodb://host:27017/mydb');
      expect(result.host).toBe('host');
      expect(result.port).toBe(27017);
    });
  });

  describe('modifyUriForTunnel', () => {
    it('replaces host and port with tunnel values', () => {
      const result = modifyUriForTunnel('mongodb://remotehost:27017/mydb', 54321);
      expect(result).toContain('127.0.0.1');
      expect(result).toContain('54321');
    });

    it('preserves database path', () => {
      const result = modifyUriForTunnel('mongodb://remotehost:27017/mydb', 12345);
      expect(result).toContain('/mydb');
    });

    it('preserves query parameters', () => {
      const result = modifyUriForTunnel('mongodb://host:27017/db?ssl=true', 11111);
      expect(result).toContain('ssl=true');
    });

    it('falls back for malformed URI', () => {
      const result = modifyUriForTunnel('not-a-uri', 9999);
      expect(result).toBe('mongodb://127.0.0.1:9999');
    });
  });

  describe('buildUri', () => {
    it('builds basic URI', () => {
      const uri = buildUri({ host: 'localhost', port: 27017 });
      expect(uri).toBe('mongodb://localhost:27017');
    });

    it('includes credentials', () => {
      const uri = buildUri({
        host: 'localhost',
        port: 27017,
        username: 'admin',
        password: 'secret'
      });
      expect(uri).toBe('mongodb://admin:secret@localhost:27017');
    });

    it('encodes special characters in credentials', () => {
      const uri = buildUri({
        host: 'localhost',
        port: 27017,
        username: 'user@domain',
        password: 'p@ss:word'
      });
      expect(uri).toContain('user%40domain');
      expect(uri).toContain('p%40ss%3Aword');
    });

    it('includes username without password', () => {
      const uri = buildUri({
        host: 'localhost',
        port: 27017,
        username: 'admin'
      });
      expect(uri).toBe('mongodb://admin@localhost:27017');
    });

    it('includes database', () => {
      const uri = buildUri({
        host: 'localhost',
        port: 27017,
        database: 'mydb'
      });
      expect(uri).toBe('mongodb://localhost:27017/mydb');
    });

    it('always includes authSource when provided (unlike shared mongoUri)', () => {
      const uri = buildUri({
        host: 'localhost',
        port: 27017,
        authSource: 'admin'
      });
      // buildUri always includes authSource, unlike shared/mongoUri which skips 'admin'
      expect(uri).toContain('authSource=admin');
    });

    it('includes replicaSet', () => {
      const uri = buildUri({
        host: 'host1',
        port: 27017,
        replicaSet: 'rs0'
      });
      expect(uri).toContain('replicaSet=rs0');
    });

    it('includes ssl flag', () => {
      const uri = buildUri({
        host: 'localhost',
        port: 27017,
        ssl: true
      });
      expect(uri).toContain('ssl=true');
    });

    it('combines all options', () => {
      const uri = buildUri({
        host: 'db.example.com',
        port: 27018,
        username: 'admin',
        password: 'pass',
        database: 'prod',
        authSource: '$external',
        replicaSet: 'rs0',
        ssl: true
      });
      expect(uri).toMatch(/^mongodb:\/\/admin:pass@db\.example\.com:27018\/prod\?/);
      expect(uri).toContain('authSource=%24external');
      expect(uri).toContain('replicaSet=rs0');
      expect(uri).toContain('ssl=true');
    });

    it('does not add query params when none specified', () => {
      const uri = buildUri({ host: 'localhost', port: 27017 });
      expect(uri).not.toContain('?');
    });
  });
});
