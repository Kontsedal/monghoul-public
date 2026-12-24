/**
 * The pages the loopback listener shows in the browser tab after a sign-in. Each page is one
 * self-contained HTML document: no script, no external resource, and every piece of text from the
 * query string goes through `escapeHtml`.
 */

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

/** `text` safe to put between HTML tags or inside a quoted attribute. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ENTITIES[char] ?? char);
}

export type SignInPageKind = 'done' | 'failed' | 'cancelled' | 'stray';

const PAGES: Record<SignInPageKind, { title: string; text: string }> = {
  done: {
    title: 'Signed in',
    text: 'The sign-in is done. You can close this tab and go back to Monghoul.'
  },
  failed: {
    title: 'The sign-in failed',
    text: 'Monghoul did not get a sign-in. You can close this tab and see the reason in Monghoul.'
  },
  cancelled: {
    title: 'The sign-in was cancelled',
    text: 'You can close this tab. Connect again in Monghoul to sign in.'
  },
  stray: {
    title: 'Not a Monghoul sign-in',
    text: 'This address does not match a sign-in that Monghoul started. You can close this tab.'
  }
};

/** The page for `kind`, with an optional detail line (escaped here). */
export function signInPage(kind: SignInPageKind, detail?: string): string {
  const page = PAGES[kind];
  const extra = detail ? `<p class="detail">${escapeHtml(detail)}</p>` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)} - Monghoul</title>
<style>
:root { color-scheme: light dark; --bg: #f7f7f8; --fg: #1d1d20; --muted: #5d5d66; }
@media (prefers-color-scheme: dark) { :root { --bg: #17171a; --fg: #ececf0; --muted: #a0a0aa; } }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg);
  color: var(--fg); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 32rem; padding: 0 16px; }
h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
p { margin: 0 0 0.5rem; }
.detail { color: var(--muted); overflow-wrap: anywhere; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(page.title)}</h1>
<p>${escapeHtml(page.text)}</p>
${extra}
</main>
</body>
</html>
`;
}

/** The headers of every page: no cache, no script, no referrer (the address holds the code). */
export const PAGE_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff'
};
