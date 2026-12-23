/**
 * Runs generated MongoDB shell code against a fake `db`, to read back the names it passes.
 *
 * A generated query is right when it names the collection and the fields the user picked. The
 * fake records the name each `db.collection` or `db.getCollection` call gets and the arguments of
 * every call after it, so a test checks what the code DOES with a name, not how it is spelled.
 */

const BACKSLASH = String.fromCharCode(92);

/** Names that a careless literal turns into another name or into broken code. */
export const AWKWARD_NAMES: readonly string[] = [
  "it's",
  'say "hi"',
  `back${BACKSLASH}slash`,
  `back${BACKSLASH}'quote`,
  `ends with ${BACKSLASH}`,
  'line\nbreak',
  'carriage\rreturn',
  `line${String.fromCharCode(0x2028)}separator`,
  `paragraph${String.fromCharCode(0x2029)}separator`,
  'cost ${total}',
  'tick`tock',
  'naïve 名前 🐢',
  `lone ${String.fromCharCode(0xd800)} surrogate`,
  'x'.repeat(10_000)
];

export interface ShellRun {
  /** The name each `db.collection` or `db.getCollection` call received, in order. */
  collections: string[];
  /** The arguments of each call made on what a collection call returned, in order. */
  calls: unknown[][];
}

/** Evaluates `code` as one expression with a fake `db` and `ObjectId`. */
export function runShellCode(code: string): ShellRun {
  const run: ShellRun = { collections: [], calls: [] };
  const chain: object = new Proxy(() => undefined, {
    get: () => chain,
    apply: (_target, _this, args: unknown[]) => {
      run.calls.push(args);
      return chain;
    }
  });
  const open = (name: string) => {
    run.collections.push(name);
    return chain;
  };
  const db = { collection: open, getCollection: open };
  new Function('db', 'ObjectId', `return ${code}`)(db, (id: string) => ({ $oid: id }));
  return run;
}
