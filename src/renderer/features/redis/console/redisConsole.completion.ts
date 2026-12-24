/**
 * The console editor's completion list. Pure: the command names of the app's table with their
 * class, and each refused name with its reason. It completes a line's first word, and a
 * container's second word (`CONFIG GET`). No argument, no key name and no `COMMAND DOCS` text.
 */
import {
  REDIS_REFUSAL_WORDS,
  redisCommandEntries,
  redisRefusedCommands
} from '@shared/providers/redis/redisCommandTable';

export interface ConsoleSuggestion {
  /** The word to insert. */
  label: string;
  /** `read`, `write`, or `not run` for a refused name. */
  detail: string;
  /** Why a refused name does not run. */
  documentation?: string;
}

interface Named {
  name: string;
  detail: string;
  documentation?: string;
}

/** Every name of the table, a container's subcommands as `CONFIG GET`. Built once. */
let named: Named[] | null = null;
function allNames(): Named[] {
  if (named) return named;
  const out: Named[] = redisCommandEntries().map((entry) => ({
    name: entry.name,
    detail: entry.commandClass
  }));
  for (const [name, code] of redisRefusedCommands()) {
    out.push({ name, detail: 'not run', documentation: REDIS_REFUSAL_WORDS[code] });
  }
  named = out.sort((a, b) => a.name.localeCompare(b.name));
  return named;
}

/**
 * The suggestions for the line before the caret: its first word while it has no space; a
 * container's second word after `CONFIG `; else none.
 */
export function consoleSuggestions(linePrefix: string): ConsoleSuggestion[] {
  const words = linePrefix.trimStart().split(/[ \t]+/);
  if (words.length === 1) {
    const typed = (words[0] ?? '').toUpperCase();
    const seen = new Map<string, ConsoleSuggestion>();
    for (const one of allNames()) {
      const first = one.name.split(' ')[0] as string;
      if (!first.startsWith(typed)) continue;
      // A container's first word has no class of its own.
      const container = one.name.includes(' ');
      seen.set(first, {
        label: first,
        detail: container ? 'command group' : one.detail,
        ...(!container && one.documentation ? { documentation: one.documentation } : {})
      });
    }
    return [...seen.values()];
  }
  if (words.length === 2) {
    const container = (words[0] ?? '').toUpperCase();
    const typed = (words[1] ?? '').toUpperCase();
    return allNames()
      .filter((one) => {
        const [first, second] = one.name.split(' ');
        return first === container && second !== undefined && second.startsWith(typed);
      })
      .map((one) => ({
        label: one.name.split(' ')[1] as string,
        detail: one.detail,
        ...(one.documentation ? { documentation: one.documentation } : {})
      }));
  }
  return [];
}
