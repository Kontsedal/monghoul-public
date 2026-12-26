/** Platform adapters wired into `createAppRoot`; tests pass plain objects instead of `vi.mock`. */

import { deleteEditorCode, getEditorCode, setEditorCode } from '@renderer/editor/codeStore';
import {
  deleteStoredEditorMode,
  getEditorMode,
  setStoredEditorMode
} from '@renderer/editor/editorModeStore';
import { formatCode } from '@renderer/editor/formatCode';
import {
  clearQuerySelection,
  onQuerySelection,
  querySelection
} from '@renderer/editor/mongodb/queryEditorState';
import {
  hasInsertTarget,
  insertInLastEditor,
  requestEditorFocus,
  requestEditorReveal,
  revealInEditor
} from '@renderer/editor/revealStore';
import type { SqlCompletionSource } from '@renderer/editor/sql/sqlCompletion';
import {
  clearSqlEditorState,
  onSqlOffsets,
  onSqlStatements,
  replaceSqlText,
  revealSqlRange,
  type SqlMarker,
  type SqlOffsets,
  type SqlStatementMark,
  type SqlTextReplace,
  setSqlCompletion,
  setSqlMarkers,
  setSqlStatements,
  sqlOffsets,
  sqlStatements
} from '@renderer/editor/sql/sqlEditorState';
import {
  bridgeFetch,
  getAuthHeaders,
  getTrpcUrl,
  onServerStopped
} from '@renderer/platform/bridge';
import type { DiagnosticBundle, DiagnosticsDownloadOutcome } from '@renderer/platform/diagnostics';
import {
  collectDiagnostics,
  downloadDiagnostics,
  openReportEmail
} from '@renderer/platform/diagnostics';
import type { SearchIndex } from '@renderer/results/values/searchUtils';
import { logger } from '@renderer/utils/logger';
import { isMac } from '@renderer/utils/platform';
import type {
  SearchWorkerRequest,
  SearchWorkerResponse
} from '@renderer/workers/searchIndex.worker';
import { type InstallChannel, isInstallChannel } from '@shared/installChannel';
import type { EditorSelection } from '@shared/query/querySelection';
import type { Update } from '@tauri-apps/plugin-updater';

export type {
  DialogGrant,
  DialogService,
  FileDialogType,
  SaveFileType
} from './dialogService';
export { dialogService } from './dialogService';

export interface DiagnosticsService {
  collect(opts?: { description?: string }): Promise<DiagnosticBundle>;
  /** `'saved'` or `'cancelled'`; rejects when the save failed. */
  download(bundle: DiagnosticBundle, prefix?: string): Promise<DiagnosticsDownloadOutcome>;
  openReportEmail(description?: string): void;
}

/** `navigator.clipboard` with an `execCommand` fallback. Rejects only when both paths fail. */
export interface ClipboardService {
  writeText(text: string): Promise<void>;
}

/** Lazy-loads Prettier; rejects on unparseable input, so callers keep the user's text. */
export interface FormatterService {
  format(code: string): Promise<string>;
}

/** Host facts, behind a service so shortcut rendering is testable off a Mac. */
export interface PlatformService {
  isMac(): boolean;
  /** Reloads this window. The probe banner's recovery; behind the service for happy-dom. */
  reload(): void;
  /** Quits and starts the whole app again, which starts a new sidecar. Rejects on a refusal. */
  relaunch(): Promise<void>;
  /** For the MCP window tools; swallows every failure. */
  setWindowBounds(bounds: {
    windowId: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }): Promise<void>;
  /** `unminimize()` first, since Windows ignores `setFocus()` when minimized. Swallows failures. */
  focusWindow(windowId: string): Promise<void>;
  /** Scale this webview. Swallows every failure: outside Tauri the import itself throws. */
  setZoom(level: number): Promise<void>;
  /**
   * `Critical`, since an MCP approval holds a live call; no effect while focused. Swallows
   * failures.
   */
  requestAttention(on: boolean): Promise<void>;
}

/** One uncached round trip, `true` only on 2xx; never rejects. */
export interface HealthService {
  ping(timeoutMs: number): Promise<boolean>;
  /** The shell's report that the sidecar exited; at once if it did already. Returns the stop. */
  onServerStopped(listener: () => void): () => void;
  /** Probe waits in ms; absent values keep `HEALTH_CADENCE`. Stories set short ones. */
  cadence?: Partial<HealthCadence>;
}

