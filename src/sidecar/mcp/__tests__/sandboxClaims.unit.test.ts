import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { FEATURES_FILES } from '@tests/helpers/featuresFiles';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * Nothing the user or an assistant reads calls the query sandbox a security boundary. The sandbox
 * limits what query code can reach and protects nothing, so a claim of isolation in the MCP
 * prompt, a tool description, the app's copy or `FEATURES.md` would promise what the app does not
 * do. Comments are left out: a code note may say the sandbox is not a boundary.
 */

const ROOT = REPO_ROOT;
const TEXT_ROOTS = ['src/sidecar/mcp', 'src/shared', 'src/renderer'];

const TS = new Bun.Transpiler({ loader: 'ts' });
const TSX = new Bun.Transpiler({ loader: 'tsx' });

function codeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : codeFiles(path);
    return /\.tsx?$/.test(name) && !name.endsWith('.stories.tsx') ? [path] : [];
  });
}

/** A sentence that names the sandbox and claims it protects or isolates. */
const CLAIM =
  /sandbox[^.\n]{0,80}\b(secur\w*|isolat\w*|boundary|protects?|safe from|cannot (reach|escape|harm))\b|\b(secur\w*|isolat\w*|boundary)\b[^.\n]{0,80}sandbox/i;

function claims(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n/).filter((sentence) => CLAIM.test(sentence));
}

describe('the sandbox claims', () => {
  it('no product text calls the query sandbox a security boundary', () => {
    const found: string[] = [];
    let mentions = 0;
    for (const dir of TEXT_ROOTS) {
      for (const file of codeFiles(join(ROOT, dir))) {
        const source = readFileSync(file, 'utf8');
        const code = (file.endsWith('.tsx') ? TSX : TS).transformSync(source);
        mentions += code.match(/\bsandbox\b/gi)?.length ?? 0;
        for (const claim of claims(code)) {
          found.push(
            `${relative(ROOT, file).replaceAll('\\', '/')}: ${claim.trim().slice(0, 120)}`
          );
        }
      }
    }
    for (const file of FEATURES_FILES) {
      const features = readFileSync(join(ROOT, file), 'utf8');
      mentions += features.match(/\bsandbox\b/gi)?.length ?? 0;
      for (const claim of claims(features)) {
        found.push(`${file}: ${claim.trim().slice(0, 120)}`);
      }
    }
    // The control: the scan reads product text that names the sandbox (the MCP prompt names it).
    expect(mentions).toBeGreaterThan(2);
    expect(found).toEqual([]);
  });

  it('the pattern finds a claim and passes a plain mention', () => {
    expect(claims('The query sandbox isolates your database from the code.')).toHaveLength(1);
    expect(claims('Code runs in a sandbox, a security boundary.')).toHaveLength(1);
    expect(claims('The sandbox protects the machine.')).toHaveLength(1);
    expect(claims('A name the sandbox does not provide.')).toEqual([]);
    expect(claims('The query sandbox has no fetch for an AI query.')).toEqual([]);
  });

  it('a comment is not product text', () => {
    const code = TS.transformSync(
      '// The sandbox is not a security boundary.\nexport const note = "The sandbox has no fetch.";'
    );
    expect(claims(code)).toEqual([]);
  });
});
