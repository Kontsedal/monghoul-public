/**
 * The sidecar's side of one SQLite host process. `start` runs the
 * sidecar's own binary with `MONGHOUL_SQLITE_HOST=1` and an IPC channel; `request` sends one
 * request and answers the host's value, or throws `SqliteHostFailure` with SQLite's code and
 * message; `kill` ends the process at once, which is how a statement is stopped. When the
 * process ends, every request still waiting throws `SqliteHostEnded`. One request runs at a time,
 * so a second `request` waits for the first.
 */
import {
  SQLITE_HOST_ENV,
  type SqliteHostAnswer,
  type SqliteHostRequestBody,
  sqliteHostAnswerSchema
} from './sqliteHostProtocol';

/** SQLite or the host refused a request: the code (`SQLITE_BUSY`, `FILE_MISSING`) and text. */
export class SqliteHostFailure extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'SqliteHostFailure';
  }
}

/** The host process ended before it answered: killed by Stop or the deadline, or crashed. */
export class SqliteHostEnded extends Error {
  readonly killed: boolean;
  constructor(killed: boolean) {
    super(killed ? 'The SQLite statement was stopped.' : 'The SQLite host process ended.');
    this.killed = killed;
    this.name = 'SqliteHostEnded';
  }
}

/**
 * The command that starts the host: the compiled binary alone, or Bun with the source entry in
 * development, where the entry is a `.ts` file. Pure.
 */
export function sqliteHostCommand(entry: string, execPath: string): string[] {
  return /\.[cm]?[jt]s$/.test(entry) ? [execPath, entry] : [execPath];
}

interface Waiting {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export class SqliteHostProcess {
  private readonly waiting = new Map<number, Waiting>();
  private nextId = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private killedByUs = false;
  private endedAt: SqliteHostEnded | null = null;
  readonly ended: Promise<void>;
  private readonly child: ReturnType<typeof Bun.spawn>;

  private constructor(command: string[]) {
    this.child = Bun.spawn(command, {
      env: { ...process.env, [SQLITE_HOST_ENV]: '1' },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'inherit',
      ipc: (message) => this.onAnswer(message)
    });
    this.ended = this.child.exited.then(() => {
      this.endedAt = new SqliteHostEnded(this.killedByUs);
      for (const waiting of this.waiting.values()) waiting.reject(this.endedAt);
      this.waiting.clear();
    });
  }

  /** Starts a host from the sidecar's entry (`Bun.main` in the app, the source entry in tests). */
  static start(entry: string, execPath = process.execPath): SqliteHostProcess {
    return new SqliteHostProcess(sqliteHostCommand(entry, execPath));
  }

  /** Whether the process has ended. */
  get alive(): boolean {
    return this.endedAt === null;
  }

  /** Sends one request after the ones before it, and answers its value. */
  request<T>(body: SqliteHostRequestBody): Promise<T> {
    const next = this.queue.then(() => this.send<T>(body));
    // The next request waits for this one to settle, whether it answers or throws.
    this.queue = next.catch(() => undefined);
    return next;
  }

  private send<T>(body: SqliteHostRequestBody): Promise<T> {
    if (this.endedAt) return Promise.reject(this.endedAt);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: (value) => resolve(value as T), reject });
      this.child.send({ ...body, id });
    });
  }

  private onAnswer(raw: unknown): void {
    const parsed = sqliteHostAnswerSchema.safeParse(raw);
    if (!parsed.success) return;
    const answer: SqliteHostAnswer = parsed.data;
    const waiting = this.waiting.get(answer.id);
    if (!waiting) return;
    this.waiting.delete(answer.id);
    if (answer.ok) waiting.resolve(answer.value);
    else waiting.reject(new SqliteHostFailure(answer.error.code, answer.error.message));
  }

  /** Ends the process at once; a statement in it stops, and SQLite rolls its transaction back. */
  kill(): void {
    if (this.endedAt) return;
    this.killedByUs = true;
    this.child.kill('SIGKILL');
  }
}
