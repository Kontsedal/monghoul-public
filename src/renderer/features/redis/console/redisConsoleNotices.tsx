/**
 * A console run's notices: one strip each,
 * above the reply in every view and above the error panel and the stop words. The text is the
 * server's. A notice that a user may need to act on (`not-checked`, `may-finish`, a block with a
 * failed command, `block-failed`, and a block whose cut reply may hide one, `block-reply-cut`) is a
 * warning; the rest are plain. The strips scroll in their
 * own box, so eight never push the reply off a short panel.
 */

import { ResultStrip } from '@renderer/features/sqlQuery/resultArea/resultStrip';
import type { RedisNotice } from '@shared/providers/redis/redisResult';

const WARNINGS: ReadonlySet<RedisNotice['code']> = new Set([
  'not-checked',
  'may-finish',
  'block-failed',
  'block-reply-cut'
]);

export function RedisConsoleNotices({ notices }: { notices: readonly RedisNotice[] | undefined }) {
  if (!notices || notices.length === 0) return null;
  return (
    <div className="shrink-0 max-h-24 overflow-auto" data-testid="redis-console-notices">
      {notices.map((notice, index) => (
        <ResultStrip
          // A run keeps each notice once, so the code and the place name it.
          key={`${notice.code}:${index}`}
          tone={WARNINGS.has(notice.code) ? 'warning' : 'plain'}
          data-testid={`redis-notice-${notice.code}`}
        >
          <span className="min-w-0 break-words">{notice.text}</span>
        </ResultStrip>
      ))}
    </div>
  );
}
