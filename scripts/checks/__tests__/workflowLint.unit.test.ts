import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { externalImports } from '../../lib/workflowScripts';
import { ALLOW, lintWorkflow, RULES, SCRIPT_JOBS } from '../workflow-lint';

const SHA = 'a'.repeat(40);
const REPO = REPO_ROOT;

/** A pull request workflow that breaks no rule. */
const CLEAN_PR = `
on:
  pull_request:
permissions:
  contents: read
jobs:
  test:
    permissions:
      contents: read
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${SHA}
        with:
          persist-credentials: false
      - uses: actions/cache@${SHA}
      - env:
          BASE: \${{ github.event.pull_request.base.sha }}
        run: git diff "$BASE...HEAD"
`;

/** A tag workflow with a secret that breaks no rule. */
const CLEAN_RELEASE = `
on:
  push:
    tags: ['v*']
permissions: {}
jobs:
  build:
    environment: release-signing
    permissions:
      contents: read
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${SHA}
        with:
          persist-credentials: false
      - uses: oven-sh/setup-bun@${SHA}
        with:
          no-cache: true
      - uses: actions/setup-node@${SHA}
        with:
          package-manager-cache: false
      - uses: actions/download-artifact@${SHA}
      - env:
          KEY: \${{ secrets.KEY }}
        run: echo build
`;

const rulesOf = (text: string) => lintWorkflow('w.yml', text, { allow: [] }).map((f) => f.rule);

describe('workflow lint: clean workflows', () => {
  it('passes a pull request workflow and a release workflow that keep the rules', () => {
    expect(rulesOf(CLEAN_PR)).toEqual([]);
    expect(rulesOf(CLEAN_RELEASE)).toEqual([]);
  });

  it('passes the repository workflows, with an empty allow list', () => {
    const folder = join(REPO_ROOT, '.github/workflows');
    const findings = readdirSync(folder)
      .filter((name) => /\.ya?ml$/.test(name))
      .flatMap((name) =>
        lintWorkflow(`.github/workflows/${name}`, readFileSync(join(folder, name), 'utf8'))
      );
    expect(findings).toEqual([]);
    expect(ALLOW).toEqual([]);
  });
});

/** Each case: the rule, then a clean workflow with one change that breaks it. */
const FAILING: [string, string][] = [
  ['forbidden-trigger', CLEAN_PR.replace('pull_request:', 'pull_request_target:')],
  ['forbidden-trigger', CLEAN_PR.replace('  pull_request:', '  pull_request:\n  workflow_run:')],
  ['forbidden-trigger', CLEAN_PR.replace('  pull_request:', '  pull_request:\n  issue_comment:')],
  [
    'secret-on-pull-request',
    CLEAN_PR.replace('run: git diff', 'run: echo ${{ secrets.TOKEN }} && git diff')
  ],
  ['secret-on-pull-request', CLEAN_PR.replace('    runs-on:', '    environment: ci\n    runs-on:')],
  [
    'secret-on-pull-request',
    CLEAN_PR.replace('      contents: read\n    runs-on', '      id-token: write\n    runs-on')
  ],
  ['missing-permissions', CLEAN_PR.replace('permissions:\n  contents: read\n', '')],
  ['missing-permissions', CLEAN_PR.replace('    permissions:\n      contents: read\n', '')],
  [
    'write-on-pull-request',
    CLEAN_PR.replace('      contents: read\n    runs-on', '      contents: write\n    runs-on')
  ],
  [
    'write-on-pull-request',
    CLEAN_PR.replace('permissions:\n  contents: read', 'permissions: write-all')
  ],
  ['unpinned-action', CLEAN_PR.replace(`actions/cache@${SHA}`, 'actions/cache@v4')],
  ['unpinned-action', CLEAN_PR.replace(`actions/cache@${SHA}`, 'docker://alpine:3')],
  [
    'cache-with-secrets',
    CLEAN_RELEASE.replace(
      '      - uses: actions/download',
      `      - uses: actions/cache@${SHA}\n      - uses: actions/download`
    )
  ],
  [
    'cache-with-secrets',
    CLEAN_RELEASE.replace('          no-cache: true\n', '          bun-version: 1.4.3\n')
  ],
  ['cache-with-secrets', CLEAN_RELEASE.replace('package-manager-cache: false', 'cache: npm')],
  ['checkout-credentials', CLEAN_RELEASE.replace('persist-credentials: false', 'fetch-depth: 0')],
  [
    'expression-in-run',
    CLEAN_PR.replace(
      'run: git diff "$BASE...HEAD"',
      'run: git diff "${{ github.event.pull_request.base.sha }}"'
    )
  ],
  [
    'expression-in-run',
    CLEAN_PR.replace('run: git diff "$BASE...HEAD"', 'run: echo "${{ github.head_ref }}"')
  ],
  [
    'expression-in-run',
    CLEAN_PR.replace('run: git diff "$BASE...HEAD"', 'run: echo "${{ matrix.target }}"')
  ],
  [
    'self-hosted-runner',
    CLEAN_PR.replace('runs-on: ubuntu-latest', 'runs-on: [self-hosted, linux]')
  ],
  ['secret-without-environment', CLEAN_RELEASE.replace('    environment: release-signing\n', '')],
  [
    'fixture-left-running',
    CLEAN_PR.replace(
      '      - uses: actions/cache',
      '      - run: bun run test:redis:up\n      - uses: actions/cache'
    )
  ],
  [
    'fixture-left-running',
    CLEAN_PR.replace(
      '      - uses: actions/cache',
      '      - run: docker compose -f a.yml up -d\n      - run: docker compose -f a.yml down\n      - uses: actions/cache'
    )
  ],
  [
    'foreign-artifact',
    CLEAN_RELEASE.replace(
      `actions/download-artifact@${SHA}`,
      `actions/download-artifact@${SHA}\n        with:\n          run-id: 1`
    )
  ]
];

