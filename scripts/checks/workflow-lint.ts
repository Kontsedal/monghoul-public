/**
 * Fails when a GitHub Actions workflow breaks a rule that keeps a pull request away from the
 * release secrets. `ci.yml` runs the code of any pull request, `release.yml` holds the signing
 * keys, and these rules keep the two apart. `docs/security-model.md` describes the boundary.
 *
 * Run: `bun run lint:workflows [-- <folder>]`. It reads every `.yml` and `.yaml` file in
 * `.github/workflows/`, or in the folder given. The exit code is 1 when there is a finding.
 *
 * A rule that a repository setting enforces, such as the approval of a first-time contributor's
 * run, is not here: `RELEASING.md`, "One-time GitHub set-up", lists those.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { bunCommands, externalImports, INSTALL_COMMANDS, REPO_ROOT } from '../lib/workflowScripts';

type Node = Record<string, unknown>;

export type Finding = { path: string; rule: string; where: string; text: string };

/**
 * A job that holds a write or OIDC token and runs repository scripts. Each file it runs must
 * import only Bun, Node built-ins and repository files, which the lint checks on every run.
 */
export type ScriptJob = {
  /** The workflow file, relative to the repository root. */
  path: string;
  job: string;
  /** The scripts it may run as `bun --no-install <file>`, relative to the repository root. */
  files: string[];
  why: string;
};

export const SCRIPT_JOBS: readonly ScriptJob[] = [
  {
    path: '.github/workflows/release.yml',
    job: 'draft',
    files: ['scripts/release/release-draft.ts'],
    why: 'Creating the draft needs contents: write. The script checks the folder before it uploads.'
  },
  {
    path: '.github/workflows/release.yml',
    job: 'verify-draft',
    files: ['scripts/release/release-verify.ts'],
    why: 'The API shows a draft only to a token with contents: write.'
  },
  {
    path: '.github/workflows/release.yml',
    job: 'publish',
    files: ['scripts/release/release-verify.ts', 'scripts/release/release-draft.ts'],
    why: 'Publishing needs contents: write, and the draft is checked again before it.'
  },
  {
    path: '.github/workflows/release.yml',
    job: 'sign-updates',
    files: ['scripts/release/release-sign-updates.ts'],
    why: 'It holds the updater key, which installs trust for good, and only signs the five files.'
  }
];

/** One workflow, parsed, with the facts several rules share. */
export type Workflow = {
  path: string;
  doc: Node;
  /** The events that start it. */
  triggers: string[];
  /** It can run the code of a pull request. */
  onPullRequest: boolean;
  /** Some job or step reads a secret. */
  readsSecrets: boolean;
  jobs: [string, Node][];
  /** The repository the scripts it runs are read from. */
  root: string;
  scriptJobs: readonly ScriptJob[];
};

type Hit = { where: string; text: string };

export type Rule = {
  id: string;
  /** Why the rule exists, in one line. */
  why: string;
  check: (workflow: Workflow) => Hit[];
};

/** Triggers that run trusted code, with secrets and a write token, on input a pull request controls. */
const FORBIDDEN_TRIGGERS = ['pull_request_target', 'workflow_run', 'issue_comment'];

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Every string in a value, with its path. */
function strings(value: unknown, where: string, out: Hit[] = []): Hit[] {
  if (typeof value === 'string') {
    out.push({ where, text: value });
  } else if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) strings(item, `${where}[${i}]`, out);
  } else if (isNode(value)) {
    for (const [key, item] of Object.entries(value)) strings(item, `${where}.${key}`, out);
  }
  return out;
}

/** The `${{ }}` expressions in a string. */
const expressions = (text: string) =>
  [...text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].map((m) => m[1] ?? '');

/** A string that names a secret. An `if:` is an expression even without `${{ }}`. */
const namesSecret = (hit: Hit) =>
  [...expressions(hit.text), ...(hit.where.endsWith('.if') ? [hit.text] : [])].some((e) =>
    /\bsecrets\./.test(e)
  );

const readsSecret = (value: unknown) =>
  strings(value, '').some(namesSecret) || (isNode(value) && value['secrets'] === 'inherit');

