/**
 * Resolve the collection a query tab is "about", from its persisted body.
 *
 * There are two questions here and they do not have the same answer, so there are two functions.
 *
 * `queryTabCollectionTarget` answers **what is on screen**. The last result's `collectionName` is
 * authoritative once a query has run, because the rows the user is looking at came from it. The
 * sidebar's active-row highlight (`sidebar.controller.ts` `activeCollectionTreeId`) and the
 * always-mounted `query.refreshCollection` dispatch (`data/refreshCollection.ts`) both read it.
 * The refresh reads it WHILE THE SIDEBAR IS HIDDEN, where the sidebar's own `tab.get`
 * subscription is suspended and cannot answer.
 *
 * `queryTabRevealTarget` answers **what the user is working on**, and the code leads there. A user
 * who edits the query to another collection and reveals before running it must get the new
 * collection, not the one the last result came from.
 *
 * Both fall back to the `connection:db:collection` convention in the tab title.
 */

import type { CollectionTarget } from '@renderer/platform/events';
import type { Tab } from '@shared/types';

/**
 * The collection a query's CODE names, or `undefined`.
 *
 * Three shapes, in the order a query is usually written. The dot-notation branch excludes the
 * four `db` methods that are not collection names, so `db.getSiblingDB('x')` does not report a
 * collection called `getSiblingDB`.
 */
export function collectionNameFromCode(code: string | undefined): string | undefined {
  if (!code) return undefined;

  const literal = code.match(/db\.collection\(['"](.+?)['"]\)/);
  if (literal) return literal[1];

  const getter = code.match(/db\.getCollection\(['"](.+?)['"]\)/);
  if (getter) return getter[1];

  const dotted = code.match(/db\.([a-zA-Z_$][\w$]*)\.\w+\(/);
  if (dotted && !['collection', 'getCollection', 'getMongo', 'getSiblingDB'].includes(dotted[1]!)) {
    return dotted[1];
  }

  return undefined;
}

/** The collection named by the `connection:db:collection` tab title, or `undefined`. */
function collectionNameFromTitle(title: string): string | undefined {
  if (!title.includes(':')) return undefined;
  const parts = title.split(':');
  return parts.length >= 3 ? parts[parts.length - 1] : undefined;
}

function targetFor(body: Tab | null | undefined, collectionName: string | undefined) {
  if (body?.type !== 'query') return null;
  const { connectionId, dbName } = body;
  if (!connectionId || !dbName || !collectionName) return null;
  return { connectionId, dbName, collectionName };
}

/** What is on screen: the result leads. See the header. */
export function queryTabCollectionTarget(body: Tab | null | undefined): CollectionTarget | null {
  if (body?.type !== 'query') return null;
  const collectionName =
    body.result?.collectionName ??
    collectionNameFromCode(body.code) ??
    collectionNameFromTitle(body.title);
  return targetFor(body, collectionName);
}

/** What the user is working on: the code leads. See the header. */
export function queryTabRevealTarget(body: Tab | null | undefined): CollectionTarget | null {
  if (body?.type !== 'query') return null;
  const collectionName =
    collectionNameFromCode(body.code) ??
    body.result?.collectionName ??
    collectionNameFromTitle(body.title);
  return targetFor(body, collectionName);
}
