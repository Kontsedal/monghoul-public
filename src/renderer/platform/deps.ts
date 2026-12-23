/**
 * `ctx.deps`, typed once by module augmentation: controllers never import a React hook, so a plain
 * fake tests them. Each React provider still owns its state.
 */

import type { trpcClient } from '@renderer/platform/client';
import type { CommandPort } from '@renderer/workspace/providers/commandPort';
import type { AppEvents } from './events';
import type {
  ConfirmService,
  DrawerService,
  FeatureVisibilityService,
  KeybindingsService,
  ModalService,
  PasswordPromptService,
  ThemeService,
  TipsService,
  ToastService
} from './services';
import type { MutationReviewService } from './services/mutationReview';
import type { PendingWritesService } from './services/pendingWrites';
import type {
  ClipboardService,
  DiagnosticsService,
  DialogService,
  EditorBufferService,
  FormatterService,
  HealthService,
  KeyValueService,
  OpenerService,
  PlatformService,
  SearchWorkerService,
  UpdaterService
} from './services/platform';

export type TrpcClient = typeof trpcClient;

/** Minimal logging surface controllers may use. Backed by `utils/logger`. */
export interface LogService {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, error?: unknown, context?: Record<string, unknown>): void;
}

/**
 * A `type`, not an `interface`: only a type alias meets `createRoot`'s index-signature constraint.
 */
export type AppDeps = {
  /** Vanilla tRPC client — full `AppRouter` inference, no React required. */
  trpc: TrpcClient;
  /** Typed app-wide event bus. */
  events: AppEvents;
  /** Imperative UI services, published by `ServiceBridge`. */
  toast: ToastService;
  modals: ModalService;
  /** Ask before something destructive. Resolves `false` if its bridge is not up. */
  confirm: ConfirmService;
  /** Resolves `null` when the bridge is down, stopping a retry loop. */
  passwordPrompt: PasswordPromptService;
  /** Resolves `back` when the bridge is down, so nothing applies unreviewed. */
  mutationReview: MutationReviewService;
  /** Fire-and-forget: `TipProvider` owns every gate. */
  tips: TipsService;
  /** `overrides()` is live; writes are commands. */
  keybindings: KeybindingsService;
  /** `isOpen()` is live; `DrawerProvider` owns the stack. */
  drawer: DrawerService;
  /** `isVisible()` is live, so read it in a `computed`. */
  features: FeatureVisibilityService;
  /** Reads are live, so read them in a `computed`; `ThemeProvider` owns the queries and writes. */
  theme: ThemeService;
  /** Platform services, live from construction (`services/platform.ts`). */
  diagnostics: DiagnosticsService;
  clipboard: ClipboardService;
  dialog: DialogService;
  formatter: FormatterService;
  /** Hand a URL to the OS browser, with a `window.open` fallback. */
  opener: OpenerService;
  /** Check for, install and relaunch into an app update. */
  updater: UpdaterService;
  /** Host facts, plus the webview reload a controller must not run itself. */
  platform: PlatformService;
  /** The uncontrolled Monaco buffer, not reactive. */
  editorBuffer: EditorBufferService;
  /** `localStorage` preferences; failures are swallowed. */
  kv: KeyValueService;
  /** The shared search-index worker; never throws. */
  searchWorker: SearchWorkerService;
  /** An uncached liveness probe. */
  health: HealthService;
  log: LogService;
  /** Debounced writes register a flush here, since closing a window does not unmount React. */
  pendingWrites: PendingWritesService;
  /** The window's save lanes (`providers/commandPort.ts`). */
  commands: CommandPort;
  /** Injectable clock so time-dependent controllers are testable. */
  now: () => number;
  /** The detached window's tab from the URL hash, or `null` in the main window. */
  detachedTabId: string | null;
};

declare module '@kontsedal/olas-core' {
  interface AmbientDeps extends AppDeps {}
}