function triggersOf(doc: Node): string[] {
  // YAML 1.1 reads a bare `on` key as `true`.
  const on = doc['on'] ?? doc['true'];
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.map(String);
  if (isNode(on)) return Object.keys(on);
  return [];
}

function stepsOf(job: Node): [number, Node][] {
  const steps = job['steps'];
  return Array.isArray(steps) ? steps.map((step, i) => [i, isNode(step) ? step : {}]) : [];
}

const actionOf = (step: Node) => (typeof step['uses'] === 'string' ? step['uses'] : '');
const withOf = (step: Node): Node => (isNode(step['with']) ? step['with'] : {});
const isAction = (uses: string, name: string) =>
  uses.toLowerCase() === name ||
  uses.toLowerCase().startsWith(`${name}@`) ||
  uses.toLowerCase().startsWith(`${name}/`);

/** Every `permissions` block in a workflow: the workflow's own, then each job's. */
function permissionBlocks(workflow: Workflow): [string, unknown][] {
  const blocks: [string, unknown][] = [];
  if ('permissions' in workflow.doc) blocks.push(['permissions', workflow.doc['permissions']]);
  for (const [id, job] of workflow.jobs) {
    if ('permissions' in job) blocks.push([`jobs.${id}.permissions`, job['permissions']]);
  }
  return blocks;
}

/**
 * Actions that restore the Actions cache, and whether a step's inputs turn that off. A cache entry
 * written by a `main` run can be restored by a tag run, so a workflow with secrets restores none.
 */
const CACHE_ACTIONS: { name: string; restores: (inputs: Node) => boolean }[] = [
  { name: 'actions/cache', restores: () => true },
  { name: 'swatinem/rust-cache', restores: () => true },
  { name: 'oven-sh/setup-bun', restores: (inputs) => inputs['no-cache'] !== true },
  {
    name: 'actions/setup-node',
    restores: (inputs) => Boolean(inputs['cache']) || inputs['package-manager-cache'] !== false
  },
  { name: 'actions/setup-go', restores: (inputs) => inputs['cache'] !== false },
  { name: 'actions/setup-python', restores: (inputs) => Boolean(inputs['cache']) },
  { name: 'actions/setup-java', restores: (inputs) => Boolean(inputs['cache']) }
];

/** The secrets of the updater key. Installed apps trust its public half and cannot drop it. */
const UPDATER_KEY = /\bsecrets\.TAURI_SIGNING_PRIVATE_KEY(?:_PASSWORD)?\b/;

const namesUpdaterKey = (job: Node) => strings(job, '').some((hit) => UPDATER_KEY.test(hit.text));

/** The job's token can write somewhere, or mint an OIDC token. A job with no block inherits. */
function canWrite(workflow: Workflow, job: Node): boolean {
  const block = 'permissions' in job ? job['permissions'] : workflow.doc['permissions'];
  if (typeof block === 'string') return /write/.test(block);
  return isNode(block) && Object.values(block).some((level) => level === 'write');
}

/** What a job that can write runs that is not on `SCRIPT_JOBS`, or is not safe to run there. */
function dependencyCodeIn(workflow: Workflow, id: string, job: Node): Hit[] {
  const entry = workflow.scriptJobs.find((s) => s.path === workflow.path && s.job === id);
  const hits: Hit[] = [];
  for (const [i, step] of stepsOf(job)) {
    const script = step['run'];
    if (typeof script !== 'string') continue;
    const where = `jobs.${id}.steps[${i}].run`;
    for (const install of INSTALL_COMMANDS) {
      if (install.pattern.test(script)) hits.push({ where, text: install.name });
    }
    for (const command of bunCommands(script)) {
      if (command.target === '') continue;
      const problem = !entry
        ? 'a Bun script in a job that SCRIPT_JOBS does not list'
        : !entry.files.includes(command.target)
          ? 'a file that its SCRIPT_JOBS entry does not list'
          : !command.flags.includes('--no-install')
            ? 'no --no-install'
            : externalImports(workflow.root, command.target).join(', ');
      if (problem) hits.push({ where, text: `${command.text}: ${problem}` });
    }
  }
  return hits;
}

