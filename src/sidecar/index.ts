// Must run before anything imports `mongodb`/`bson` (see bunV8Shim.ts).
import './bunV8Shim';
import { isMainThread, workerData } from 'node:worker_threads';
import { reportStartupFailed } from './platform/hostLines';

if (process.env['MONGHOUL_SQLITE_HOST'] === '1') {
  // A SQLite host process: one file, requests over IPC, no app.
  await import('./providers/sqlite/host/sqliteHostMain');
} else if (!isMainThread && workerData?.kind === 'mongo-script') {
  // A MongoDB script's worker: one script, no driver, no store
  // (`providers/mongodb/script/worker/scriptHost.ts`).
  await import('./providers/mongodb/script/worker/scriptWorkerMain');
} else if (!isMainThread) {
  // Worker mode: the entry checks the payload, a missing `workerType` included, and runs only the
  // requested worker.
  await import('./workerEntry');
} else {
  // App mode — start the HTTP server (sidecar for Tauri)
  try {
    await import('./app');
  } catch (error) {
    // Logger may not be initialized yet — write to stderr for Tauri to capture
    console.error('Fatal: failed to start app', error);
    // The app module did not load, so `startApplication().catch` never ran: tell the host here.
    reportStartupFailed(error, process.env['MONGHOUL_DATA_DIR'] ?? null);
    process.exit(1);
  }
}
