/**
 * Import and export for the theme editor: the file half of the controller, split out on the seam
 * the 800-line cap asks for.
 *
 * No signals in here, on purpose: these two flows own every dialog, byte and toast, and the
 * controller keeps every state decision. `importTheme` therefore RETURNS the validated draft
 * (or null after saying why) rather than setting anything.
 */
import { validateTheme } from '@renderer/theme/resolver';
import type { ThemeConfig } from '@renderer/theme/types';

/**
 * The slice of `ctx.deps` the two flows read, typed structurally so the controller passes
 * `ctx.deps` whole and a test can hand a plain object.
 */
export interface ThemeIo {
  /** The routes take the dialog's grant, not its path. */
  dialog: {
    openFileGrant(fileType: 'theme'): Promise<{ path: string; grant: string } | null>;
    saveFileGrant(
      fileType: 'json',
      defaultName: string
    ): Promise<{ path: string; grant: string } | null>;
  };
  trpc: {
    themes: { getAll: { query(): Promise<Array<{ name: string }>> } };
    system: {
      readFile: { query(vars: { grant: string }): Promise<{ content: string }> };
      writeFile: { mutate(vars: { grant: string; content: string }): Promise<unknown> };
    };
  };
  toast: {
    success(message: string, opts?: { detail?: string }): void;
    error(message: string, opts?: { detail?: string }): void;
  };
  log: { error(message: string, error?: unknown): void };
}

/** What a rejected theme write has to say for itself. */
export function message(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}

/**
 * Export any theme — the card menu passes the saved theme, the refine header passes the
 * live draft. Success and failure both report; only a cancelled dialog stays silent.
 */
export async function exportTheme(io: ThemeIo, theme: ThemeConfig): Promise<void> {
  let picked: { path: string; grant: string } | null = null;
  try {
    // `saveFileGrant` appends the type's extension, so the base name carries the `.theme` part
    // and the file is still `<slug>.theme.json`.
    const slug = theme.name.replace(/\s+/g, '-').toLowerCase();
    picked = await io.dialog.saveFileGrant('json', `${slug}.theme`);
  } catch (error) {
    // A dismissed dialog answers null; a rejection is the host dialog or its grant failing, and
    // it is reported.
    io.toast.error('Failed to export theme', { detail: message(error) });
    return;
  }
  if (!picked) return;
  try {
    await io.trpc.system.writeFile.mutate({
      grant: picked.grant,
      content: JSON.stringify(theme, null, 2)
    });
    io.toast.success('Theme exported', { detail: picked.path });
  } catch (error) {
    io.log.error('Failed to export theme', error);
    io.toast.error('Failed to export theme', { detail: message(error) });
  }
}

/** "X" → "X (2)" → "X (3)", against every theme name the sidecar knows. */
async function dedupeName(io: ThemeIo, name: string): Promise<string> {
  try {
    const all = await io.trpc.themes.getAll.query();
    const taken = new Set(all.map((t) => t.name));
    if (!taken.has(name)) return name;
    for (let n = 2; ; n++) {
      const candidate = `${name} (${n})`;
      if (!taken.has(candidate)) return candidate;
    }
  } catch {
    // The lookup failing must not fail the import; a duplicate name is the lesser harm.
    return name;
  }
}

/**
 * Import: always a NEW theme (fresh id, never an overwrite), returned as a validated draft for
 * the controller to land in the refine step. Failures explain themselves in a toast and return
 * null; only a cancelled file dialog stays silent.
 */
export async function importTheme(
  io: ThemeIo,
  makeNewThemeId: () => string
): Promise<ThemeConfig | null> {
  let picked: { path: string; grant: string } | null = null;
  try {
    // A `'theme'` picker rather than the shared `'json'` one: that type also accepts
    // .jsonl/.ndjson/.gz, and letting the user pick a .gz that then dies in JSON.parse would be
    // new behavior. See `FileDialogType`.
    picked = await io.dialog.openFileGrant('theme');
  } catch (error) {
    io.toast.error('Could not import theme', { detail: message(error) });
    return null;
  }
  if (!picked) return null;

  try {
    const result = await io.trpc.system.readFile.query({ grant: picked.grant });
    const parsed = JSON.parse(result.content) as Partial<ThemeConfig>;
    if (!parsed.colors || !parsed.name) {
      io.toast.error('Could not import theme', {
        detail: 'The file is missing "name" or "colors".'
      });
      return null;
    }
    const name = await dedupeName(io, parsed.name);
    const validated = validateTheme({ ...parsed, name, id: makeNewThemeId(), isBuiltIn: false });
    io.toast.success(`Imported "${name}"`, {
      detail: 'Review it and press Create & apply to keep it.'
    });
    return validated;
  } catch (error) {
    io.toast.error('Could not import theme', { detail: message(error) });
    return null;
  }
}
