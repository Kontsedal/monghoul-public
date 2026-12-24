/**
 * The PostgreSQL catalog's page tokens.
 *
 * A token is the base64url JSON of its body, a dot, and the base64url HMAC-SHA256 of that text
 * under a key the process makes at start. So a restart refuses every older token, and a changed
 * token fails the signature check. The body binds the profile, its configuration revision, the
 * parent's locator key, the kinds and `showSystem`, so a token cannot continue another listing,
 * another group or another revision. It holds the listing's ID, the last item's boundary and the
 * time it expires. A token gives no access: the route checks the profile and its feature first.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { CatalogTokenError } from '../providerUnavailable';

/** How long a token continues its listing. */
export const CATALOG_TOKEN_TTL_MS = 10 * 60_000;

/** What a listing is: a token continues only the listing it came from. */
export interface CatalogTokenScope {
  connectionId: string;
  revision: number;
  /** The parent's locator key, or `root`. */
  parentKey: string;
  /** The schema's kinds, sorted; empty for a database or a schema listing. */
  kinds: readonly string[];
  showSystem: boolean;
}

/** The last item of a page in the listing's order: the name, the kind, then the OID. */
export interface CatalogBoundary {
  name: string;
  kind: string;
  /** The OID as decimal text: an OID does not fit every JSON reader as a number. */
  oid: string;
}

interface TokenBody extends CatalogTokenScope {
  v: 1;
  /** A random ID the first page makes; every later page of the listing keeps it. */
  listing: string;
  boundary: CatalogBoundary;
  expiresAt: number;
}

const encode = (text: string) => Buffer.from(text, 'utf8').toString('base64url');

export class CatalogTokens {
  readonly #key: Buffer;
  readonly #now: () => number;

  constructor(options: { key?: Buffer; now?: () => number } = {}) {
    this.#key = options.key ?? randomBytes(32);
    this.#now = options.now ?? Date.now;
  }

  /** A new listing's ID, for its first page. */
  newListing(): string {
    return randomBytes(12).toString('base64url');
  }

  sign(scope: CatalogTokenScope, listing: string, boundary: CatalogBoundary): string {
    const body: TokenBody = {
      v: 1,
      connectionId: scope.connectionId,
      revision: scope.revision,
      parentKey: scope.parentKey,
      kinds: [...scope.kinds],
      showSystem: scope.showSystem,
      listing,
      boundary,
      expiresAt: this.#now() + CATALOG_TOKEN_TTL_MS
    };
    const text = encode(JSON.stringify(body));
    return `${text}.${this.#mac(text).toString('base64url')}`;
  }

  /**
   * The listing and the boundary a token continues, after every check. A token of another
   * scope, an older revision or a past time throws `CatalogTokenError`.
   */
  open(token: string, scope: CatalogTokenScope): { listing: string; boundary: CatalogBoundary } {
    const dot = token.indexOf('.');
    if (dot <= 0 || dot !== token.lastIndexOf('.')) throw new CatalogTokenError('malformed');
    const text = token.slice(0, dot);
    const mac = Buffer.from(token.slice(dot + 1), 'base64url');
    const expected = this.#mac(text);
    if (mac.length !== expected.length || !timingSafeEqual(mac, expected)) {
      throw new CatalogTokenError('signature');
    }
    const body = parseBody(text);
    if (
      body.connectionId !== scope.connectionId ||
      body.parentKey !== scope.parentKey ||
      body.showSystem !== scope.showSystem ||
      JSON.stringify(body.kinds) !== JSON.stringify(scope.kinds)
    ) {
      throw new CatalogTokenError('listing');
    }
    if (body.revision !== scope.revision) throw new CatalogTokenError('revision');
    if (this.#now() >= body.expiresAt) throw new CatalogTokenError('expired');
    return { listing: body.listing, boundary: body.boundary };
  }

  #mac(text: string): Buffer {
    return createHmac('sha256', this.#key).update(text, 'utf8').digest();
  }
}

/** The body of a token whose signature held. A body of another shape is malformed. */
function parseBody(text: string): TokenBody {
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
  } catch {
    throw new CatalogTokenError('malformed');
  }
  const b = body as Partial<TokenBody> | null;
  const boundary = b?.boundary as Partial<CatalogBoundary> | undefined;
  if (
    b?.v !== 1 ||
    typeof b.connectionId !== 'string' ||
    typeof b.revision !== 'number' ||
    typeof b.parentKey !== 'string' ||
    !Array.isArray(b.kinds) ||
    typeof b.showSystem !== 'boolean' ||
    typeof b.listing !== 'string' ||
    typeof b.expiresAt !== 'number' ||
    typeof boundary?.name !== 'string' ||
    typeof boundary.kind !== 'string' ||
    typeof boundary.oid !== 'string' ||
    !/^\d{1,10}$/.test(boundary.oid)
  ) {
    throw new CatalogTokenError('malformed');
  }
  return b as TokenBody;
}