/** The job drives a browser: it installs one, or runs a check that opens one on app code. */
function drivesBrowser(job: Node): boolean {
  return stepsOf(job).some(([, step]) => {
    const script = typeof step['run'] === 'string' ? step['run'] : '';
    return /\bplaywright\s+install\b|\b(?:csp|visual|layout):check\b|\bstorybook\s+dev\b/.test(
      script
    );
  });
}

/** The job makes a release public: it flips a draft, or creates a release that is no draft. */
function publishes(job: Node): boolean {
  return stepsOf(job).some(([, step]) => {
    const script = typeof step['run'] === 'string' ? step['run'] : '';
    return (
      /\brelease-draft\.ts\s+publish\b|\brelease:draft\s+--\s+publish\b/.test(script) ||
      /\bgh\s+release\s+edit\b[^\n]*--draft=false/.test(script) ||
      /\bgh\s+release\s+create\b(?![^\n]*--draft)/.test(script)
    );
  });
}

/** A concurrency group that is the same for every ref, and does not cancel a running job. */
function serialisedAcrossRefs(concurrency: unknown): boolean {
  if (typeof concurrency === 'string') return !concurrency.includes('${{');
  if (!isNode(concurrency)) return false;
  const group = concurrency['group'];
  return (
    typeof group === 'string' &&
    !group.includes('${{') &&
    concurrency['cancel-in-progress'] !== true
  );
}

/** Each step of each job, with its location. */
function eachStep(workflow: Workflow): [string, Node][] {
  return workflow.jobs.flatMap(([id, job]) =>
    stepsOf(job).map(([i, step]) => [`jobs.${id}.steps[${i}]`, step] as [string, Node])
  );
}

