/**
 * JOIN items from the links between relations. Pure. After `JOIN t a ON |`: the ON text of each
 * link between `a` and an earlier relation (`o.customer_id = c.id`, pairs joined by `AND`), the
 * joined side on the left. After `JOIN |`: each relation linked to one already in the block, as a
 * snippet `orders o ON o.customer_id = c.id` with the alias as a tab stop. A link is a foreign key
 * or a saved Database Map line (verified, confirmed, or marked `likely`). A CTE or derived table
 * gives nothing, and a still-loading relation makes the list incomplete so the editor asks again.
 */
import type { SqlCompletionEntry, SqlCompletionSource, SqlLink } from './sqlCompletion';
import type { SqlScope, SqlScopeRelation } from './sqlScope';

/** The most join items a list shows: a key's items come first, so `likely` lines never fill it. */
const JOIN_ITEM_LIMIT = 8;

/** Lower first: a key or a confirmed line, then a `likely` line, before every column. */
const RANK_LINK = -2;
const RANK_LIKELY = -1;

const refOf = (relation: SqlScopeRelation) => ({
  ...(relation.schema === undefined ? {} : { schema: relation.schema }),
  name: relation.name
});

/** The text of a link: `t.a = e.b`, `AND` between the pairs. */
export function linkText(
  target: string,
  earlier: string,
  link: Pick<SqlLink, 'columns' | 'otherColumns'>,
  identifier: (name: string) => string
): string {
  return link.columns
    .map(
      (column, i) =>
        `${identifier(target)}.${identifier(column)} = ${identifier(earlier)}.${identifier(
          link.otherColumns[i] as string
        )}`
    )
    .join(' AND ');
}

/**
 * An alias for `name`: the first letter of each `_` part (`order_items` gives `oi`), then `oi2`,
 * `oi3` while it is taken or is no bare name (a reserved word).
 */
export function freeAlias(
  name: string,
  taken: ReadonlySet<string>,
  identifier: (name: string) => string
): string {
  const parts = name.split('_').filter((part) => /^[A-Za-z]/.test(part));
  const base = (parts.length > 0 ? parts.map((part) => part[0]) : ['t']).join('').toLowerCase();
  let alias = base;
  for (let n = 2; taken.has(alias) || identifier(alias) !== alias; n++) alias = `${base}${n}`;
  return alias;
}

const mark = (link: SqlLink) =>
  link.kind === 'likely'
    ? { description: 'likely', rank: RANK_LIKELY }
    : { ...(link.name ? { description: link.name } : {}), rank: RANK_LINK };

const sameRelation = (a: { schema: string; name: string }, b?: { schema: string; name: string }) =>
  b !== undefined && a.schema === b.schema && a.name === b.name;

/** The ON texts of the JOIN at the caret. `waiting` while its relations still load. */
export function joinOnItems(
  scope: SqlScope,
  source: SqlCompletionSource,
  identifier: (name: string) => string
): { entries: SqlCompletionEntry[]; waiting: boolean } {
  const none = { entries: [], waiting: false };
  const target = scope.join?.target;
  if (target?.kind !== 'table' || !source.linksOf || !source.resolve) return none;
  const links = source.linksOf(refOf(target));
  if (links === undefined) {
    source.load?.([refOf(target)]);
    return { entries: [], waiting: true };
  }
  const targetName = target.alias ?? target.name;
  const self = source.resolve(refOf(target));
  const entries: SqlCompletionEntry[] = [];
  const seen = new Set<string>();
  const add = (text: string, link: SqlLink) => {
    if (seen.has(text)) return;
    seen.add(text);
    entries.push({ label: text, insertText: text, kind: 'join', detail: 'ON', ...mark(link) });
  };
  for (const earlier of scope.join?.earlier ?? []) {
    if (earlier.kind !== 'table') continue;
    const other = source.resolve(refOf(earlier));
    if (!other) continue;
    const earlierName = earlier.alias ?? earlier.name;
    if (earlierName === targetName) continue;
    for (const link of links) {
      if (!sameRelation(link.other, other)) continue;
      add(linkText(targetName, earlierName, link, identifier), link);
      // A self join: the key read the other way too (`b.id = a.manager_id`), second.
      if (self && sameRelation(other, self)) {
        const back = { columns: link.otherColumns, otherColumns: link.columns };
        add(linkText(targetName, earlierName, back, identifier), link);
      }
    }
  }
  return { entries: cut(entries), waiting: false };
}

/** The relations a link joins to the relations of the block, as `JOIN` snippets. */
export function joinTargetItems(
  scope: SqlScope,
  source: SqlCompletionSource,
  identifier: (name: string) => string
): { entries: SqlCompletionEntry[]; waiting: boolean } {
  const none = { entries: [], waiting: false };
  const earlier = (scope.join?.earlier ?? []).filter((relation) => relation.kind === 'table');
  if (earlier.length === 0 || !source.linksOf || !source.resolve) return none;
  const taken = new Set(
    scope.relations.flatMap((relation) => [relation.alias ?? relation.name, relation.name])
  );
  let waiting = false;
  const entries: SqlCompletionEntry[] = [];
  const seen = new Set<string>();
  for (const relation of earlier) {
    const links = source.linksOf(refOf(relation));
    if (links === undefined) {
      waiting = true;
      source.load?.([refOf(relation)]);
      continue;
    }
    const earlierName = relation.alias ?? relation.name;
    for (const link of links) {
      // The other side's name as the draft reads it: bare in the draft's own schema.
      const bare = source.resolve({ name: link.other.name });
      const name = sameRelation(link.other, bare)
        ? identifier(link.other.name)
        : `${identifier(link.other.schema)}.${identifier(link.other.name)}`;
      const alias = freeAlias(link.other.name, taken, identifier);
      // The link is read from the earlier relation: the new relation's columns are its others.
      const back = { columns: link.otherColumns, otherColumns: link.columns };
      const on = linkText(alias, earlierName, back, identifier);
      const label = `${name} ${alias} ON ${on}`;
      if (seen.has(label)) continue;
      seen.add(label);
      // The alias is a place to type; each use of it follows the first. Each pair is built from its
      // parts, so no other name that ends with the alias takes the place. The rest is
      // literal text: a snippet's `$`, `}` and `\` in it are escaped.
      const placed = back.columns
        .map(
          (column, i) =>
            `\${1:${alias}}.${snippetText(identifier(column))} = ${snippetText(
              identifier(earlierName)
            )}.${snippetText(identifier(back.otherColumns[i] as string))}`
        )
        .join(' AND ');
      entries.push({
        label,
        insertText: `${snippetText(name)} \${1:${alias}} ON ${placed}`,
        kind: 'join',
        snippet: true,
        detail: 'JOIN',
        filterText: link.other.name,
        ...mark(link)
      });
    }
  }
  return { entries: cut(entries), waiting };
}

/** Text a snippet inserts as it is: its `\`, `$` and `}` escaped. */
export const snippetText = (text: string): string => text.replace(/[\\$}]/g, '\\$&');

/** At most `JOIN_ITEM_LIMIT`, the keys' and confirmed lines' first. */
const cut = (entries: SqlCompletionEntry[]) =>
  entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => (a.entry.rank ?? 0) - (b.entry.rank ?? 0) || a.index - b.index)
    .slice(0, JOIN_ITEM_LIMIT)
    .map(({ entry }) => entry);
