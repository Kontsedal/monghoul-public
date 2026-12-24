// `@renderer/platform/client`, as every other importer spells it. Storybook's mock transport swaps the
// client by redirecting the FILE (`.storybook/main.ts`), so either spelling reaches the mock; a
// swap by import specifier would miss a relative path.
import { trpcClient } from '@renderer/platform/client';

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

interface LogContext {
  [key: string]: unknown;
}

/**
 * No forwarding to the main process under Vitest: `trpcClient` throws `Bridge not initialized`
 * without `initBridge()`, so every logged warning in a test would print twice.
 * `import.meta.env.MODE` is `'test'` only under Vitest (the same seam as
 * `data/queries/defaults.ts`'s `retryDelay`). The console half still logs.
 */
const FORWARD_TO_MAIN = import.meta.env.MODE !== 'test';

class ClientLogger {
  private sendToMain(level: LogLevel, message: string, context?: LogContext): void {
    if (!FORWARD_TO_MAIN) return;
    try {
      const isDev = import.meta.env.DEV;
      if (isDev || level === 'warn' || level === 'error') {
        trpcClient.system.log.mutate({ level, message, context }).catch(() => {
          // Silently fail
        });
      }
    } catch (error) {
      console.error('Failed to send log to main process:', error);
    }
  }

  debug(message: string, context?: LogContext): void {
    const isDev = import.meta.env.DEV;
    if (isDev) {
      console.debug(`[DEBUG] ${message}`, context || '');
    }
    this.sendToMain('debug', message, context);
  }

  info(message: string, context?: LogContext): void {
    console.log(`[INFO] ${message}`, context || '');
    this.sendToMain('info', message, context);
  }

  warn(message: string, context?: LogContext): void {
    console.warn(`[WARN] ${message}`, context || '');
    this.sendToMain('warn', message, context);
  }

  error(message: string, error?: Error | unknown, context?: LogContext): void {
    const errorMessage = error instanceof Error ? error.message : String(error);
    const fullMessage = error ? `${message}: ${errorMessage}` : message;

    console.error(`[ERROR] ${fullMessage}`, context || '', error || '');

    this.sendToMain('error', fullMessage, {
      ...context,
      error:
        error instanceof Error
          ? {
              name: error.name,
              message: error.message,
              stack: error.stack
            }
          : String(error)
    });
  }
}

export const logger = new ClientLogger();