export const RULES: readonly Rule[] = [
  {
    id: 'forbidden-trigger',
    why: 'It runs trusted code with secrets and a write token on input that a pull request controls.',
    check: (w) =>
      w.triggers
        .filter((t) => FORBIDDEN_TRIGGERS.includes(t))
        .map((t) => ({ where: 'on', text: t }))
  },
  {
    id: 'secret-on-pull-request',
    why: 'A pull request can change the workflow it runs, so it must have nothing to steal.',
    check: (w) => {
      if (!w.onPullRequest) return [];
      const hits: Hit[] = strings(w.doc, '')
        .filter(namesSecret)
        .map((h) => ({ where: h.where.slice(1), text: h.text }));
      for (const [id, job] of w.jobs) {
        if ('environment' in job)
          hits.push({ where: `jobs.${id}.environment`, text: 'environment' });
        if (job['secrets'] === 'inherit')
          hits.push({ where: `jobs.${id}.secrets`, text: 'inherit' });
      }
      for (const [where, block] of permissionBlocks(w)) {
        if (isNode(block) && block['id-token'] === 'write')
          hits.push({ where, text: 'id-token: write' });
      }
      return hits;
    }
  },
  {
    id: 'missing-permissions',
    why: 'Without a block the token gets the repository default, which may allow writes.',
    check: (w) => [
      ...('permissions' in w.doc ? [] : [{ where: 'permissions', text: '(none)' }]),
      ...w.jobs
        .filter(([, job]) => !('permissions' in job))
        .map(([id]) => ({ where: `jobs.${id}.permissions`, text: '(none)' }))
    ]
  },
  {
    id: 'write-on-pull-request',
    why: 'A workflow that runs pull request code gets a read-only token, and must not ask for more.',
    check: (w) => {
      if (!w.onPullRequest) return [];
      return permissionBlocks(w).flatMap(([where, block]) => {
        if (typeof block === 'string') return /write/.test(block) ? [{ where, text: block }] : [];
        if (!isNode(block)) return [];
        return Object.entries(block)
          .filter(([, level]) => level === 'write')
          .map(([scope]) => ({ where: `${where}.${scope}`, text: 'write' }));
      });
    }
  },
  {
    id: 'unpinned-action',
    why: 'A tag can be moved to other code. A full commit SHA, or an image digest, cannot.',
    check: (w) => {
      const uses: Hit[] = [
        ...w.jobs
          .filter(([, job]) => typeof job['uses'] === 'string')
          .map(([id, job]) => ({ where: `jobs.${id}.uses`, text: job['uses'] as string })),
        ...eachStep(w)
          .filter(([, step]) => actionOf(step) !== '')
          .map(([where, step]) => ({ where: `${where}.uses`, text: actionOf(step) }))
      ];
      return uses.filter(({ text }) => {
        if (text.startsWith('../')) return false;
        if (text.startsWith('docker://')) return !/@sha256:[0-9a-f]{64}$/.test(text);
        return !/@[0-9a-f]{40}$/.test(text);
      });
    }
  },
  {
    id: 'cache-with-secrets',
    why: 'A tag run can restore what a main run wrote, so a cache would carry code past review.',
    check: (w) => {
      if (!w.readsSecrets) return [];
      return eachStep(w).flatMap(([where, step]) => {
        const uses = actionOf(step);
        const known = CACHE_ACTIONS.find((a) => isAction(uses, a.name));
        return known?.restores(withOf(step)) ? [{ where: `${where}.uses`, text: uses }] : [];
      });
    }
  },
  {
    id: 'checkout-credentials',
    why: 'The checkout writes the token into .git/config, where any later step can read it.',
    check: (w) => {
      if (!w.readsSecrets) return [];
      return eachStep(w)
        .filter(([, step]) => isAction(actionOf(step), 'actions/checkout'))
        .filter(([, step]) => withOf(step)['persist-credentials'] !== false)
        .map(([where, step]) => ({ where: `${where}.with`, text: actionOf(step) }));
    }
  },
  {
    id: 'expression-in-run',
    why: 'An expression is pasted into the script text before it runs. Pass every value through env.',
    check: (w) =>
      eachStep(w)
        .filter(([, step]) => typeof step['run'] === 'string')
        .filter(([, step]) => expressions(step['run'] as string).length > 0)
        .map(([where, step]) => ({
          where: `${where}.run`,
          text: (step['run'] as string).split('\n')[0] ?? ''
        }))
  },
  {
    id: 'self-hosted-runner',
    why: 'Anyone who opens a pull request could run code on the machine and leave something behind.',
    check: (w) =>
      w.jobs
        .filter(([, job]) => /self-hosted/i.test(JSON.stringify(job['runs-on'] ?? '')))
        .map(([id, job]) => ({ where: `jobs.${id}.runs-on`, text: JSON.stringify(job['runs-on']) }))
  },
  {
    id: 'secret-without-environment',
    why: 'Only an environment can hold a secret back until the ref is a release tag and a person approves.',
    check: (w) =>
      w.jobs
        .filter(([, job]) => readsSecret(job) && !('environment' in job))
        .map(([id]) => ({ where: `jobs.${id}`, text: 'reads a secret' }))
  },
  {
    id: 'dependency-code-with-write',
    why: 'A dependency that runs next to a write token, an OIDC token or the updater key can use it.',
    check: (w) =>
      w.jobs
        .filter(([, job]) => canWrite(w, job) || namesUpdaterKey(job))
        .flatMap(([id, job]) => dependencyCodeIn(w, id, job))
  },
  {
    id: 'browser-with-secret',
    why: 'A browser runs page code and fetched binaries. Its job holds no secret and no write token.',
    check: (w) =>
      w.jobs
        .filter(([, job]) => drivesBrowser(job))
        .filter(([, job]) => readsSecret(job) || 'environment' in job || canWrite(w, job))
        .map(([id]) => ({
          where: `jobs.${id}`,
          text: 'drives a browser with a secret or a write token'
        }))
  },
  {
    id: 'publish-not-serialised',
    why: 'Two tags that publish at once can leave latest on the older one. One group for every ref.',
    check: (w) =>
      w.jobs
        .filter(([, job]) => publishes(job))
        .filter(([, job]) => !serialisedAcrossRefs(job['concurrency'] ?? w.doc['concurrency']))
        .map(([id, job]) => ({
          where: `jobs.${id}.concurrency`,
          text: JSON.stringify(job['concurrency'] ?? '(none)')
        }))
  },
  {
    id: 'fixture-left-running',
    why: 'A fixture a job starts must stop in an always() step, also after a failure, or a rerun on the same runner meets it.',
    check: (w) =>
      w.jobs.flatMap(([id, job]) => {
        const steps = stepsOf(job).map(([, step]) => ({
          run: typeof step['run'] === 'string' ? step['run'] : '',
          always: typeof step['if'] === 'string' && /\balways\(\)/.test(step['if'])
        }));
        const fixtures = (run: string, verb: 'up' | 'down') => [
          ...[...run.matchAll(new RegExp(`\\btest:(\\w+):${verb}\\b`, 'g'))].map(
            (m) => `test:${m[1]}`
          ),
          ...[...run.matchAll(new RegExp(`docker compose -f (\\S+) ${verb}\\b`, 'g'))].map(
            (m) => `compose ${m[1]}`
          )
        ];
        const started = steps.flatMap((step) => fixtures(step.run, 'up'));
        const stopped = new Set(
          steps.filter((step) => step.always).flatMap((step) => fixtures(step.run, 'down'))
        );
        return [...new Set(started)]
          .filter((fixture) => !stopped.has(fixture))
          .map((fixture) => ({ where: `jobs.${id}`, text: `${fixture} starts and never stops` }));
      })
  },
  {
    id: 'foreign-artifact',
    why: "An artifact from another run can come from a pull request. Download only this run's own.",
    check: (w) =>
      eachStep(w)
        .filter(([, step]) => isAction(actionOf(step), 'actions/download-artifact'))
        .filter(([, step]) => 'run-id' in withOf(step) || 'github-token' in withOf(step))
        .map(([where, step]) => ({ where: `${where}.with`, text: actionOf(step) }))
  }
];

