// Stub for @tauri-apps/api/core in a browser host.
//
// The file dialogs reach the shell through `invoke` (`dialogService.ts`): `dialog_open` answers a
// path and the grant the sidecar redeems. Here the open dialog answers a fixed file, so a scene can
// show a window after a file pick: a CSV file (the import window's column map), a SQLite file
// when the dialog's filter offers SQLite's extensions (the SQLite connection form), or a keys file
// for the Redis keys filter (Import Keys). `dialog_save`
// answers the default name in the same folder, and `dialog_directory` answers a folder. The grant
// names no real file: a scene's world answers the route that would redeem it. Every other command
// rejects, as the real module does outside the shell.

type Args = Record<string, unknown> | undefined;

function offers(args: Args, extension: string): boolean {
  const filters = (args?.['filters'] ?? []) as { extensions?: string[] }[];
  return filters.some((filter) => filter.extensions?.includes(extension));
}

/** The Redis keys filter offers `.jsonl` and not `.json`, which the JSON import filter offers. */
const offersRedisKeys = (args: Args) => offers(args, 'jsonl') && !offers(args, 'json');

export async function invoke<T>(command: string, args?: Args): Promise<T> {
  if (command === 'dialog_open') {
    return (
      offers(args, 'sqlite')
        ? { path: '/Users/ada/Projects/shop/shop.db', grant: 'mock-grant' }
        : offersRedisKeys(args)
          ? { path: '/Users/ada/Downloads/sessions-db0.jsonl', grant: 'mock-grant' }
          : { path: '/Users/ada/Downloads/orders-2026-10.csv', grant: 'mock-grant' }
    ) as T;
  }
  // A folder pick, for the Export Database window's destination.
  if (command === 'dialog_directory') {
    return { path: '/Users/ada/Exports', grant: 'mock-dir-grant' } as T;
  }
  if (command === 'dialog_save') {
    return {
      path: `/Users/ada/Downloads/${String(args?.['defaultName'] ?? 'file')}`,
      grant: 'mock-save-grant'
    } as T;
  }
  // The folder of a picked SQLite file: every build but the Mac App Store's answers at once
  // (`dialogService.folderAccess`), so a scene keeps the picked file.
  if (command === 'dialog_folder_access') return 'granted' as T;
  throw new Error(`No native command ${command} in a browser host`);
}
