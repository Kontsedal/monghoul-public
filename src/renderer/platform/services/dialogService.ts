/** The native file and directory dialogs. `platform.ts` re-exports everything here. */

import { SQLITE_FILE_EXTENSIONS } from '@shared/providers/sqlite/sqliteLimits';

/** What an open dialog reads. `'theme'` is not `'json'`, which also accepts `.gz`. */
export type FileDialogType =
  | 'json'
  | 'csv'
  | 'excel'
  | 'theme'
  | 'x509-certificate'
  | 'kerberos-ccache'
  | 'ssh-private-key'
  | 'ca-certificate'
  | 'sqlite'
  /** Import keys reads the JSON lines Export keys wrote. */
  | 'jsonl';

/** What a save dialog writes; `'log'` accepts more extensions than it appends. */
export type SaveFileType =
  | 'json'
  | 'json.gz'
  | 'jsonl'
  | 'csv'
  | 'csv.gz'
  | 'tsv'
  | 'excel'
  | 'log'
  | 'markdown'
  | 'mermaid'
  | 'png'
  | 'svg'
  | 'sqlite';

/**
 * Native pickers named for what they do; each resolves `null` on cancel, and `*Grant` returns the
 * sidecar's grant.
 */
export interface DialogService {
  /**
   * An open dialog that answers the path and issues no grant: the credential pickers of a
   * connection, whose profile saves the path.
   */
  openFile(fileType: FileDialogType): Promise<string | null>;
  openDirectory(): Promise<string | null>;
  openFileGrant(fileType: FileDialogType): Promise<DialogGrant | null>;
  openDirectoryGrant(): Promise<DialogGrant | null>;
  /** `defaultName` has no extension; the type's is appended. Every save takes a grant. */
  saveFileGrant(fileType: SaveFileType, defaultName: string): Promise<DialogGrant | null>;
  /** App Sandbox access to a picked file's folder, for SQLite's side files; elsewhere `granted`. */
  folderAccess(path: string): Promise<FolderAccess>;
}

/** The answer of `folderAccess`: `other-folder` when the user picked a folder that is not it. */
export type FolderAccess = 'granted' | 'cancelled' | 'other-folder';

/** A path the user picked in a host dialog, and the sidecar's grant for it. */
export interface DialogGrant {
  path: string;
  grant: string;
}

/** Filters per type; credential pickers add `All Files`. */
const FILE_FILTERS: Record<FileDialogType, { name: string; extensions: string[] }[]> = {
  json: [{ name: 'JSON File', extensions: ['json', 'jsonl', 'ndjson', 'gz'] }],
  jsonl: [{ name: 'Redis Keys File', extensions: ['jsonl', 'ndjson'] }],
  csv: [{ name: 'CSV/TSV File', extensions: ['csv', 'tsv'] }],
  excel: [{ name: 'Excel File', extensions: ['xlsx', 'xls'] }],
  theme: [{ name: 'JSON', extensions: ['json'] }],
  'x509-certificate': [
    { name: 'Certificate Files', extensions: ['pem', 'crt', 'cer', 'key', 'p12', 'pfx'] },
    { name: 'All Files', extensions: ['*'] }
  ],
  'kerberos-ccache': [{ name: 'All Files', extensions: ['*'] }],
  'ssh-private-key': [
    {
      name: 'Private Key Files',
      extensions: ['pem', 'key', 'rsa', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519']
    },
    { name: 'All Files', extensions: ['*'] }
  ],
  'ca-certificate': [
    { name: 'Certificate Files', extensions: ['pem', 'crt', 'cer', 'key'] },
    { name: 'All Files', extensions: ['*'] }
  ],
  // A SQLite database often has no extension of these, so All Files is offered too.
  sqlite: [
    { name: 'SQLite Database', extensions: [...SQLITE_FILE_EXTENSIONS] },
    { name: 'All Files', extensions: ['*'] }
  ]
};

/** Only `Import Theme` has a title. */
const FILE_DIALOG_TITLES: Partial<Record<FileDialogType, string>> = {
  theme: 'Import Theme'
};

/** The appended extension and the accepted filter; they differ only for `'log'`. */
const SAVE_FILTERS: Record<SaveFileType, { name: string; extension: string; filter?: string[] }> = {
  json: { name: 'JSON File', extension: 'json' },
  'json.gz': { name: 'Compressed JSON', extension: 'json.gz' },
  // Export keys of a Redis database.
  jsonl: { name: 'JSON Lines', extension: 'jsonl' },
  csv: { name: 'CSV File', extension: 'csv' },
  'csv.gz': { name: 'Compressed CSV', extension: 'csv.gz' },
  tsv: { name: 'TSV File', extension: 'tsv' },
  excel: { name: 'Excel File', extension: 'xlsx' },
  log: { name: 'Log Files', extension: 'log', filter: ['log', 'txt'] },
  markdown: { name: 'Markdown', extension: 'md' },
  mermaid: { name: 'Mermaid Diagram', extension: 'mmd', filter: ['mmd', 'md'] },
  png: { name: 'PNG Image', extension: 'png' },
  svg: { name: 'SVG Image', extension: 'svg' },
  sqlite: { name: 'SQLite Database', extension: 'db', filter: [...SQLITE_FILE_EXTENSIONS] }
};

/**
 * Whether a Tauri host runs this renderer, so a host dialog can issue a grant.
 * A plain browser (Storybook, a sidecar serving the renderer) has none and keeps a download.
 */
export function hasDialogHost(): boolean {
  return (
    typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

export const dialogService: DialogService = {
  // Through the host, not the plugin's own `open`: in the Mac App Store build the host keeps a
  // bookmark of the picked file, so a saved credential file still opens after a restart.
  openFile: async (fileType) => {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<string | null>('dialog_open_path', {
      filters: FILE_FILTERS[fileType],
      title: FILE_DIALOG_TITLES[fileType] ?? null
    });
  },
  openDirectory: async () => {
    // Dynamic import: the Tauri plugin is unavailable in a plain browser (tests, Storybook) and
    // importing it eagerly would throw there rather than at the point of use.
    const { open } = await import('@tauri-apps/plugin-dialog');
    const result = await open({ directory: true, multiple: false });
    return typeof result === 'string' ? result : null;
  },
  openFileGrant: async (fileType) => {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<DialogGrant | null>('dialog_open', {
      filters: FILE_FILTERS[fileType],
      title: FILE_DIALOG_TITLES[fileType] ?? null
    });
  },
  openDirectoryGrant: async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<DialogGrant | null>('dialog_directory');
  },
  saveFileGrant: async (fileType, defaultName) => {
    const { invoke } = await import('@tauri-apps/api/core');
    const { name, extension, filter } = SAVE_FILTERS[fileType];
    return invoke<DialogGrant | null>('dialog_save', {
      filters: [{ name, extensions: filter ?? [extension] }],
      defaultName: `${defaultName}.${extension}`
    });
  },
  folderAccess: async (path) => {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<FolderAccess>('dialog_folder_access', { path });
  }
};