export interface HealthCadence {
  /** Before the first probe. */
  bootstrapMs: number;
  /** While every probe so far succeeded. */
  healthyMs: number;
  /** While a probe has failed. */
  unhealthyMs: number;
}

/** Resolving does not mean a page opened; only a throwing `window.open` rejects. */
export interface OpenerService {
  openUrl(url: string): Promise<void>;
}

/** Plugins import inside the methods, so test roots run no plugin code. */
export interface UpdaterService {
  /** `null` when the app updates itself; Flatpak and the stores must not `check()`. */
  managedBy(): Promise<InstallChannel | null>;
  /** `null` when the running version is the latest. */
  check(): Promise<Update | null>;
  /** Resolves when the installer has run. */
  downloadAndInstall(update: Update): Promise<void>;
  /** Opens the release page of a version, for an install that the updater cannot replace. */
  openDownloadPage(version: string): Promise<void>;
  /** Never resolves in practice. */
  relaunch(): Promise<void>;
}

/** View preferences in `localStorage`; both calls swallow errors. Only `null` removes a key. */
export interface KeyValueService {
  /** `null` when absent or unreadable. */
  get(key: string): string | null;
  set(key: string, value: string | null): void;
}

export const kvService: KeyValueService = {
  get: (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set: (key, value) => {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      // ignore
    }
  }
};

export const platformService: PlatformService = {
  isMac: () => isMac(),
  /* v8 ignore start -- each member calls the Tauri window API, which only the app has. */
  reload: () => window.location.reload(),
  relaunch: async () => {
    const { relaunch } = await import('@tauri-apps/plugin-process');
    await relaunch();
  },
  // Dynamic imports, so tests that build a root run no Tauri plugin code.
  setWindowBounds: async ({ windowId, x, y, width, height }) => {
    try {
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
      const win = await WebviewWindow.getByLabel(windowId);
      if (!win) return;
      const { LogicalPosition, LogicalSize } = await import('@tauri-apps/api/dpi');
      await win.setPosition(new LogicalPosition(x, y));
      await win.setSize(new LogicalSize(width, height));
    } catch {
      // Window may not exist yet or Tauri APIs unavailable
    }
  },
  focusWindow: async (windowId) => {
    try {
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
      const win = await WebviewWindow.getByLabel(windowId);
      if (!win) return;
      // `unminimize` needs its own permission; a refusal must not stop the focus.
      await win.unminimize().catch(() => {});
      await win.setFocus();
    } catch {
      // Window closed between the shell read and the click, or Tauri APIs unavailable.
    }
  },
  requestAttention: async (on) => {
    try {
      const { getCurrentWindow, UserAttentionType } = await import('@tauri-apps/api/window');
      await getCurrentWindow().requestUserAttention(on ? UserAttentionType.Critical : null);
    } catch {
      // Outside Tauri, or a window manager with no urgency hint.
    }
  },
  setZoom: async (level) => {
    try {
      const { getCurrentWebview } = await import('@tauri-apps/api/webview');
      await getCurrentWebview().setZoom(level);
    } catch {
      // Not running inside Tauri (e.g. standalone Vite dev server)
    }
  }
  /* v8 ignore stop */
};

export const healthService: HealthService = {
  ping: async (timeoutMs) => {
    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), timeoutMs);
    try {
      // The cheapest procedure the sidecar has: it reads a constant.
      const res = await bridgeFetch(`${getTrpcUrl()}/system.getVersion?input={}`, {
        signal: abortController.signal,
        headers: getAuthHeaders()
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      // Cleared on both paths, or a failed probe leaves a timer that aborts a settled controller.
      clearTimeout(timeout);
    }
  },
  onServerStopped: (listener) => onServerStopped(listener)
};

export const diagnosticsService: DiagnosticsService = {
  collect: (opts) => collectDiagnostics(opts),
  download: (bundle, prefix) => downloadDiagnostics(bundle, prefix),
  openReportEmail: (description) => openReportEmail(description)
};

export const clipboardService: ClipboardService = {
  /** Falls back to `execCommand('copy')` when the Clipboard API rejects. */
  writeText: async (text) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }
  }
};

