import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './repoRoot';

/** The feature specification: `FEATURES.md`, and each engine's file in `docs/features/`. */
export const FEATURES_FILES: readonly string[] = [
  'FEATURES.md',
  ...readdirSync(join(REPO_ROOT, 'docs', 'features'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/features/${name}`)
];
