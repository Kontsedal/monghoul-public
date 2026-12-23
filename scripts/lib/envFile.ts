import { readFileSync } from 'node:fs';

/**
 * Copies the `KEY=value` lines of an env file into `process.env`, so a child process gets them.
 *
 * A release loads `.env.prod` this way before it builds the sidecar. Bun reads `.env` on its own,
 * and a value already in the environment wins over it, so the production values reach the build.
 * An empty value is skipped. Comments and blank lines are skipped.
 */
export function loadEnvFile(filePath: string): void {
  const content = readFileSync(filePath, 'utf-8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.substring(0, eq).trim();
    const value = trimmed.substring(eq + 1).trim();
    if (key && value) process.env[key] = value;
  }
}
