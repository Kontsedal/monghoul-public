/**
 * The webview's Content Security Policy, and the judge of a `csp:check` run.
 *
 * `src-tauri/tauri.conf.json` holds the same three values in `app.security`, and a unit test
 * (`scripts/lib/browser/__tests__/cspPolicy.unit.test.ts`) fails when the two differ. Each directive's reason is in
 * `.wiki/decisions/webview-content-security-policy.md`. `scripts/checks/csp-check.ts` serves the built
 * renderer with this policy as a header and drives the app in headless Chromium.
 */

export type CspDirectives = Record<string, string[]>;

/** The policy of a built app: `app.security.csp`. */
export const WEBVIEW_CSP: CspDirectives = {
  'default-src': ["'none'"],
  'script-src': ["'self'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:'],
  'font-src': ["'self'", 'data:'],
  'connect-src': ["'self'", 'ipc:', 'http://ipc.localhost', 'http://127.0.0.1:*'],
  'worker-src': ["'self'", 'blob:'],
  'frame-src': ["'none'"],
  'object-src': ["'none'"],
  'base-uri': ["'none'"],
  'form-action': ["'none'"],
  'frame-ancestors': ["'none'"]
};

/**
 * The policy of `tauri dev`: `app.security.devCsp`. The page comes from Vite on 5173, which reloads
 * over a WebSocket and puts React's refresh code in an inline script. Only those two are added.
 */
export const DEV_CSP: CspDirectives = {
  ...WEBVIEW_CSP,
  'script-src': [...(WEBVIEW_CSP['script-src'] ?? []), "'unsafe-inline'"],
  'connect-src': [...(WEBVIEW_CSP['connect-src'] ?? []), 'ws://localhost:5173']
};

/**
 * `app.security.dangerousDisableAssetCspModification`. Tauri puts a nonce on each `<style>` of the
 * page and adds it to `style-src`. A browser then ignores `'unsafe-inline'`, and the app's inline
 * `style=` attributes would break. So Tauri leaves `style-src` as written.
 */
export const TAURI_CSP_MODIFICATION_OFF = ['style-src'];

/** The header value: each directive and its sources, in the object's order. */
export function serializeCsp(directives: CspDirectives): string {
  return Object.entries(directives)
    .map(([name, sources]) => [name, ...sources].join(' '))
    .join('; ');
}

/** One `securitypolicyviolation` event, as the page reports it. */
export interface CspViolation {
  directive: string;
  blockedURI: string;
  sourceFile: string;
  sample: string;
}

/** What one run saw: the journey's steps, its violations, and the two probes that must be blocked. */
export interface CspRunResult {
  /** Each journey step and whether it reached its mark. A skipped step's fixture was not up. */
  steps: Array<{ name: string; ok: boolean; skipped?: boolean; detail?: string }>;
  /** Violations during the journey, before the probes. */
  violations: CspViolation[];
  /** Console lines that name the Content Security Policy, during the journey. */
  consoleErrors: string[];
  /** The probe's inline `<script>` ran. It must not. */
  inlineScriptRan: boolean;
  /** A violation names the inline script probe. */
  inlineScriptReported: boolean;
  /** The probe's `fetch` to a foreign origin got an answer. It must not. */
  foreignFetchAnswered: boolean;
  /** A violation names the foreign origin. */
  foreignFetchReported: boolean;
}

/** The reasons a run fails, or an empty list when it passes. */
export function judgeCspRun(result: CspRunResult): string[] {
  const problems: string[] = [];
  for (const step of result.steps) {
    if (!step.ok)
      problems.push(`step "${step.name}" failed${step.detail ? `: ${step.detail}` : ''}`);
  }
  for (const v of result.violations) {
    problems.push(`violation of ${v.directive}: ${v.blockedURI || v.sample || v.sourceFile}`);
  }
  for (const line of result.consoleErrors) problems.push(`console: ${line}`);
  if (result.inlineScriptRan) problems.push('an injected inline script ran');
  if (!result.inlineScriptReported) problems.push('no violation reported the inline script');
  if (result.foreignFetchAnswered) problems.push('a fetch to a foreign origin got an answer');
  if (!result.foreignFetchReported) problems.push('no violation reported the foreign fetch');
  return problems;
}
