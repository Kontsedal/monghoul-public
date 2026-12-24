/** The Logs window's read of the app log: one slice, counted back from the end of the file. */
export interface LogTail {
  content: string;
  /** The file's size in bytes, 0 for a missing or empty file. */
  totalSize: number;
  /** Where the slice starts in the file. */
  readFrom: number;
}

/**
 * At most `maxBytes` that end `offset` bytes before the end of `path`. A missing file and an
 * offset past the start answer an empty slice, never a throw.
 */
export async function readLogTail(
  path: string,
  maxBytes: number,
  offset: number
): Promise<LogTail> {
  try {
    const file = Bun.file(path);
    const size = file.size;
    if (size === 0) return { content: '', totalSize: 0, readFrom: 0 };
    const readEnd = Math.max(0, size - offset);
    const readStart = Math.max(0, readEnd - maxBytes);
    if (readEnd <= readStart) return { content: '', totalSize: size, readFrom: size };
    const content = await file.slice(readStart, readEnd).text();
    return { content, totalSize: size, readFrom: readStart };
  } catch {
    return { content: '', totalSize: 0, readFrom: 0 };
  }
}
