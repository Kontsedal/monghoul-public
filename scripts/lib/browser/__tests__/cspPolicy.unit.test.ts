import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  type CspRunResult,
  DEV_CSP,
  judgeCspRun,
  serializeCsp,
  TAURI_CSP_MODIFICATION_OFF,
  WEBVIEW_CSP
} from '../cspPolicy';

const clean: CspRunResult = {
  steps: [{ name: 'boot', ok: true }],
  violations: [],
  consoleErrors: [],
  inlineScriptRan: false,
  inlineScriptReported: true,
  foreignFetchAnswered: false,
  foreignFetchReported: true
};

describe('serializeCsp', () => {
  it('joins each directive and its sources, in order', () => {
    expect(serializeCsp({ 'default-src': ["'self'"], 'img-src': ["'self'", 'data:'] })).toBe(
      "default-src 'self'; img-src 'self' data:"
    );
  });
});

describe('WEBVIEW_CSP', () => {
  it('runs no script that is not a file of the app, and no eval', () => {
    expect(WEBVIEW_CSP['script-src']).toEqual(["'self'"]);
    expect(serializeCsp(WEBVIEW_CSP)).not.toContain('unsafe-eval');
  });

  it('connects only to the app, the IPC and a loopback port', () => {
    expect(WEBVIEW_CSP['connect-src']).toEqual([
      "'self'",
      'ipc:',
      'http://ipc.localhost',
      'http://127.0.0.1:*'
    ]);
  });

  it('allows nothing it does not name, and embeds and posts nothing', () => {
    for (const name of [
      'default-src',
      'object-src',
      'frame-src',
      'base-uri',
      'form-action',
      'frame-ancestors'
    ]) {
      expect({ name, sources: WEBVIEW_CSP[name] }).toEqual({ name, sources: ["'none'"] });
    }
  });
});

describe('judgeCspRun', () => {
  it('passes a run with no violation, whose two probes were blocked and reported', () => {
    expect(judgeCspRun(clean)).toEqual([]);
  });

  it('passes a step skipped because its fixture is not up', () => {
    expect(
      judgeCspRun({
        ...clean,
        steps: [{ name: 'browse Redis keys', ok: true, skipped: true, detail: 'no fixture' }]
      })
    ).toEqual([]);
  });

  it('fails each way a run can go wrong, and names it', () => {
    const problems = judgeCspRun({
      steps: [{ name: 'chart', ok: false, detail: 'no chart' }],
      violations: [{ directive: 'worker-src', blockedURI: 'blob', sourceFile: '', sample: '' }],
      consoleErrors: ['Refused to load the font'],
      inlineScriptRan: true,
      inlineScriptReported: false,
      foreignFetchAnswered: true,
      foreignFetchReported: false
    });
    expect(problems).toEqual([
      'step "chart" failed: no chart',
      'violation of worker-src: blob',
      'console: Refused to load the font',
      'an injected inline script ran',
      'no violation reported the inline script',
      'a fetch to a foreign origin got an answer',
      'no violation reported the foreign fetch'
    ]);
  });
});

describe('the policy in tauri.conf.json', () => {
  const conf = JSON.parse(readFileSync(join(REPO_ROOT, 'src-tauri/tauri.conf.json'), 'utf8')) as {
    app: { security: Record<string, unknown> };
  };

  it('is the module policy, with its dev policy and Tauri kept out of style-src', () => {
    expect(conf.app.security).toEqual({
      csp: WEBVIEW_CSP,
      devCsp: DEV_CSP,
      dangerousDisableAssetCspModification: TAURI_CSP_MODIFICATION_OFF
    });
    expect(TAURI_CSP_MODIFICATION_OFF).toEqual(['style-src']);
  });

  it('opens the dev policy only for the Vite server, and keeps every other directive', () => {
    for (const [name, sources] of Object.entries(WEBVIEW_CSP)) {
      const extra = (DEV_CSP[name] ?? []).filter((source) => !sources.includes(source));
      expect({ name, extra }).toEqual({
        name,
        extra:
          name === 'script-src'
            ? ["'unsafe-inline'"]
            : name === 'connect-src'
              ? ['ws://localhost:5173']
              : []
      });
    }
    expect(Object.keys(DEV_CSP)).toEqual(Object.keys(WEBVIEW_CSP));
  });
});