describe('workflow lint: one failing case per rule', () => {
  it.each(FAILING)('%s', (rule, text) => {
    expect(rulesOf(text)).toContain(rule);
  });

  it('has a failing case and a reason for every rule', () => {
    const covered = new Set([
      ...FAILING.map(([rule]) => rule),
      ...(DEPENDENCY_FAILING.length > 0 ? ['dependency-code-with-write'] : []),
      ...(PUBLISH_FAILING.length > 0 ? ['publish-not-serialised'] : []),
      ...(BROWSER_FAILING.length > 0 ? ['browser-with-secret'] : [])
    ]);
    for (const rule of RULES) {
      expect(covered.has(rule.id)).toBe(true);
      expect(rule.why.length).toBeGreaterThan(20);
    }
  });

  it('reads a secret named in a bare if: as a secret', () => {
    const text = CLEAN_RELEASE.replace('    environment: release-signing\n', '').replace(
      '        run: echo build',
      "        if: secrets.KEY != ''\n        run: echo build"
    );
    expect(rulesOf(text.replace('KEY: ${{ secrets.KEY }}', 'KEY: none'))).toContain(
      'secret-without-environment'
    );
  });

  it('skips a finding on the allow list', () => {
    const text = CLEAN_PR.replace(`actions/cache@${SHA}`, 'actions/cache@v4');
    const allow = [
      { rule: 'unpinned-action', path: 'w.yml', where: 'jobs.test.steps[1].uses', why: 'a test' }
    ];
    expect(lintWorkflow('w.yml', text, { allow })).toEqual([]);
  });
});

/** A repository with four scripts: one clean, one with a package import, one with `import()`. */
function fixtureRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'workflow-lint-'));
  mkdirSync(join(root, 'scripts', 'lib'), { recursive: true });
  const write = (path: string, text: string) => writeFileSync(join(root, path), text);
  write(
    'scripts/draft.ts',
    "import { existsSync } from 'node:fs';\nimport { $ } from 'bun';\nimport { a } from './lib/a';\nimport type { Plugin } from 'vite';\n"
  );
  write('scripts/lib/a.ts', "import { join } from 'node:path';\nexport const a = join;\n");
  write('scripts/other.ts', "import 'node:fs';\n");
  write('scripts/bad.ts', "import { a } from './lib/a';\nimport pad from 'left-pad';\n");
  write('scripts/dyn.ts', "export async function load() {\n  return import('vite');\n}\n");
  return root;
}

/** A read-only job that installs, and a write job that runs one listed script. */
const SPLIT = `
on:
  push:
    tags: ['v*']
permissions: {}
jobs:
  assemble:
    permissions:
      contents: read
    runs-on: ubuntu-latest
    steps:
      - run: bun install --frozen-lockfile
      - run: bun run release:assemble -- v1.0.0
  draft:
    permissions:
      contents: write
      id-token: write
    runs-on: ubuntu-latest
    steps:
      - run: bun --version
      - run: bun --no-install scripts/draft.ts create v1.0.0
`;

const DRAFT_JOB = [{ path: 'w.yml', job: 'draft', files: ['scripts/draft.ts'], why: 'a test' }];
const DRAFT_RUN = 'bun --no-install scripts/draft.ts create v1.0.0';

