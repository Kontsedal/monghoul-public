/**
 * The two questions the wiki tooling asks git, each in one process for the whole wiki: the blob
 * hash of each covered file as it is on disk, and whether a stamped hash names a blob at all.
 *
 * One `git` process for each cover made the audit take 40 seconds on 2,400 covers. Batched, the
 * whole audit runs in about a second.
 */
import { execFileSync } from 'node:child_process';

function git(root: string, args: string[], input?: string): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe']
  });
}

/**
 * The git blob hash of each file as it is on disk, after the repository's filters, which is the
 * hash `git add` would store. Every path must name an existing file.
 */
export function blobHashes(root: string, paths: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const unique = [...new Set(paths)];
  if (unique.length === 0) return out;
  const hashes = git(root, ['hash-object', '--stdin-paths'], `${unique.join('\n')}\n`)
    .trim()
    .split('\n');
  unique.forEach((path, i) => {
    out.set(path, hashes[i]!.trim());
  });
  return out;
}

/**
 * The stamped hashes that name a blob in the repository's object store. A hash that names
 * nothing, or names a commit or a tree, or is too short to name one object, is not in the set.
 */
export function knownBlobs(root: string, hashes: string[]): Set<string> {
  const out = new Set<string>();
  const unique = [...new Set(hashes)];
  if (unique.length === 0) return out;
  const lines = git(root, ['cat-file', '--batch-check'], `${unique.join('\n')}\n`)
    .trim()
    .split('\n');
  unique.forEach((hash, i) => {
    if (/^[0-9a-f]{40,64} blob \d+$/.test(lines[i]?.trim() ?? '')) out.add(hash);
  });
  return out;
}

/**
 * Whether the clone holds only part of the history. A shallow clone, which CI makes by default,
 * lacks the old blobs a drifted cover names, so a missing blob there proves nothing.
 */
export function isShallow(root: string): boolean {
  try {
    return git(root, ['rev-parse', '--is-shallow-repository']).trim() === 'true';
  } catch {
    return false;
  }
}
