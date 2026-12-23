import { join } from 'node:path';

/**
 * The repository root: two folders up from this file under Bun. Vitest serves the file from a URL
 * that is not a path, and runs with the root as its working folder.
 *
 * A test builds a path from here, not from its own folder, so the path stays true when the test
 * moves.
 */
const HERE = (import.meta as { dir?: string }).dir;
export const REPO_ROOT = HERE ? join(HERE, '..', '..') : process.cwd();