/** Each case: what the write job runs instead, and the file list its entry gives. */
const DEPENDENCY_FAILING: [string, string, string[]][] = [
  ['bun install', 'bun install --frozen-lockfile', ['scripts/draft.ts']],
  ['bun add', 'bun add left-pad', ['scripts/draft.ts']],
  ['bun x', 'bun x biome check .', ['scripts/draft.ts']],
  ['bunx', 'bunx biome check .', ['scripts/draft.ts']],
  ['npm ci', 'npm ci', ['scripts/draft.ts']],
  ['npx', 'npx tsc', ['scripts/draft.ts']],
  ['pnpm install', 'pnpm install', ['scripts/draft.ts']],
  ['yarn', 'yarn', ['scripts/draft.ts']],
  ['cargo install', 'cargo install cargo-cyclonedx', ['scripts/draft.ts']],
  ['pip install', 'pip install requests', ['scripts/draft.ts']],
  ['go install', 'go install example.com/tool@latest', ['scripts/draft.ts']],
  ['no --no-install', 'bun scripts/draft.ts create v1.0.0', ['scripts/draft.ts']],
  ['a package.json script', 'bun run release:draft -- create v1.0.0', ['scripts/draft.ts']],
  ['an unlisted file', 'bun --no-install scripts/other.ts', ['scripts/draft.ts']],
  ['a package import', 'bun --no-install scripts/bad.ts', ['scripts/bad.ts']],
  ['an import() of a package', 'bun --no-install scripts/dyn.ts', ['scripts/dyn.ts']]
];

describe('workflow lint: no dependency code next to a write or OIDC token', () => {
  const root = fixtureRepo();
  const lint = (text: string, scriptJobs = DRAFT_JOB) =>
    lintWorkflow('w.yml', text, { allow: [], root, scriptJobs }).map((f) => f.rule);

  it('passes the split shape: install in a read-only job, a listed script in the write job', () => {
    expect(lint(SPLIT)).toEqual([]);
  });

  it.each(DEPENDENCY_FAILING)('fails on %s', (_name, run, files) => {
    const text = SPLIT.replace(DRAFT_RUN, run);
    expect(lint(text, [{ ...DRAFT_JOB[0], files } as (typeof DRAFT_JOB)[0]])).toContain(
      'dependency-code-with-write'
    );
  });

  it('fails on a Bun script in a write job that SCRIPT_JOBS does not list', () => {
    expect(lint(SPLIT, [])).toContain('dependency-code-with-write');
  });

  it('counts id-token: write alone as a write permission', () => {
    const text = SPLIT.replace('      contents: write\n', '      contents: read\n').replace(
      DRAFT_RUN,
      'bun install'
    );
    expect(lint(text)).toContain('dependency-code-with-write');
  });

  it('counts a job with no block as holding the workflow permissions', () => {
    const text = SPLIT.replace('permissions: {}', 'permissions: write-all')
      .replace(
        '  draft:\n    permissions:\n      contents: write\n      id-token: write\n',
        '  draft:\n'
      )
      .replace(DRAFT_RUN, 'bun install');
    expect(lint(text)).toContain('dependency-code-with-write');
  });

  it('finds the package imports of a script and of the files it imports', () => {
    expect(externalImports(root, 'scripts/draft.ts')).toEqual([]);
    expect(externalImports(root, 'scripts/bad.ts')).toEqual(['scripts/bad.ts: left-pad']);
    expect(externalImports(root, 'scripts/dyn.ts')).toEqual(['scripts/dyn.ts: vite']);
  });

  it('keeps every script a release job runs free of package imports', () => {
    for (const entry of SCRIPT_JOBS) {
      for (const file of entry.files)
        expect([file, externalImports(REPO, file)]).toEqual([file, []]);
    }
  });

  it('sees the package import of the script that builds the SBOMs', () => {
    expect(externalImports(REPO, 'scripts/release/release-assemble.ts')).not.toEqual([]);
  });
});

/** A tag workflow whose publish job is in one group for every ref. */
const PUBLISH = `
on:
  push:
    tags: ['v*']
permissions: {}
concurrency:
  group: release-\${{ github.ref }}
  cancel-in-progress: false
jobs:
  publish:
    environment: publish
    permissions:
      contents: write
    concurrency:
      group: release-publish
      cancel-in-progress: false
    runs-on: ubuntu-latest
    steps:
      - env:
          GH_TOKEN: \${{ github.token }}
        run: gh release edit v1.0.0 --draft=false --latest
`;

const JOB_GROUP =
  '    concurrency:\n      group: release-publish\n      cancel-in-progress: false\n';
const EDIT = 'gh release edit v1.0.0 --draft=false --latest';