export const formatterService: FormatterService = {
  format: (code) => formatCode(code)
};

/** Over the Monaco buffer stores; not reactive, so never read inside a `computed`. */
export interface EditorBufferService {
  /** `undefined` before the buffer is seeded. */
  getCode(tabId: string): string | undefined;
  /** Seeded on load and written on each keystroke. */
  setCode(tabId: string, code: string): void;
  /** `'code'` by default. */
  getMode(tabId: string): 'code' | 'builder';
  setMode(tabId: string, mode: 'code' | 'builder'): void;
  /** Drop both buffers of a closed tab, so nothing leaks into a reused id. */
  clear(tabId: string): void;
  /** Select the first `needle` for MCP review hints; `false` when absent. */
  revealMatch(tabId: string, needle: string): boolean;
  /** Insert at the cursor of the last focused query editor; `false` when none had focus. */
  insertAtCursor(text: string): boolean;
  /** Point in time, not reactive. */
  hasInsertTarget(): boolean;
  requestFocus(tabId: string): void;
  /** Open the tab's next editor at the offset `locate` finds, as it mounts. */
  requestRevealOnMount(tabId: string, locate: (code: string) => number | null): void;
  /** The selection and caret as UTF-16 offsets, or `undefined` when none was reported. */
  sqlOffsets(tabId: string): SqlOffsets | undefined;
  onSqlOffsets(tabId: string, listener: (offsets: SqlOffsets) => void): () => void;
  setSqlMarkers(tabId: string, markers: readonly SqlMarker[]): void;
  /** `false` when this window has no editor of the tab. */
  revealSqlRange(tabId: string, startUtf16: number, endUtf16: number): boolean;
  /** One undo step; `false` with no editor of the tab, or when the text at `expected` moved. */
  replaceSqlText(
    tabId: string,
    edits: readonly SqlTextReplace[],
    expected: { start: number; text: string }
  ): boolean;
  setSqlCompletion(tabId: string, source: SqlCompletionSource): void;
  setSqlStatements(tabId: string, statements: readonly SqlStatementMark[] | null): void;
  sqlStatements(tabId: string): readonly SqlStatementMark[] | null;
  onSqlStatements(
    tabId: string,
    listener: (statements: readonly SqlStatementMark[] | null) => void
  ): () => void;
  querySelection(tabId: string): EditorSelection | undefined;
  onQuerySelection(
    tabId: string,
    listener: (selection: EditorSelection | undefined) => void
  ): () => void;
}

export type { SqlCompletionSource, SqlMarker, SqlOffsets, SqlStatementMark, SqlTextReplace };

export const editorBufferService: EditorBufferService = {
  getCode: (tabId) => getEditorCode(tabId),
  setCode: (tabId, code) => setEditorCode(tabId, code),
  getMode: (tabId) => getEditorMode(tabId),
  setMode: (tabId, mode) => setStoredEditorMode(tabId, mode),
  clear: (tabId) => {
    deleteEditorCode(tabId);
    deleteStoredEditorMode(tabId);
    clearSqlEditorState(tabId);
    clearQuerySelection(tabId);
  },
  revealMatch: (tabId, needle) => revealInEditor(tabId, needle),
  insertAtCursor: (text) => insertInLastEditor(text),
  hasInsertTarget: () => hasInsertTarget(),
  requestFocus: (tabId) => requestEditorFocus(tabId),
  requestRevealOnMount: (tabId, locate) => requestEditorReveal(tabId, locate),
  sqlOffsets: (tabId) => sqlOffsets(tabId),
  onSqlOffsets: (tabId, listener) => onSqlOffsets(tabId, listener),
  setSqlMarkers: (tabId, markers) => setSqlMarkers(tabId, markers),
  revealSqlRange: (tabId, start, end) => revealSqlRange(tabId, start, end),
  replaceSqlText: (tabId, edits, expected) => replaceSqlText(tabId, edits, expected),
  setSqlCompletion: (tabId, source) => setSqlCompletion(tabId, source),
  setSqlStatements: (tabId, statements) => setSqlStatements(tabId, statements),
  sqlStatements: (tabId) => sqlStatements(tabId),
  onSqlStatements: (tabId, listener) => onSqlStatements(tabId, listener),
  querySelection: (tabId) => querySelection(tabId),
  onQuerySelection: (tabId, listener) => onQuerySelection(tabId, listener)
};

