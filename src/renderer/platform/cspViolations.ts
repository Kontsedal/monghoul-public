/**
 * Content Security Policy violations, reported to the app's log. A release build has no devtools,
 * so this is how a refused script, style, font or connection becomes visible in `app.log`. The
 * report names the directive and the addresses without their query or fragment, because a query
 * can hold a token.
 */

/** The fields of a `securitypolicyviolation` event that the report reads. */
interface ViolationEvent extends Event {
  effectiveDirective?: string;
  violatedDirective?: string;
  blockedURI?: string;
  sourceFile?: string;
  lineNumber?: number;
}

export interface ViolationReport {
  directive: string;
  /** What was refused: an address, or the browser's word for what has none, such as `inline`. */
  blocked: string;
  /** The file whose code caused it. */
  source: string;
  line: number;
}

/** An address cut to its origin and path, or the browser's keyword as it is. */
function withoutQuery(address: string): string {
  if (address.startsWith('blob:')) return 'blob';
  if (address.startsWith('data:')) return 'data';
  try {
    const url = new URL(address);
    return `${url.origin}${url.pathname}`;
  } catch {
    // `inline`, `eval`, `wasm-eval` and an empty value are words, not addresses.
    return address.split(/[?#]/)[0] ?? '';
  }
}

export function describeViolation(event: Event): ViolationReport {
  const e = event as ViolationEvent;
  return {
    directive: e.effectiveDirective || e.violatedDirective || '',
    blocked: withoutQuery(e.blockedURI ?? ''),
    source: withoutQuery(e.sourceFile ?? ''),
    line: e.lineNumber ?? 0
  };
}

/**
 * Reports each violation `target` sees, `max` at most, so a loop that keeps failing cannot flood
 * the log. Answers the function that stops it.
 */
export function watchCspViolations(
  target: EventTarget,
  report: (fields: ViolationReport) => void,
  max = 20
): () => void {
  let left = max;
  const listener = (event: Event) => {
    if (left <= 0) return;
    left -= 1;
    report(describeViolation(event));
  };
  target.addEventListener('securitypolicyviolation', listener);
  return () => target.removeEventListener('securitypolicyviolation', listener);
}