export type Allow = {
  rule: string;
  /** The workflow file, relative to the repository root. */
  path: string;
  /** The location the finding prints, such as `jobs.build.steps[2].uses`. */
  where: string;
  why: string;
};

/** Findings that are accepted. Each entry needs a reason. */
export const ALLOW: readonly Allow[] = [];

export type LintOptions = {
  allow?: readonly Allow[];
  scriptJobs?: readonly ScriptJob[];
  /** The repository the scripts are read from. */
  root?: string;
};

export function parseWorkflow(path: string, text: string, options: LintOptions = {}): Workflow {
  const parsed: unknown = Bun.YAML.parse(text);
  const doc = isNode(parsed) ? parsed : {};
  const triggers = triggersOf(doc);
  const jobs = isNode(doc['jobs'])
    ? Object.entries(doc['jobs']).map(([id, job]) => [id, isNode(job) ? job : {}] as [string, Node])
    : [];
  return {
    path,
    doc,
    triggers,
    onPullRequest: triggers.includes('pull_request') || triggers.includes('pull_request_target'),
    readsSecrets: readsSecret(doc),
    jobs,
    root: options.root ?? REPO_ROOT,
    scriptJobs: options.scriptJobs ?? SCRIPT_JOBS
  };
}

/** The findings in one workflow's text. `path` is relative to the repository root, with `/`. */
export function lintWorkflow(path: string, text: string, options: LintOptions = {}): Finding[] {
  const allow = options.allow ?? ALLOW;
  const workflow = parseWorkflow(path, text, options);
  return RULES.flatMap((rule) =>
    rule
      .check(workflow)
      .filter(
        (hit) => !allow.some((a) => a.rule === rule.id && a.path === path && a.where === hit.where)
      )
      .map((hit) => ({ path, rule: rule.id, where: hit.where, text: hit.text }))
  );
}

function main(): void {
  const root = resolve(import.meta.dir, '..', '..');
  const folder = resolve(root, process.argv[2] ?? '.github/workflows');
  const files = readdirSync(folder)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort();
  const findings = files.flatMap((name) => {
    const path = relative(root, join(folder, name)).split('\\').join('/');
    return lintWorkflow(path, readFileSync(join(folder, name), 'utf8'));
  });
  for (const f of findings) {
    const why = RULES.find((r) => r.id === f.rule)?.why ?? '';
    console.log(`${f.path}\t${f.rule}\t${f.where}\t${f.text}\n  ${why}`);
  }
  console.log(`${findings.length} findings in ${files.length} workflows`);
  if (findings.length > 0) process.exit(1);
}

if (import.meta.main) main();
