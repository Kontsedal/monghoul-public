import { trpcClient } from '@renderer/platform/client';
import { dialogService, hasDialogHost } from '@renderer/platform/services/dialogService';

export interface DiagnosticBundle {
  timestamp: string;
  app: string;
  version: string;
  platform: string;
  userAgent: string;
  description?: string;
  error?: {
    name: string;
    message: string;
    stack?: string;
  };
  componentStack?: string;
  connectionCount?: number;
  tabCount?: number;
  serverLogs: { content: string; totalSize: number; readFrom: number } | { error: string };
  recentOperations: Array<Record<string, unknown>> | { error: string };
  logPath?: string;
}

/**
 * Collect a diagnostic bundle: app info, server logs, recent operations, and optional error details.
 */
export async function collectDiagnostics(opts?: {
  description?: string;
  error?: Error | null;
  componentStack?: string | null;
}): Promise<DiagnosticBundle> {
  const bundle: DiagnosticBundle = {
    timestamp: new Date().toISOString(),
    app: 'Monghoul',
    version: '',
    platform: navigator.platform,
    userAgent: navigator.userAgent,
    serverLogs: { error: 'Not fetched' },
    recentOperations: { error: 'Not fetched' }
  };

  if (opts?.description) bundle.description = opts.description;

  // Error info
  if (opts?.error) {
    bundle.error = {
      name: opts.error.name,
      message: opts.error.message,
      stack: opts.error.stack
    };
  }
  if (opts?.componentStack) {
    bundle.componentStack = opts.componentStack;
  }

  // App version
  try {
    bundle.version = await trpcClient.system.getVersion.query();
  } catch {
    bundle.version = 'unknown';
  }

  // Workspace stats
  try {
    const workspace = await trpcClient.workspace.get.query();
    bundle.tabCount = Object.keys(workspace.tabs ?? {}).length;
  } catch {
    // skip
  }

  // Connection count
  try {
    const conns = await trpcClient.providerProfiles.list.query();
    bundle.connectionCount = conns.length;
  } catch {
    // skip
  }

  // Server logs (last 256KB)
  try {
    const serverLogs = await trpcClient.system.getLogs.query({ maxBytes: 262144 });
    bundle.serverLogs = {
      content: serverLogs.content,
      totalSize: serverLogs.totalSize,
      readFrom: serverLogs.readFrom
    };
  } catch {
    bundle.serverLogs = { error: 'Failed to fetch server logs' };
  }

  // Recent operation logs: one page of 50 from the activity list.
  try {
    const page = await trpcClient.operationLogs.listActivities.query({
      filter: { mode: 'all' },
      pageSize: 50
    });
    bundle.recentOperations = page.rows.map((log) => {
      const native =
        log.targetSnapshot.kind === 'saved' && log.targetSnapshot.native?.providerId === 'mongodb'
          ? log.targetSnapshot.native
          : undefined;
      return {
        id: log.logId,
        category: log.category,
        action: log.action,
        state: log.state,
        label: log.targetSnapshot.label ?? null,
        database: native?.database ?? null,
        collection: native?.collection ?? null,
        durationMs: log.durationMs,
        error: log.error?.message ?? null,
        requestPreview: log.requestPreview ?? null,
        startedAt: log.startedAt
      };
    });
  } catch {
    bundle.recentOperations = { error: 'Failed to fetch operation logs' };
  }

  // Log file path
  try {
    const pathInfo = await trpcClient.system.getLogPath.query();
    bundle.logPath = pathInfo.logPath;
  } catch {
    // skip
  }

  return bundle;
}

/**
 * What happened, so a caller can tell a written file from a dismissed dialog. With `void` on both
 * paths, every caller would report success for a save the user cancelled.
 */
export type DiagnosticsDownloadOutcome = 'saved' | 'cancelled';

/**
 * Download a diagnostic bundle as a JSON file.
 * Uses the host's save dialog in Tauri, whose grant the write takes, and
 * falls back to a blob download in a browser.
 *
 * Rejects when the save genuinely fails. Only a renderer with no Tauri host falls through to the
 * blob download: a browser download cannot work in the webview, and retrying a failed dialog or
 * `writeFile` that way would hide the real error.
 */
export async function downloadDiagnostics(
  bundle: DiagnosticBundle,
  prefix = 'monghoul-diagnostics'
): Promise<DiagnosticsDownloadOutcome> {
  const json = JSON.stringify(bundle, null, 2);
  const baseName = `${prefix}-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}`;

  if (hasDialogHost()) {
    const picked = await dialogService.saveFileGrant('json', baseName);
    if (!picked) return 'cancelled';
    // Write via tRPC (server has filesystem access)
    await trpcClient.system.writeFile.mutate({ grant: picked.grant, content: json });
    return 'saved';
  }

  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${baseName}.json`;
  a.click();
  URL.revokeObjectURL(url);
  return 'saved';
}

/**
 * Open the user's email client with a pre-filled report email.
 */
export function openReportEmail(description?: string) {
  const subject = encodeURIComponent('Monghoul Issue Report');
  const body = encodeURIComponent(
    [
      description || 'Please describe the issue:',
      '',
      '---',
      'Please attach the downloaded diagnostics JSON file to this email.'
    ].join('\n')
  );
  window.open(`mailto:kontsedalbohdan@gmail.com?subject=${subject}&body=${body}`, '_blank');
}