export const openerService: OpenerService = {
  // A failed dynamic import (plain browser) falls back to `window.open`.
  openUrl: async (url) => {
    try {
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      await openUrl(url);
    } catch {
      window.open(url, '_blank');
    }
  }
};

export const updaterService: UpdaterService = {
  // An unreachable sidecar counts as unmanaged.
  managedBy: async () => {
    try {
      const res = await bridgeFetch(`${getTrpcUrl()}/system.installChannel?input={}`, {
        headers: getAuthHeaders()
      });
      if (!res.ok) return null;
      const body = await res.json();
      const channel = body?.result?.data;
      return isInstallChannel(channel) ? channel : null;
    } catch {
      return null;
    }
  },
  /* v8 ignore start -- the Tauri updater and process plugins, which only the app has. */
  check: async () => {
    const { check } = await import('@tauri-apps/plugin-updater');
    return await check();
  },
  downloadAndInstall: async (update) => {
    await update.downloadAndInstall();
  },
  openDownloadPage: (version) =>
    openerService.openUrl(`https://github.com/Kontsedal/monghoul-public/releases/tag/v${version}`),
  relaunch: async () => {
    const { relaunch } = await import('@tauri-apps/plugin-process');
    await relaunch();
  }
  /* v8 ignore stop */
};

/** Never throws; without `Worker` it never calls `onReady`, and the caller falls back. */
export interface SearchWorkerService {
  /** `onReady` at most once; the returned release drops the worker reference. */
  build(docs: unknown[], onReady: (index: SearchIndex) => void): () => void;
}

let searchWorkerInstance: Worker | null = null;
let searchWorkerRefCount = 0;

function acquireSearchWorker(): Worker {
  if (!searchWorkerInstance) {
    searchWorkerInstance = new Worker(
      new URL('../../workers/searchIndex.worker.ts', import.meta.url),
      { type: 'module' }
    );
  }
  searchWorkerRefCount++;
  return searchWorkerInstance;
}

function releaseSearchWorker(): void {
  searchWorkerRefCount--;
  if (searchWorkerRefCount <= 0) {
    searchWorkerInstance?.terminate();
    searchWorkerInstance = null;
    searchWorkerRefCount = 0;
  }
}

let nextSearchRequestId = 0;

export const searchWorkerService: SearchWorkerService = {
  build: (docs, onReady) => {
    let worker: Worker;
    try {
      worker = acquireSearchWorker();
    } catch {
      // No Worker here (tests): the caller stays on the synchronous match path.
      return () => {};
    }
    const id = ++nextSearchRequestId;
    let released = false;
    const t0 = performance.now();
    logger.debug('Search index build started', { docs: docs.length, request: id });

    const handler = (e: MessageEvent<SearchWorkerResponse>) => {
      if (e.data.id !== id || released) return;
      const { texts } = e.data;
      const elapsed = (performance.now() - t0).toFixed(1);
      logger.debug('Search index ready', {
        docs: texts.length,
        elapsedMs: Number(elapsed),
        request: id
      });
      let cachedTerm: string | null = null;
      let cachedResult: boolean[] | null = null;
      onReady({
        texts,
        matches(term: string): boolean[] {
          if (cachedTerm === term && cachedResult) return cachedResult;
          const t1 = performance.now();
          const result = new Array<boolean>(texts.length);
          for (let i = 0; i < texts.length; i++) {
            result[i] = texts[i]!.includes(term);
          }
          cachedTerm = term;
          cachedResult = result;
          const matchElapsed = (performance.now() - t1).toFixed(2);
          const matchCount = result.filter(Boolean).length;
          logger.debug('Search index matched', {
            term,
            hits: matchCount,
            docs: texts.length,
            elapsedMs: Number(matchElapsed)
          });
          return result;
        }
      });
    };

    worker.addEventListener('message', handler);
    worker.postMessage({ id, docs } satisfies SearchWorkerRequest);

    return () => {
      if (released) return;
      released = true;
      worker.removeEventListener('message', handler);
      releaseSearchWorker();
    };
  }
};
