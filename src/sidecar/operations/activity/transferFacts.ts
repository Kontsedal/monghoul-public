/**
 * The facts a transfer's log row keeps: the format, the base name of
 * the file or folder (never the folder it is in), the number of collections it moved, an
 * import's failed and duplicate documents, and a copy's destination.
 */
import type { ActivityTransfer } from '@shared/activity';

/**
 * The folder part of a Windows path: a drive or UNC root, then the folders up to the last
 * separator. A folder name holds no character Windows refuses in a name, so a match stops before
 * the next path.
 */
const WINDOWS_FOLDERS =
  /(?:\b[A-Za-z]:[\\/]|\\\\[^\\/:*?"<>|'`\r\n]+[\\/])(?:[^\\/:*?"<>|'`\r\n]*[\\/])*/g;

/**
 * A POSIX path under a usual local root, or the home folder: the folder part. A path must start
 * the text or follow a space, a quote, a bracket or `=`, so a URL's path does not match.
 */
const POSIX_FOLDERS =
  /(^|[\s'"`(=])(?:~|\/(?:Users|home|tmp|var|private|Volumes|mnt|media|opt|root|srv|run|data|Library|Applications))\/(?:[^/\s'"`]+\/)*/g;

/**
 * A message with the folders of its local paths removed, so `open 'C:\Users\me\orders.json'`
 * keeps `open 'orders.json'`. A message names no folder in a log row.
 */
export function withoutFolders(text: string): string {
  return text.replace(WINDOWS_FOLDERS, '').replace(POSIX_FOLDERS, '$1');
}

/** The last segment of a path, with either separator; undefined for none. */
export function baseName(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  return path
    .split(/[\\/]/)
    .filter((segment) => segment.length > 0)
    .pop();
}

export function transferFacts(facts: {
  format?: string;
  path?: string;
  collections?: number;
  failed?: number;
  duplicates?: number;
  destination?: ActivityTransfer['destination'];
}): ActivityTransfer {
  const fileName = baseName(facts.path);
  return {
    ...(facts.format === undefined ? {} : { format: facts.format }),
    ...(fileName === undefined ? {} : { fileName }),
    ...(facts.collections === undefined ? {} : { collections: String(facts.collections) }),
    ...(facts.failed === undefined ? {} : { failed: String(facts.failed) }),
    ...(facts.duplicates === undefined ? {} : { duplicates: String(facts.duplicates) }),
    ...(facts.destination === undefined ? {} : { destination: facts.destination })
  };
}
