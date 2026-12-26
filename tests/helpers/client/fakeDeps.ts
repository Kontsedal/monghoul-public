/**
 * The capability seam, faked, shared by both client layers.
 *
 * `tests/clientIntegration/harness.ts` hands these to a root whose `trpc` is a real client against
 * a real sidecar; a unit test hands them to a root whose `trpc` is `fakeTrpc.ts`. One definition of
 * the boundary means a capability added to `AppDeps` breaks both layers in one place.
 *
 * Only two kinds of dep are faked: capabilities that need a host a test does not have (the Tauri
 * dialog, clipboard, opener, updater, webview reload; `localStorage`; a Web `Worker`; the sidecar
 * liveness probe), and imperative UI services (`toast`, `modals`, `confirm`) whose real
 * singletons no-op headless, so these record instead. Everything else keeps its real
 * implementation. Each fake is branch-controllable (`dialog.nextOpenFile = null` is the cancel
 * branch) and its recorded arrays are the assertion surface.
 */

import type { AppDeps } from '@renderer/platform/deps';
import {
  type ConfirmOptions,
  type PasswordPromptOptions,
  registerModalService,
  registerTipsService,
  registerToastService
} from '@renderer/platform/services';
import type {
  MutationReviewChoice,
  MutationReviewView
} from '@renderer/platform/services/mutationReview';
import type {
  SqlCompletionSource,
  SqlMarker,
  SqlOffsets,
  SqlStatementMark
} from '@renderer/platform/services/platform';
import type { SearchIndex } from '@renderer/results/values/searchUtils';
import { publishTopModal } from '@renderer/workspace/modals/modalStack';
import type { InstallChannel } from '@shared/installChannel';
import type { EditorSelection } from '@shared/query/querySelection';
import type { Update } from '@tauri-apps/plugin-updater';

export interface ToastCall {
  level: 'success' | 'error' | 'info' | 'warning';
  message: string;
  duration?: number;
  /** Present only for a toast an AI client asked for, through `toast:show`'s `source`. */
  source?: 'mcp';
  /** The machine string set under the message: a driver error, a path, a code. */
  detail?: string;
}

