/**
 * What a PostgreSQL statement reaches past its own database, for the MCP scope's database
 * allowlist. A PostgreSQL session reads one database, so the
 * allowlist holds for a statement's own tables; a `dblink` call reaches another database or
 * server, so under an allowlist it is refused, as a ClickHouse table function is. A foreign
 * table still reads what its server names: the rule targets, as for MongoDB. A read of
 * `pg_stat_activity` or `pg_stat_statements` shows the queries of every database on the server, so
 * an assistant runs it only with access to every database of the connection
 * (`serverWideScopeRefusal`).
 *
 * The parse tree is the rule: each `FuncCall` whose
 * name's last part starts with `dblink`, as PostgreSQL's own parser reads the text, so a
 * Unicode-escape name and any dollar tag count. The token scan below is a second check for a text
 * with no tree: a quoted name keeps its case, a plain one is lower case, a comment between a name
 * and its bracket is space, and a string, a dollar-quoted string or a comment holds no call.
 */

/** One significant token: a name (with its case as PostgreSQL reads it) or a punctuation mark. */
type Token = { kind: 'name'; text: string } | { kind: 'mark'; text: string };

/** The end of a dollar-quoted string that starts at `at` (`$tag$...$tag$`), or -1. */
function dollarEnd(text: string, at: number): number {
  // PostgreSQL's tag: empty, or a letter, `_` or a non-ASCII character, then also digits.
  const tag = /^\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/.exec(
    text.slice(at)
  )?.[0];
  if (tag === undefined) return -1;
  const end = text.indexOf(tag, at + tag.length);
  return end === -1 ? text.length : end + tag.length;
}

/** The names and marks of a statement, with its strings and comments left out. */
function postgresqlTokens(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const char = text[i] as string;
    if (/\s/.test(char)) {
      i++;
    } else if (text.startsWith('--', i)) {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end + 1;
    } else if (text.startsWith('/*', i)) {
      // PostgreSQL's block comments nest.
      let depth = 0;
      while (i < text.length) {
        if (text.startsWith('/*', i)) {
          depth++;
          i += 2;
        } else if (text.startsWith('*/', i)) {
          depth--;
          i += 2;
          if (depth === 0) break;
        } else {
          i++;
        }
      }
    } else if (char === "'" || ((char === 'e' || char === 'E') && text[i + 1] === "'")) {
      // A string: `''` is a quote; after E, a backslash escapes the next character.
      const escapes = char !== "'";
      i += escapes ? 2 : 1;
      while (i < text.length) {
        if (escapes && text[i] === '\\') i += 2;
        else if (text[i] === "'" && text[i + 1] === "'") i += 2;
        else if (text[i] === "'") {
          i++;
          break;
        } else i++;
      }
    } else if (char === '$' && dollarEnd(text, i) !== -1) {
      i = dollarEnd(text, i);
    } else if (char === '"') {
      let name = '';
      i++;
      while (i < text.length) {
        if (text[i] === '"' && text[i + 1] === '"') {
          name += '"';
          i += 2;
        } else if (text[i] === '"') {
          i++;
          break;
        } else {
          name += text[i];
          i++;
        }
      }
      tokens.push({ kind: 'name', text: name });
    } else if (/[A-Za-z_\u0080-￿]/.test(char)) {
      const name = /^[A-Za-z_\u0080-￿][A-Za-z0-9_$\u0080-￿]*/.exec(text.slice(i))?.[0] ?? char;
      tokens.push({ kind: 'name', text: name.toLowerCase() });
      i += name.length;
    } else {
      tokens.push({ kind: 'mark', text: char });
      i++;
    }
  }
  return tokens;
}

/** Whether a parse tree holds a call of a function whose name starts with `dblink`. */
export function treeCallsDblink(tree: unknown): boolean {
  const stack: unknown[] = [tree];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== 'object') continue;
    const call = (node as { FuncCall?: { funcname?: unknown } }).FuncCall;
    if (call && Array.isArray(call.funcname)) {
      const last = call.funcname.at(-1) as { String?: { sval?: unknown } } | undefined;
      const name = last?.String?.sval;
      if (typeof name === 'string' && name.startsWith('dblink')) return true;
    }
    for (const child of Object.values(node)) stack.push(child);
  }
  return false;
}

/**
 * The databases a statement names (none: a session reads its own) and its `dblink` calls: from
 * the plan's parse tree when there is one, and from the token scan.
 */
export function postgresqlNamedTargets(
  text: string,
  tree?: unknown
): {
  databases: string[];
  tableFunctions: string[];
} {
  if (tree !== undefined && treeCallsDblink(tree)) {
    return { databases: [], tableFunctions: ['dblink'] };
  }
  const tokens = postgresqlTokens(text);
  // Any function of the extension: dblink, dblink_exec, dblink_connect, and the rest.
  const calls = tokens.some(
    (token, at) =>
      token.kind === 'name' &&
      token.text.startsWith('dblink') &&
      tokens[at + 1]?.kind === 'mark' &&
      tokens[at + 1]?.text === '('
  );
  return { databases: [], tableFunctions: calls ? ['dblink'] : [] };
}

/**
 * A name that reads the queries of every database on the server: the view `pg_stat_activity`,
 * and the functions under it, `pg_stat_get_activity` and the `pg_stat_get_backend_*` set, which
 * give the same rows by another name; and the extension's `pg_stat_statements` view
 * and its functions, `pg_stat_statements()`, `pg_stat_statements_info` and
 * `pg_stat_statements_reset`.
 */
function readsEverySession(name: string): boolean {
  return (
    name === 'pg_stat_activity' ||
    name === 'pg_stat_get_activity' ||
    name.startsWith('pg_stat_get_backend_') ||
    name.startsWith('pg_stat_statements')
  );
}

/** The relation and function names of a parse tree. */
function treeNames(tree: unknown): string[] {
  const names: string[] = [];
  const stack: unknown[] = [tree];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== 'object') continue;
    const relation = (node as { RangeVar?: { relname?: unknown } }).RangeVar;
    if (typeof relation?.relname === 'string') names.push(relation.relname);
    const call = (node as { FuncCall?: { funcname?: unknown } }).FuncCall;
    if (call && Array.isArray(call.funcname)) {
      const last = call.funcname.at(-1) as { String?: { sval?: unknown } } | undefined;
      if (typeof last?.String?.sval === 'string') names.push(last.String.sval);
    }
    for (const child of Object.values(node)) stack.push(child);
  }
  return names;
}

/**
 * The name of a read in the statement that sees the queries of every database on the server, or
 * null: from the plan's parse tree when there is one, and from the token scan, as for `dblink`.
 * A view of the user's own over `pg_stat_activity` still reads it: the rule targets.
 */
export function postgresqlServerWideRead(text: string, tree?: unknown): string | null {
  const fromTree = tree === undefined ? undefined : treeNames(tree).find(readsEverySession);
  if (fromTree !== undefined) return fromTree;
  const token = postgresqlTokens(text).find(
    (each) => each.kind === 'name' && readsEverySession(each.text)
  );
  return token?.text ?? null;
}
