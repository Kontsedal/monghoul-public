/**
 * The reply server's `write_target` table: the INSERT, the mutations and the deletes of the write
 * checks, and the reads that count what they left.
 */
import { DB, headersOf, meets, noReply, type Replies, summary } from './reply-format';

interface Row {
  id: string;
  note: string;
  qty: number;
}

const IDS = String.raw`(\d+), (\d+), (\d+)`;

export function createWriteTargetReplies(): Replies {
  const rows: Row[] = [];
  const tokens = new Set<string>();

  const idsOf = (match: RegExpExecArray, from = 1): string[] => [
    match[from] ?? '',
    match[from + 1] ?? '',
    match[from + 2] ?? ''
  ];

  return ({ text, params, queryId, ok, rule }) => {
    let m: RegExpExecArray | null;

    m = rule(
      /^INSERT INTO write_target \(id, note, qty\) VALUES \((\d+), '([a-z0-9-]+)', 1\), \((\d+), '\2', 1\), \((\d+), '\2', 1\)$/,
      { database: DB, settings: { insert_deduplication_token: /^harness-/ } }
    );
    if (m) {
      // A MergeTree table keeps duplicate rows; only the token stops a rerun, and the summary
      // counts the block's rows either way.
      const token = params.get('insert_deduplication_token') ?? '';
      if (!tokens.has(token)) {
        tokens.add(token);
        for (const id of [m[1], m[3], m[4]]) rows.push({ id: id ?? '', note: m[2] ?? '', qty: 1 });
      }
      return new Response('', {
        status: 200,
        headers: { ...headersOf(queryId), 'X-ClickHouse-Summary': summary(3) }
      });
    }
    const inIds = (ids: string[]) => rows.filter((row) => ids.includes(row.id));
    m = rule(
      new RegExp(
        String.raw`^SELECT count\(\) FROM write_target WHERE id IN \(${IDS}\) FORMAT TSVRaw$`
      ),
      { database: DB, settings: {} }
    );
    if (m) {
      return ok(`${inIds(idsOf(m)).length}\n`);
    }
    m = rule(
      new RegExp(
        String.raw`^SELECT groupUniqArray\(note\) FROM write_target WHERE id IN \(${IDS}\) FORMAT TSVRaw$`
      ),
      { database: DB, settings: {} }
    );
    if (m) {
      return ok(`[${[...new Set(inIds(idsOf(m)).map((row) => `'${row.note}'`))].join(',')}]\n`);
    }
    m = rule(
      new RegExp(
        String.raw`^SELECT groupUniqArray\(qty\) FROM write_target WHERE id IN \(${IDS}\) FORMAT TSVRaw$`
      ),
      { database: DB, settings: {} }
    );
    if (m) {
      return ok(`[${[...new Set(inIds(idsOf(m)).map((row) => row.qty))].join(',')}]\n`);
    }
    m = new RegExp(
      String.raw`^ALTER TABLE write_target UPDATE qty = qty \+ 41 WHERE id IN \(${IDS}\)$`
    ).exec(text);
    if (m && params.get('database') === DB) {
      const apply = (ids: string[]) => {
        for (const row of inIds(ids)) row.qty += 41;
      };
      const ids = idsOf(m);
      // A mutation with no wait runs later, as on the server.
      if (meets(params, { database: DB, settings: { mutations_sync: '2' } })) apply(ids);
      else if (meets(params, { database: DB, settings: {} })) setTimeout(() => apply(ids), 3000);
      else return noReply(text);
      return ok('');
    }
    m = rule(new RegExp(String.raw`^DELETE FROM write_target WHERE id IN \(${IDS}\)$`), {
      database: DB,
      settings: {}
    });
    if (m) {
      const ids = idsOf(m);
      for (let i = rows.length - 1; i >= 0; i -= 1)
        if (ids.includes(rows[i]?.id ?? '')) rows.splice(i, 1);
      return ok('');
    }
    m = rule(new RegExp(String.raw`^ALTER TABLE write_target DELETE WHERE id IN \(${IDS}\)$`), {
      database: DB,
      settings: { mutations_sync: '2' }
    });
    if (m) {
      const ids = idsOf(m);
      for (let i = rows.length - 1; i >= 0; i -= 1)
        if (ids.includes(rows[i]?.id ?? '')) rows.splice(i, 1);
      return ok('');
    }
    return null;
  };
}