export interface FakeDeps {
  /** The `Partial<AppDeps>` handed to `createAppRoot`. */
  deps: Partial<AppDeps>;
  toasts: ToastCall[];
  /**
   * Everything the tree logged through `deps.log`, in order.
   *
   * Faked because `root.ts` wires `deps.log` to the real `ClientLogger`, which writes to the
   * console: a deliberate failure (an injected fault, a refused write, a disk-full write) would
   * print a stack on a green run. Recording keeps those assertable and the output readable.
   */
  logs: { level: 'debug' | 'info' | 'warn' | 'error'; message: string; error?: unknown }[];
  /**
   * Tip ids the tree asked to show, in order.
   *
   * Faked because `root.ts` wires `deps.tips` to the module-level `tipsService`, which has no React
   * bridge in a headless run: every `ctx.deps.tips.show(…)` would drop with a warning and flood the
   * console. Recording is also the only way to assert that a tip fired.
   */
  tips: string[];
  modals: {
    opened: { id: string; props: unknown }[];
    closed: string[];
    closedAll: number;
    /**
     * The provider's stack, top last. Modelled, not just recorded, because the tree owns modal
     * controllers off the published top (`workspace/modals/modalChild.ts`): a fake that only recorded the call
     * would leave every modal controller unreachable. See the note on `deps.modals`.
     */
    stack: { id: string; props: Record<string, unknown> }[];
  };
  confirm: { asked: ConfirmOptions[]; answer: boolean };
  /**
   * The password prompt. `answers` is a queue, because the retry loop asks again after a rejected
   * password and a test needs "wrong, then right". It falls back to `null` (a cancel) when the
   * queue empties, which stops a runaway loop instead of hanging it.
   */
  passwordPrompt: { asked: PasswordPromptOptions[]; answers: (string | null)[] };
  /** The grid batch reviews shown, and the choices to answer (a queue; `back` when empty). */
  mutationReview: { shown: MutationReviewView[]; answers: MutationReviewChoice[]; closed: number };
  dialog: {
    openedFile: string[];
    openedDirectory: number;
    savedFile: { fileType: string; defaultName: string }[];
    /** `null` is the user-cancelled branch. */
    nextOpenFile: string | null;
    nextOpenDirectory: string | null;
    nextSaveFile: string | null;
    /** The paths `folderAccess` was asked about, and its answer to the next one. */
    folderAccessAsked: string[];
    nextFolderAccess: 'granted' | 'cancelled' | 'other-folder';
  };
  clipboard: { written: string[]; failWith: Error | null };
  kv: Map<string, string>;
  editorBuffer: {
    code: Map<string, string>;
    mode: Map<string, 'code' | 'builder'>;
    cleared: string[];
    /**
     * Reveal requests, in order. There is no editor in a controller test, so `revealMatch`
     * records the ask and answers from `revealed` — the two outcomes a caller branches on are
     * "the viewport moved" and "the thing you asked for is not on screen".
     */
    reveals: { tabId: string; needle: string }[];
    /** What the next `revealMatch` answers. `false` drives the miss arm (deleted text, builder). */
    revealed: boolean;
    /** Text `insertAtCursor` was asked to insert, in order. */
    inserts: string[];
    /** Whether a query editor can take an insert; what both insert methods answer. */
    canInsert: boolean;
    /** The tabs whose editor was asked to take the focus, in order. */
    focused: string[];
    /** The places asked for in a tab's next query editor, in order (`requestRevealOnMount`). */
    mountReveals: { tabId: string; locate: (code: string) => number | null }[];
    /** The SQL editors' offsets by tab; `reportSql` sets one and tells listeners. */
    sqlOffsets: Map<string, SqlOffsets>;
    sqlListeners: Map<string, Set<(offsets: SqlOffsets) => void>>;
    /** The markers each tab's SQL editor was given last. */
    sqlMarkers: Map<string, readonly SqlMarker[]>;
    /** Span reveals, in order; `revealed` is what each answers. */
    sqlReveals: { tabId: string; startUtf16: number; endUtf16: number }[];
    /** Text replacements, in order; each changes `code` when its text is there. */
    sqlReplaces: {
      tabId: string;
      edits: readonly { start: number; end: number; text: string }[];
    }[];
    /** Move a tab's SQL editor selection, as the editor does. */
    reportSql(tabId: string, offsets: SqlOffsets): void;
    /** The completion source each tab's SQL editor was given last. */
    sqlCompletions: Map<string, SqlCompletionSource>;
    /** The statements of each tab's last analysis; listeners hear each set. */
    sqlStatements: Map<string, readonly SqlStatementMark[] | null>;
    sqlStatementListeners: Map<string, Set<(list: readonly SqlStatementMark[] | null) => void>>;
    /** The MongoDB editors' selections by tab; `selectQuery` sets one. */
    querySelections: Map<string, EditorSelection>;
    queryListeners: Map<string, Set<(selection: EditorSelection | undefined) => void>>;
    /** Move a tab's MongoDB editor selection, as the editor does; `undefined` forgets it. */
    selectQuery(tabId: string, selection: EditorSelection | undefined): void;
  };
  opener: { urls: string[]; failWith: Error | null };
  updater: {
    checks: number;
    /** What `managedBy()` answers. A channel (Flatpak, the Store) means no check may run. */
    managedBy: InstallChannel | null;
    nextUpdate: Update | null;
    installed: number;
    relaunched: number;
    /** The versions whose download page was opened. */
    downloadPages: string[];
    /** Thrown by BOTH `check` and `downloadAndInstall` — the two 'Check failed' arms. */
    failWith: Error | null;
  };
  platform: {
    reloads: number;
    /** `relaunch` calls: the stopped banner's restart of the whole app. */
    relaunches: number;
    isMac: boolean;
    windowBounds: { windowId: string; x: number; y: number; width: number; height: number }[];
    /** Window labels raised, in order — how a cross-window jump proves it went somewhere. */
    focusedWindows: string[];
    /** Every level pushed at the webview, in order — the zoom controller's only output. */
    zooms: number[];
    /**
     * Every `requestAttention` argument, in order. A list rather than a boolean, because the
     * claim worth testing is the SEQUENCE: asked once when the request arrived, cleared once when
     * the queue emptied, and not cleared again on every later change.
     */
    attention: boolean[];
  };
  health: { pings: number; alive: boolean };
  /** Fed to every `searchWorker.build` callback. Default: an index that matches nothing. */
  searchIndex: SearchIndex;
  /**
   * Point the MODULE-level `modalService` at this fake's stack, and hand back the disposer.
   *
   * `deps.modals` covers every controller, but the shared write modules have no `ctx` and call the
   * singleton directly (`data/writes/favorites.ts` opens the connection picker that way).
   * Headless, that singleton is unregistered, so those opens drop with a warning. Registering the
   * same modelled stack makes both paths agree, as production does with one `ModalProvider`.
   *
   * Opt-in and module-global, like `installPublishedServices()`: install in `beforeAll`, dispose
   * in `afterAll`.
   */
  installModalService(): () => void;
  /**
   * Point the MODULE-level `toastService` at this fake's `toasts` array, and hand back the
   * disposer. Same reason as `installModalService`: a shared write module has no `ctx`, so its
   * toasts reach the singleton, which drops them headless. Opt-in and module-global too.
   */
  installToastService(): () => void;
  /**
   * Point the MODULE-level `tipsService` at this fake's `tips` array. Same family: `writes/tabs.ts`
   * shows `split-panel` from a write module, which has no `ctx`. Opt-in like its two siblings.
   */
  installTipsService(): () => void;
  reset(): void;
}

