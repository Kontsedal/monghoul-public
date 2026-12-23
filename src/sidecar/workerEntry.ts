import { parentPort, workerData } from 'node:worker_threads';
import { run as runCopyCollection } from './dataTransfer/workers/copyCollection';
import { run as runExportCollection } from './dataTransfer/workers/exportCollection';
import { run as runGenerateData } from './dataTransfer/workers/generateData';
import { run as runImportCollection } from './dataTransfer/workers/importCollection';
import { runWorker } from './dataTransfer/workers/workerDispatch';

// The payload is checked before any runner starts, and every failure is a typed `error` message.
const code = await runWorker(
  workerData,
  {
    exportCollection: runExportCollection,
    importCollection: runImportCollection,
    generateData: runGenerateData,
    copyCollection: runCopyCollection
  },
  (message) => parentPort?.postMessage(message)
);
if (code !== 0) process.exit(code);
