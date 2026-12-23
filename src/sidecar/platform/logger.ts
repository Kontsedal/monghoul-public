import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import pino from 'pino';
import { LogFile } from './logFile';
import { appPaths, ensureAppDirectories } from './paths';
import { capturedSecretKeyEnv } from './secrets/secretKeyEnv';

// Production only; dev transports flush themselves.
let productionLog: LogFile | null = null;

/**
 * How a value under the key `error` is written. Pino writes an `Error` only under `err`: under any
 * other key it becomes `{}`, and the log loses the message and the stack.
 */
export const LOG_SERIALIZERS = {
  error: (value: unknown): unknown =>
    value instanceof Error ? { ...value, ...serializeError(value) } : value
};

const createLogger = () => {
  /**
   * `silent` (the test suites) skips everything. A blank value means unset, since pino throws on
   * `''` at import and would kill the sidecar.
   */
  const rawLevel = process.env['LOG_LEVEL']?.trim();
  const levelOverride = rawLevel === '' ? undefined : rawLevel;
  if (levelOverride === 'silent') return pino({ level: 'silent' });

  const isDev = process.env.NODE_ENV === 'development' || process.env['TAURI_ENV_DEBUG'] === 'true';
  const logsDir = appPaths.logs;
  const logFile = join(logsDir, 'app.log');

  // Transports resolve modules by name at runtime, which a compiled Bun binary cannot; dev only.
  if (isDev) {
    // A worker inherits the env; this call documents that the root key was already removed.
    capturedSecretKeyEnv();

    const transports: Array<pino.TransportTargetOptions> = [
      {
        target: 'pino-roll',
        level: 'info',
        options: {
          file: logFile,
          frequency: 'daily',
          mkdir: true
        }
      }
    ];

    try {
      require.resolve('pino-pretty');
      transports.push({
        target: 'pino-pretty',
        level: 'debug',
        options: {
          colorize: true,
          translateTime: 'HH:MM:ss.l',
          ignore: 'pid,hostname',
          destination: 2
        }
      });
    } catch {
      transports.push({
        target: 'pino/file',
        level: 'debug',
        options: { destination: 2 }
      });
    }

    return pino(
      {
        level: levelOverride ?? 'debug',
        serializers: LOG_SERIALIZERS,
        base: { pid: process.pid },
        timestamp: pino.stdTimeFunctions.isoTime
      },
      pino.transport({ targets: transports })
    );
  }

  // Production: file and stdout via synchronous multistream, which Tauri shows live.
  ensureAppDirectories();
  mkdirSync(logsDir, { recursive: true });

  productionLog = new LogFile(logFile);

  return pino(
    {
      level: levelOverride ?? 'info',
      serializers: LOG_SERIALIZERS,
      base: { pid: process.pid },
      timestamp: pino.stdTimeFunctions.isoTime
    },
    pino.multistream([
      { level: 'info', stream: productionLog },
      { level: 'info', stream: process.stdout }
    ])
  );
};

export const logger = createLogger();

export const createChildLogger = (context: Record<string, unknown>) => {
  return logger.child(context);
};

// Misses a write in flight; exits use `flushLoggerAndExit`.
export function flushLogger(): void {
  try {
    productionLog?.destination.flushSync();
  } catch {
    // Best-effort flush — ignore errors during shutdown
  }
}

/** How long a logging exit waits for a write in flight before it exits anyway. */
const EXIT_WRITE_TIMEOUT_MS = 1000;

/**
 * Run `done` once SonicBoom's in-flight write lands (`_writing`, then `drain`), or after
 * `timeoutMs`, since `flushSync()` skips the write in flight.
 */
export function afterPendingWrite(
  dest: unknown,
  done: () => void,
  timeoutMs = EXIT_WRITE_TIMEOUT_MS
): void {
  const sonic = dest as { _writing?: unknown; once?: unknown } | null;
  if (sonic?._writing !== true || typeof sonic.once !== 'function') {
    done();
    return;
  }
  let ran = false;
  const finish = () => {
    if (ran) return;
    ran = true;
    clearTimeout(timer);
    done();
  };
  const timer = setTimeout(finish, timeoutMs);
  (sonic.once as (event: string, listener: () => void) => void).call(sonic, 'drain', finish);
}

/** Every logging exit takes this, so the last line reaches `app.log`. */
export function flushLoggerAndExit(code: number): void {
  afterPendingWrite(productionLog?.destination, () => {
    flushLogger();
    process.exit(code);
  });
}

// Helper to safely serialize error objects for logging
export const serializeError = (error: unknown): Record<string, unknown> => {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
      ...(error.cause ? { cause: serializeError(error.cause) } : {})
    };
  }
  return { error: String(error) };
};