const emptyIndex = (): SearchIndex => ({ byDoc: [], tokens: new Map() }) as unknown as SearchIndex;

export function createFakeDeps(): FakeDeps {
  const fake: FakeDeps = {
    deps: {},
    toasts: [],
    logs: [],
    tips: [],
    modals: { opened: [], closed: [], closedAll: 0, stack: [] },
    confirm: { asked: [], answer: true },
    passwordPrompt: { asked: [], answers: [] },
    mutationReview: { shown: [], answers: [], closed: 0 },
    dialog: {
      openedFile: [],
      openedDirectory: 0,
      savedFile: [],
      nextOpenFile: '/tmp/fake-open.json',
      nextOpenDirectory: '/tmp/fake-dir',
      nextSaveFile: '/tmp/fake-save.json',
      folderAccessAsked: [],
      nextFolderAccess: 'granted'
    },
    clipboard: { written: [], failWith: null },
    kv: new Map(),
    editorBuffer: {
      code: new Map(),
      mode: new Map(),
      cleared: [],
      reveals: [],
      revealed: true,
      inserts: [],
      canInsert: false,
      focused: [],
      mountReveals: [],
      sqlOffsets: new Map(),
      sqlListeners: new Map(),
      sqlMarkers: new Map(),
      sqlReveals: [],
      sqlReplaces: [],
      sqlCompletions: new Map(),
      sqlStatements: new Map(),
      sqlStatementListeners: new Map(),
      querySelections: new Map(),
      queryListeners: new Map(),
      selectQuery(tabId, selection) {
        if (selection) fake.editorBuffer.querySelections.set(tabId, selection);
        else fake.editorBuffer.querySelections.delete(tabId);
        for (const listener of fake.editorBuffer.queryListeners.get(tabId) ?? []) {
          listener(selection);
        }
      },
      reportSql(tabId, offsets) {
        fake.editorBuffer.sqlOffsets.set(tabId, offsets);
        for (const listener of fake.editorBuffer.sqlListeners.get(tabId) ?? []) listener(offsets);
      }
    },
    opener: { urls: [], failWith: null },
    updater: {
      checks: 0,
      managedBy: null,
      nextUpdate: null,
      installed: 0,
      relaunched: 0,
      downloadPages: [],
      failWith: null
    },
    platform: {
      reloads: 0,
      relaunches: 0,
      isMac: false,
      windowBounds: [],
      focusedWindows: [],
      zooms: [],
      attention: []
    },
    health: { pings: 0, alive: true },
    searchIndex: emptyIndex(),
    installModalService: () => registerModalService(fake.deps.modals as AppDeps['modals']),
    installToastService: () => registerToastService(fake.deps.toast as AppDeps['toast']),
    installTipsService: () => registerTipsService(fake.deps.tips as AppDeps['tips']),
    reset() {
      fake.toasts.length = 0;
      fake.logs.length = 0;
      fake.tips.length = 0;
      fake.modals.opened.length = 0;
      fake.modals.closed.length = 0;
      fake.modals.closedAll = 0;
      fake.modals.stack.length = 0;
      publishTopModal(null);
      fake.confirm.asked.length = 0;
      fake.confirm.answer = true;
      fake.dialog.openedFile.length = 0;
      fake.dialog.openedDirectory = 0;
      fake.dialog.savedFile.length = 0;
      fake.clipboard.written.length = 0;
      fake.clipboard.failWith = null;
      fake.kv.clear();
      fake.editorBuffer.code.clear();
      fake.editorBuffer.mode.clear();
      fake.editorBuffer.cleared.length = 0;
      fake.editorBuffer.reveals.length = 0;
      fake.editorBuffer.revealed = true;
      fake.editorBuffer.focused.length = 0;
      fake.editorBuffer.mountReveals.length = 0;
      fake.editorBuffer.sqlOffsets.clear();
      fake.editorBuffer.sqlListeners.clear();
      fake.editorBuffer.sqlMarkers.clear();
      fake.editorBuffer.sqlReveals.length = 0;
      fake.editorBuffer.sqlCompletions.clear();
      fake.editorBuffer.sqlStatements.clear();
      fake.editorBuffer.sqlStatementListeners.clear();
      fake.editorBuffer.querySelections.clear();
      fake.editorBuffer.queryListeners.clear();
      fake.opener.urls.length = 0;
      fake.opener.failWith = null;
      fake.updater.checks = 0;
      fake.updater.managedBy = null;
      fake.updater.installed = 0;
      fake.updater.relaunched = 0;
      fake.updater.downloadPages = [];
      fake.updater.failWith = null;
      fake.platform.reloads = 0;
      fake.platform.relaunches = 0;
      fake.platform.windowBounds.length = 0;
      fake.platform.focusedWindows.length = 0;
      fake.platform.zooms.length = 0;
      fake.platform.attention.length = 0;
      fake.health.pings = 0;
      fake.health.alive = true;
    }
  };

  /**
   * The second argument takes a duration OR the options object, exactly as `ToastService` does,
   * so a call passing only `{ detail }` records the same way as one passing a number.
   */
  const record =
    (level: ToastCall['level']) =>
    (
      message: string,
      duration?: number | { source?: 'mcp'; detail?: string },
      opts?: { source?: 'mcp'; detail?: string }
    ) => {
      const options = typeof duration === 'object' ? duration : opts;
      fake.toasts.push({
        level,
        message,
        duration: typeof duration === 'number' ? duration : undefined,
        source: options?.source,
        detail: options?.detail
      });
    };

  /** What the provider's layout effect does: publish the top entry, or `null` for none. */
  const publishTop = () => {
    const top = fake.modals.stack.at(-1) ?? null;
    publishTopModal(top ? { id: top.id, props: top.props } : null);
  };

  fake.deps = {
    toast: {
      success: record('success'),
      error: record('error'),
      info: record('info'),
      warning: record('warning')
    },
    tips: {
      show: ((id: string) => {
        fake.tips.push(id);
      }) as AppDeps['tips']['show'],
      // A headless run has no tip bar: a tip with buttons is refused, as with tips off.
      offer: () => false
    } as AppDeps['tips'],
    log: {
      debug: (message, _context) => fake.logs.push({ level: 'debug', message }),
      info: (message, _context) => fake.logs.push({ level: 'info', message }),
      warn: (message, _context) => fake.logs.push({ level: 'warn', message }),
      error: (message, error, _context) => fake.logs.push({ level: 'error', message, error })
    },
    /**
     * `ModalProvider` in miniature: the provider keeps a stack, renders only its top, and publishes
     * that top into `workspace/modals/modalStack.ts` so the tree can own the modal's controller
     * (`workspace/modals/modalSystem.tsx`). Recording the calls alone would leave every modal controller
     * unreachable.
     *
     * The operations mirror the provider: `openRegistry` pushes, `close` filters that id out (all
     * copies, as `closeModal` does), `closeAll` empties, and each republishes the top.
     *
     * `publishTopModal` is a module signal, so a test file with several live roots gives every one
     * of them a modal member. Dispose roots; `reset()` publishes `null`.
     */
    modals: {
      close: (id) => {
        fake.modals.closed.push(id);
        fake.modals.stack = fake.modals.stack.filter((entry) => entry.id !== id);
        publishTop();
      },
      closeAll: () => {
        fake.modals.closedAll += 1;
        fake.modals.stack.length = 0;
        publishTop();
      },
      openRegistry: ((id: string, props: Record<string, unknown>) => {
        fake.modals.opened.push({ id, props });
        fake.modals.stack.push({ id, props: props ?? {} });
        publishTop();
      }) as AppDeps['modals']['openRegistry']
    },
    confirm: {
      ask: async (options) => {
        fake.confirm.asked.push(options);
        return fake.confirm.answer;
      }
    },
    passwordPrompt: {
      ask: async (options) => {
        fake.passwordPrompt.asked.push(options);
        return fake.passwordPrompt.answers.shift() ?? null;
      }
    },
    mutationReview: {
      show: async (view) => {
        fake.mutationReview.shown.push(view);
        return fake.mutationReview.answers.shift() ?? 'back';
      },
      close: () => {
        fake.mutationReview.closed++;
      }
    },
    dialog: {
      openFile: async (fileType) => {
        fake.dialog.openedFile.push(fileType);
        return fake.dialog.nextOpenFile;
      },
      openDirectory: async () => {
        fake.dialog.openedDirectory += 1;
        return fake.dialog.nextOpenDirectory;
      },
      // The grant methods record the same calls and answer the same paths,
      // each with a grant named after its path.
      openFileGrant: async (fileType) => {
        fake.dialog.openedFile.push(fileType);
        const path = fake.dialog.nextOpenFile;
        return path === null ? null : { path, grant: `grant:${path}` };
      },
      openDirectoryGrant: async () => {
        fake.dialog.openedDirectory += 1;
        const path = fake.dialog.nextOpenDirectory;
        return path === null ? null : { path, grant: `grant:${path}` };
      },
      saveFileGrant: async (fileType, defaultName) => {
        fake.dialog.savedFile.push({ fileType, defaultName });
        const path = fake.dialog.nextSaveFile;
        return path === null ? null : { path, grant: `grant:${path}` };
      },
      folderAccess: async (path) => {
        fake.dialog.folderAccessAsked.push(path);
        return fake.dialog.nextFolderAccess;
      }
    },
    clipboard: {
      writeText: async (text) => {
        if (fake.clipboard.failWith) throw fake.clipboard.failWith;
        fake.clipboard.written.push(text);
      }
    },
    kv: {
      get: (key) => fake.kv.get(key) ?? null,
      set: (key, value) => {
        if (value === null) fake.kv.delete(key);
        else fake.kv.set(key, value);
      }
    },
    editorBuffer: {
      getCode: (tabId) => fake.editorBuffer.code.get(tabId),
      setCode: (tabId, code) => {
        fake.editorBuffer.code.set(tabId, code);
      },
      getMode: (tabId) => fake.editorBuffer.mode.get(tabId) ?? 'code',
      setMode: (tabId, mode) => {
        fake.editorBuffer.mode.set(tabId, mode);
      },
      clear: (tabId) => {
        fake.editorBuffer.code.delete(tabId);
        fake.editorBuffer.mode.delete(tabId);
        fake.editorBuffer.cleared.push(tabId);
      },
      revealMatch: (tabId, needle) => {
        fake.editorBuffer.reveals.push({ tabId, needle });
        return fake.editorBuffer.revealed;
      },
      insertAtCursor: (text) => {
        fake.editorBuffer.inserts.push(text);
        return fake.editorBuffer.canInsert;
      },
      hasInsertTarget: () => fake.editorBuffer.canInsert,
      requestFocus: (tabId) => {
        fake.editorBuffer.focused.push(tabId);
      },
      requestRevealOnMount: (tabId, locate) => {
        fake.editorBuffer.mountReveals.push({ tabId, locate });
      },
      sqlOffsets: (tabId) => fake.editorBuffer.sqlOffsets.get(tabId),
      onSqlOffsets: (tabId, listener) => {
        let set = fake.editorBuffer.sqlListeners.get(tabId);
        if (!set) {
          set = new Set();
          fake.editorBuffer.sqlListeners.set(tabId, set);
        }
        set.add(listener);
        return () => {
          fake.editorBuffer.sqlListeners.get(tabId)?.delete(listener);
        };
      },
      setSqlMarkers: (tabId, markers) => {
        fake.editorBuffer.sqlMarkers.set(tabId, markers);
      },
      revealSqlRange: (tabId, startUtf16, endUtf16) => {
        fake.editorBuffer.sqlReveals.push({ tabId, startUtf16, endUtf16 });
        return fake.editorBuffer.revealed;
      },
      replaceSqlText: (tabId, edits, expected) => {
        const code = fake.editorBuffer.code.get(tabId);
        if (code === undefined) return false;
        if (code.slice(expected.start, expected.start + expected.text.length) !== expected.text) {
          return false;
        }
        fake.editorBuffer.sqlReplaces.push({ tabId, edits });
        let next = code;
        for (const change of [...edits].sort((a, b) => b.start - a.start)) {
          next = next.slice(0, change.start) + change.text + next.slice(change.end);
        }
        fake.editorBuffer.code.set(tabId, next);
        return true;
      },
      setSqlCompletion: (tabId, source) => {
        fake.editorBuffer.sqlCompletions.set(tabId, source);
      },
      setSqlStatements: (tabId, list) => {
        fake.editorBuffer.sqlStatements.set(tabId, list);
        for (const listener of fake.editorBuffer.sqlStatementListeners.get(tabId) ?? []) {
          listener(list);
        }
      },
      sqlStatements: (tabId) => fake.editorBuffer.sqlStatements.get(tabId) ?? null,
      onSqlStatements: (tabId, listener) => {
        let set = fake.editorBuffer.sqlStatementListeners.get(tabId);
        if (!set) {
          set = new Set();
          fake.editorBuffer.sqlStatementListeners.set(tabId, set);
        }
        set.add(listener);
        return () => {
          fake.editorBuffer.sqlStatementListeners.get(tabId)?.delete(listener);
        };
      },
      querySelection: (tabId) => fake.editorBuffer.querySelections.get(tabId),
      onQuerySelection: (tabId, listener) => {
        let set = fake.editorBuffer.queryListeners.get(tabId);
        if (!set) {
          set = new Set();
          fake.editorBuffer.queryListeners.set(tabId, set);
        }
        set.add(listener);
        return () => {
          fake.editorBuffer.queryListeners.get(tabId)?.delete(listener);
        };
      }
    },
    opener: {
      openUrl: async (url) => {
        if (fake.opener.failWith) throw fake.opener.failWith;
        fake.opener.urls.push(url);
      }
    },
    updater: {
      managedBy: async () => fake.updater.managedBy,
      check: async () => {
        fake.updater.checks += 1;
        if (fake.updater.failWith) throw fake.updater.failWith;
        return fake.updater.nextUpdate;
      },
      downloadAndInstall: async () => {
        fake.updater.installed += 1;
        if (fake.updater.failWith) throw fake.updater.failWith;
      },
      openDownloadPage: async (version) => {
        fake.updater.downloadPages.push(version);
      },
      relaunch: async () => {
        fake.updater.relaunched += 1;
      }
    },
    platform: {
      isMac: () => fake.platform.isMac,
      reload: () => {
        fake.platform.reloads += 1;
      },
      relaunch: async () => {
        fake.platform.relaunches += 1;
      },
      setWindowBounds: async (bounds) => {
        fake.platform.windowBounds.push(bounds);
      },
      focusWindow: async (windowId) => {
        fake.platform.focusedWindows.push(windowId);
      },
      requestAttention: async (on) => {
        fake.platform.attention.push(on);
      },
      setZoom: async (level) => {
        fake.platform.zooms.push(level);
      }
    },
    health: {
      ping: async () => {
        fake.health.pings += 1;
        return fake.health.alive;
      },
      // No test root sees the sidecar stop; the controller's own test drives that.
      onServerStopped: () => () => {}
    },
    // The real service spawns a module-shared Web Worker; headless there is none,
    // so hand the index back synchronously. The unsubscribe is a no-op.
    searchWorker: {
      build: (_docs, onReady) => {
        onReady(fake.searchIndex);
        return () => {};
      }
    }
  };

  return fake;
}
