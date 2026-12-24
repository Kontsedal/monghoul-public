import { describeViolation, watchCspViolations } from '@renderer/platform/cspViolations';
import { describe, expect, it } from 'vitest';

/** A `securitypolicyviolation` event as the webview fires it. */
function violation(fields: Record<string, unknown>): Event {
  return Object.assign(new Event('securitypolicyviolation'), {
    effectiveDirective: 'connect-src',
    blockedURI: 'https://example.test/x',
    sourceFile: 'http://tauri.localhost/assets/app.js',
    lineNumber: 3,
    ...fields
  });
}

describe('describeViolation', () => {
  it('names the directive and the addresses, never their query or fragment', () => {
    expect(
      describeViolation(
        violation({
          blockedURI: 'https://example.test/path?token=secret-probe#part',
          sourceFile: 'http://tauri.localhost/assets/app.js?v=1'
        })
      )
    ).toEqual({
      directive: 'connect-src',
      blocked: 'https://example.test/path',
      source: 'http://tauri.localhost/assets/app.js',
      line: 3
    });
  });

  it('keeps the keywords a browser reports for what has no address', () => {
    for (const blockedURI of ['inline', 'eval', 'blob', 'data', '']) {
      expect(describeViolation(violation({ blockedURI })).blocked).toBe(blockedURI);
    }
    expect(
      describeViolation(violation({ blockedURI: 'blob:http://tauri.localhost/1-2' })).blocked
    ).toBe('blob');
    expect(describeViolation(violation({ blockedURI: 'data:image/png;base64,AAAA' })).blocked).toBe(
      'data'
    );
  });

  it('falls back to the violated directive', () => {
    expect(
      describeViolation(violation({ effectiveDirective: '', violatedDirective: 'style-src-attr' }))
        .directive
    ).toBe('style-src-attr');
  });
});

describe('watchCspViolations', () => {
  it('reports each violation once, up to its limit, and stops when disposed', () => {
    const target = new EventTarget();
    const seen: unknown[] = [];
    const stop = watchCspViolations(target, (fields) => seen.push(fields), 2);

    for (let i = 0; i < 4; i++) target.dispatchEvent(violation({ lineNumber: i }));
    expect(seen).toHaveLength(2);

    stop();
    const after = new EventTarget();
    watchCspViolations(after, (fields) => seen.push(fields), 2)();
    after.dispatchEvent(violation({}));
    expect(seen).toHaveLength(2);
  });
});