/** Each case: what breaks, and the workflow with that change. */
const PUBLISH_FAILING: [string, string][] = [
  ['no group of its own, and the workflow group varies by tag', PUBLISH.replace(JOB_GROUP, '')],
  [
    'a group that varies by tag',
    PUBLISH.replace('group: release-publish', 'group: publish-${{ github.ref }}')
  ],
  [
    'a group that cancels a running publish',
    PUBLISH.replace(
      '      cancel-in-progress: false\n    runs-on',
      '      cancel-in-progress: true\n    runs-on'
    )
  ],
  [
    'a release created with no draft',
    PUBLISH.replace(JOB_GROUP, '').replace(EDIT, 'gh release create v1.0.0 --notes x')
  ],
  [
    'the release script publish command',
    PUBLISH.replace(JOB_GROUP, '').replace(
      EDIT,
      'bun --no-install scripts/release/release-draft.ts publish v1.0.0'
    )
  ]
];

describe('workflow lint: one publish at a time across every tag', () => {
  const scriptJobs = [
    { path: 'w.yml', job: 'publish', files: ['scripts/release/release-draft.ts'], why: 'a test' }
  ];
  const lint = (text: string) =>
    lintWorkflow('w.yml', text, { allow: [], scriptJobs }).map((f) => f.rule);

  it('passes a publish job in a group that does not vary by tag', () => {
    expect(lint(PUBLISH)).toEqual([]);
    const workflowGroup = PUBLISH.replace(JOB_GROUP, '').replace(
      'group: release-${{ github.ref }}',
      'group: release'
    );
    expect(lint(workflowGroup)).toEqual([]);
  });

  it.each(PUBLISH_FAILING)('fails on %s', (_name, text) => {
    expect(lint(text)).toContain('publish-not-serialised');
  });

  it('leaves a job that only creates a draft alone', () => {
    const text = PUBLISH.replace(JOB_GROUP, '').replace(EDIT, 'gh release create v1.0.0 --draft');
    expect(lint(text)).toEqual([]);
  });
});

/** A tag workflow with a job that drives a browser, with no secret and a read-only token. */
const BROWSER = `
on:
  push:
    tags: ['v*']
permissions: {}
jobs:
  journey:
    permissions:
      contents: read
    runs-on: ubuntu-latest
    steps:
      - run: bun run csp:check -- --channel chrome
`;

const BROWSER_FAILING: [string, string][] = [
  [
    'a secret',
    BROWSER.replace(
      '      - run: bun run csp:check',
      '      - env:\n          KEY: ${{ secrets.KEY }}\n        run: bun run csp:check'
    )
  ],
  [
    'an environment',
    BROWSER.replace('    runs-on:', '    environment: release-signing\n    runs-on:')
  ],
  ['a write token', BROWSER.replace('contents: read', 'contents: write')],
  [
    'a browser install and a write token',
    BROWSER.replace('contents: read', 'contents: write').replace(
      'bun run csp:check -- --channel chrome',
      'npx playwright install chromium'
    )
  ]
];

describe('workflow lint: a job that drives a browser holds nothing worth stealing', () => {
  const lint = (text: string) => lintWorkflow('w.yml', text, { allow: [] }).map((f) => f.rule);

  it('passes a browser job with a read-only token', () => {
    expect(lint(BROWSER)).not.toContain('browser-with-secret');
  });

  it.each(BROWSER_FAILING)('fails on %s', (_name, text) => {
    expect(lint(text)).toContain('browser-with-secret');
  });
});

describe('workflow lint: the updater key never meets dependency code', () => {
  const KEYED = `
on:
  push:
    tags: ['v*']
permissions: {}
jobs:
  sign-updates:
    environment: updater-signing
    permissions:
      contents: read
    runs-on: ubuntu-latest
    steps:
      - env:
          TAURI_SIGNING_PRIVATE_KEY: \${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
        run: bun --no-install scripts/release/release-sign-updates.ts v1.0.0
`;
  const entry = [
    {
      path: 'w.yml',
      job: 'sign-updates',
      files: ['scripts/release/release-sign-updates.ts'],
      why: 'a test'
    }
  ];
  const lint = (text: string, scriptJobs = entry) =>
    lintWorkflow('w.yml', text, { allow: [], scriptJobs }).map((f) => f.rule);

  it('passes a key job that runs one listed script with no install', () => {
    expect(lint(KEYED)).toEqual([]);
  });

  it('fails when the job that holds the key installs, or runs an unlisted script', () => {
    const install = KEYED.replace(
      'run: bun --no-install scripts/release/release-sign-updates.ts v1.0.0',
      'run: bun install && bun run release:build'
    );
    expect(lint(install)).toContain('dependency-code-with-write');
    expect(lint(KEYED, [])).toContain('dependency-code-with-write');
  });

  it('keeps the real signing script free of package imports', () => {
    expect(externalImports(REPO, 'scripts/release/release-sign-updates.ts')).toEqual([]);
  });
});
