import { describe, expect, it } from 'bun:test';
import { createHmac } from 'node:crypto';
import { CATALOG_TOKEN_TTL_MS, CatalogTokens } from '@sidecar/providers/catalog/catalogTokens';
import { CatalogTokenError } from '@sidecar/providers/providerUnavailable';

/**
 * The PostgreSQL catalog's page tokens: a token continues only the listing it came from, at the
 * revision it came from, before it expires and before a restart.
 */

const KEY = Buffer.alloc(32, 7);
const SCOPE = {
  connectionId: 'pg-1',
  revision: 3,
  parentKey: 'a'.repeat(64),
  kinds: ['table', 'view'],
  showSystem: false
};
const BOUNDARY = { name: 'orders', kind: 'table', oid: '16384' };

function tokens(now = { at: 1_000_000 }) {
  return { tokens: new CatalogTokens({ key: KEY, now: () => now.at }), now };
}

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof CatalogTokenError) return error.reason;
    throw error;
  }
  throw new Error('the token was accepted');
}

describe('CatalogTokens', () => {
  it('a token opens for its own scope and gives back its listing and boundary', () => {
    const { tokens: t } = tokens();
    const token = t.sign(SCOPE, 'listing-1', BOUNDARY);
    expect(t.open(token, { ...SCOPE, kinds: [...SCOPE.kinds] })).toEqual({
      listing: 'listing-1',
      boundary: BOUNDARY
    });
  });

  it('each new listing has its own ID', () => {
    const { tokens: t } = tokens();
    expect(t.newListing()).not.toBe(t.newListing());
  });

  it('refuses a token for another profile, parent, kinds or system filter', () => {
    const { tokens: t } = tokens();
    const token = t.sign(SCOPE, 'l', BOUNDARY);
    expect(refusal(() => t.open(token, { ...SCOPE, connectionId: 'pg-2' }))).toBe('listing');
    expect(refusal(() => t.open(token, { ...SCOPE, parentKey: 'b'.repeat(64) }))).toBe('listing');
    expect(refusal(() => t.open(token, { ...SCOPE, kinds: ['view'] }))).toBe('listing');
    expect(refusal(() => t.open(token, { ...SCOPE, kinds: ['view', 'table'] }))).toBe('listing');
    expect(refusal(() => t.open(token, { ...SCOPE, showSystem: true }))).toBe('listing');
  });

  it('refuses a token of an older revision', () => {
    const { tokens: t } = tokens();
    const token = t.sign(SCOPE, 'l', BOUNDARY);
    expect(refusal(() => t.open(token, { ...SCOPE, revision: 4 }))).toBe('revision');
  });

  it('refuses a token after ten minutes', () => {
    const { tokens: t, now } = tokens();
    const token = t.sign(SCOPE, 'l', BOUNDARY);
    now.at += CATALOG_TOKEN_TTL_MS - 1;
    expect(t.open(token, SCOPE).listing).toBe('l');
    now.at += 1;
    expect(refusal(() => t.open(token, SCOPE))).toBe('expired');
  });

  it('refuses a token made before a restart: another process key', () => {
    const before = new CatalogTokens().sign(SCOPE, 'l', BOUNDARY);
    expect(refusal(() => new CatalogTokens().open(before, SCOPE))).toBe('signature');
  });

  it('refuses a changed body or a changed signature', () => {
    const { tokens: t } = tokens();
    const token = t.sign(SCOPE, 'l', BOUNDARY);
    const [body, mac] = token.split('.') as [string, string];
    const json = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    const changed = Buffer.from(
      JSON.stringify({ ...json, boundary: { ...json.boundary, name: 'aaa' } })
    ).toString('base64url');
    expect(refusal(() => t.open(`${changed}.${mac}`, SCOPE))).toBe('signature');
    const flipped = `${mac.slice(0, -2)}${mac.endsWith('AA') ? 'AB' : 'AA'}`;
    expect(refusal(() => t.open(`${body}.${flipped}`, SCOPE))).toBe('signature');
    expect(refusal(() => t.open(`${body}.`, SCOPE))).toBe('signature');
  });

  it('refuses a token of another shape before any JSON read', () => {
    const { tokens: t } = tokens();
    for (const bad of ['', 'abc', '.abc', 'a.b.c']) {
      expect(refusal(() => t.open(bad, SCOPE))).toBe('malformed');
    }
  });

  it('refuses a signed body of another shape as malformed', () => {
    const { tokens: t } = tokens();
    // A body this key signed, but with a boundary OID that is not decimal text.
    const sign = (body: object) => {
      const text = Buffer.from(JSON.stringify(body)).toString('base64url');
      return `${text}.${createHmac('sha256', KEY).update(text).digest('base64url')}`;
    };
    const good = {
      v: 1,
      ...SCOPE,
      listing: 'l',
      boundary: BOUNDARY,
      expiresAt: 2_000_000
    };
    expect(t.open(sign(good), SCOPE).listing).toBe('l');
    expect(
      refusal(() => t.open(sign({ ...good, boundary: { ...BOUNDARY, oid: '1; DROP' } }), SCOPE))
    ).toBe('malformed');
    expect(refusal(() => t.open(sign({ ...good, v: 2 }), SCOPE))).toBe('malformed');
    expect(refusal(() => t.open(sign({ ...good, boundary: null }), SCOPE))).toBe('malformed');
  });

  it('a refusal says to list again and names nothing of the token', () => {
    const { tokens: t } = tokens();
    const token = t.sign(SCOPE, 'secret-listing', BOUNDARY);
    try {
      t.open(token, { ...SCOPE, revision: 9 });
    } catch (error) {
      expect((error as Error).message).toContain('List it again');
      expect((error as Error).message).not.toContain('secret-listing');
      expect((error as CatalogTokenError).code).toBe('CATALOG_TOKEN_INVALID');
    }
  });
});
