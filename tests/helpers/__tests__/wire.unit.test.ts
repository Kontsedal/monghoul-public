import { describe, expect, it } from 'bun:test';
import { secretsOnTheWire, wireText } from '@tests/helpers/wire';

describe('wireText', () => {
  it('drops a key whose value is undefined, as the HTTP link does', () => {
    expect(wireText({ a: 1, b: undefined, c: [undefined] })).toBe('{"a":1,"c":[null]}');
  });

  it('writes a Date the way the transformer sends it', () => {
    expect(wireText({ at: new Date('2026-01-02T03:04:05.000Z') })).toBe(
      '{"at":{"__date":"2026-01-02T03:04:05.000Z"}}'
    );
  });

  it('reads an answer with nothing in it as empty text', () => {
    expect(wireText(undefined)).toBe('');
  });
});

describe('secretsOnTheWire', () => {
  const answer = {
    profile: { host: 'db.example', auth: { username: 'app' } },
    nested: [{ note: 'the key is s3cr3t-token' }],
    quoted: 'pa"ss\\word'
  };

  it('finds a secret at any depth, and inside a longer string', () => {
    expect(
      secretsOnTheWire(answer, { secrets: ['s3cr3t-token', 'hunter2'], control: 'db.example' })
    ).toEqual(['s3cr3t-token']);
  });

  it('finds a secret that JSON escapes', () => {
    expect(secretsOnTheWire(answer, { secrets: ['pa"ss\\word'], control: 'app' })).toEqual([
      'pa"ss\\word'
    ]);
  });

  it('does not find a secret in a key whose value is undefined, as the client does not', () => {
    const dropped = { host: 'db.example', password: undefined, hint: 'none' };
    expect(secretsOnTheWire(dropped, { secrets: ['password'], control: 'db.example' })).toEqual([]);
  });

  it('refuses a control the answer does not hold, so a check of the wrong value cannot pass', () => {
    expect(() =>
      secretsOnTheWire(answer, { secrets: ['hunter2'], control: 'elsewhere.example' })
    ).toThrow('the control "elsewhere.example" is not in the answer');
  });

  it('refuses an empty secret, which every text holds, and an empty list', () => {
    expect(() => secretsOnTheWire(answer, { secrets: [''], control: 'app' })).toThrow('not empty');
    expect(() => secretsOnTheWire(answer, { secrets: [], control: 'app' })).toThrow('not empty');
  });
});
