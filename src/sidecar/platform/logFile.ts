import { openSync, renameSync, statSync } from 'node:fs';
import pino from 'pino';

/** `app.log` keeps this much, and the file before it as much again. */
const MAX_LOG_BYTES = 10 * 1024 * 1024;

type FileDestination = ReturnType<typeof pino.destination>;

/** The file the full log becomes: `app.log.1` beside `app.log`. */
export const previousLogOf = (path: string) => `${path}.1`;

const sizeOf = (path: string): number => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

/**
 * A log file that does not grow past `maxBytes`. The full file takes the place of the previous one,
 * and a new file starts.
 *
 * Each file is opened synchronously and handed over as a descriptor. With `dest`, SonicBoom opens
 * async, and an early exit throws `sonic boom is not ready yet` over the real failure.
 */
export class LogFile {
  private readonly path: string;
  private readonly maxBytes: number;
  private bytes: number;
  /** The open file, which the exit path flushes. */
  destination: FileDestination;

  constructor(path: string, maxBytes: number = MAX_LOG_BYTES) {
    this.path = path;
    this.maxBytes = maxBytes;
    this.bytes = sizeOf(path);
    if (this.bytes >= maxBytes) this.keepAsPrevious();
    this.destination = this.open();
  }

  /** The stream pino writes to. */
  write(line: string): void {
    if (this.bytes >= this.maxBytes && this.keepAsPrevious()) {
      const full = this.destination;
      this.destination = this.open();
      // Writes what it still holds to the renamed file, then closes it.
      full.end();
    }
    this.bytes += Buffer.byteLength(line);
    this.destination.write(line);
  }

  private open(): FileDestination {
    return pino.destination({ fd: openSync(this.path, 'a'), sync: false });
  }

  /** False when the file cannot be renamed: it then takes another `maxBytes` before the next try. */
  private keepAsPrevious(): boolean {
    this.bytes = 0;
    try {
      renameSync(this.path, previousLogOf(this.path));
      return true;
    } catch {
      return false;
    }
  }
}
