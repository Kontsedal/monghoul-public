import { describe, expect, it } from 'bun:test';
import {
  collectionOfFileName,
  fileNameOfCollection
} from '@sidecar/dataTransfer/collectionFileNames';

/**
 * A collection's file name in a database export, and back: no name leaves the chosen directory,
 * writes an NTFS stream or fails on Windows.
 */

describe('fileNameOfCollection', () => {
  it('keeps an ordinary name as it is', () => {
    for (const name of ['orders', 'order_items', 'Orders.2026', 'наказ', 'a.b.c', 'with space']) {
      expect(fileNameOfCollection(name)).toBe(name);
    }
  });

  it('encodes the path separators and `..`, so no name leaves the directory', () => {
    expect(fileNameOfCollection('a/../b')).toBe('a%2F..%2Fb');
    expect(fileNameOfCollection('..\\up')).toBe('%2E.%5Cup');
    expect(fileNameOfCollection('a/../b')).not.toMatch(/[/\\]/);
  });

  it('encodes `%`, the Windows-reserved characters and the control characters', () => {
    expect(fileNameOfCollection('a%b')).toBe('a%25b');
    expect(fileNameOfCollection('a:b')).toBe('a%3Ab');
    expect(fileNameOfCollection('<>"|?*')).toBe('%3C%3E%22%7C%3F%2A');
    expect(fileNameOfCollection('tab\there')).toBe('tab%09here');
    expect(fileNameOfCollection('a\x01b\x1fc\x7f')).toBe('a%01b%1Fc%7F');
  });

  it('encodes a leading dot, and a trailing dot or space', () => {
    expect(fileNameOfCollection('.hidden')).toBe('%2Ehidden');
    expect(fileNameOfCollection('end.')).toBe('end%2E');
    expect(fileNameOfCollection('end ')).toBe('end%20');
  });

  it('encodes the first character of a reserved device name, in any case and with an extension', () => {
    expect(fileNameOfCollection('CON')).toBe('%43ON');
    expect(fileNameOfCollection('con.txt')).toBe('%63on.txt');
    expect(fileNameOfCollection('LPT9')).toBe('%4CPT9');
    expect(fileNameOfCollection('console')).toBe('console');
  });
});

describe('names that differ only in case', () => {
  it('get file names that differ in any case, and decode back to their names', () => {
    const taken = new Set<string>();
    const names = ['users', 'Users', 'USERS', 'Д', 'д'];
    const files = names.map((name) => fileNameOfCollection(name, taken));
    expect(files.slice(0, 2)).toEqual(['users', '%55%73%65%72%73']);
    expect(new Set(files.map((file) => file.toLowerCase())).size).toBe(names.length);
    expect(files.map(collectionOfFileName)).toEqual(names);
  });

  it('keep their plain form when no name of the run clashes', () => {
    const taken = new Set<string>();
    expect(['orders', 'a:b', 'Items'].map((name) => fileNameOfCollection(name, taken))).toEqual([
      'orders',
      'a%3Ab',
      'Items'
    ]);
  });
});

describe('a name too long for a file name', () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length;

  it('is shortened on whole escapes to 200 bytes, with a hash that keeps two names apart', () => {
    const colons = ':'.repeat(100);
    const shortened = fileNameOfCollection(colons);
    expect(bytes(shortened)).toBeLessThanOrEqual(200);
    expect(shortened).toMatch(/^(%3A)+~[0-9a-f]{16}$/);
    expect(fileNameOfCollection(`${colons}b`)).not.toBe(shortened);
    const wide = fileNameOfCollection('д'.repeat(150));
    expect(bytes(wide)).toBeLessThanOrEqual(200);
    // It still decodes: no escape was cut in two.
    expect(collectionOfFileName(shortened)).toMatch(/^:+~[0-9a-f]{16}$/);
  });

  it('keeps a name of up to 200 encoded bytes whole', () => {
    expect(fileNameOfCollection('a'.repeat(200))).toBe('a'.repeat(200));
  });
});

describe('collectionOfFileName', () => {
  it('decodes each encoded name back to the collection', () => {
    for (const name of [
      'a/../b',
      'a%b',
      'a:b',
      '.hidden',
      'end.',
      'end ',
      'CON',
      'con.txt',
      'tab\there'
    ]) {
      expect(collectionOfFileName(fileNameOfCollection(name))).toBe(name);
    }
  });

  it('reads a file name with no `%` as it is, and a bad escape as written', () => {
    expect(collectionOfFileName('orders')).toBe('orders');
    expect(collectionOfFileName('100%sure')).toBe('100%sure');
  });
});
