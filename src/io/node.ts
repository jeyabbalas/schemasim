/** Node-only output helpers. Import from here only in code that runs on Node. */

import { createWriteStream, mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Sink } from './types.js';

/** A sink that writes to a file. */
export interface FileSink extends Sink {
  close(): Promise<void>;
  /**
   * Give the file up: stop writing, release the file handle and remove what was written, for
   * when the table could not be finished and a truncated file would pass for the whole one.
   * Only a file that this sink created or replaced is removed. Never rejects.
   */
  discard(): Promise<void>;
}

/**
 * A sink that writes to a file, creating its parent directories and replacing any existing
 * file. `write` resolves once the stream is ready for more, so awaiting it applies the
 * file system's back-pressure to whatever is producing the bytes. `close` resolves when
 * the file has been closed, and rejects if anything went wrong while writing it.
 */
export function createFileSink(path: string): FileSink {
  mkdirSync(dirname(path), { recursive: true });
  const stream = createWriteStream(path);
  let failure: Error | undefined;
  // Until the file is open nothing of what was there before has been touched.
  let opened = false;
  stream.once('open', () => {
    opened = true;
  });
  // The stream destroys itself after an error; remember it for whoever asks next.
  stream.on('error', (error) => {
    failure ??= error;
  });

  return {
    write(chunk: Uint8Array): void | Promise<void> {
      if (failure) throw failure;
      if (stream.write(chunk)) return;
      return new Promise<void>((resolve, reject) => {
        const settle = (): void => {
          stream.off('drain', settle);
          stream.off('error', settle);
          if (failure) reject(failure);
          else resolve();
        };
        stream.once('drain', settle);
        stream.once('error', settle);
      });
    },
    close(): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        const settle = (): void => {
          if (failure) reject(failure);
          else resolve();
        };
        if (stream.closed) {
          settle();
          return;
        }
        // 'close' follows both a clean finish and an error.
        stream.once('close', settle);
        stream.end();
      });
    },
    async discard(): Promise<void> {
      await new Promise<void>((resolve) => {
        if (stream.closed) {
          resolve();
          return;
        }
        stream.once('close', () => resolve());
        stream.destroy();
      });
      if (opened) await rm(path, { force: true }).catch(() => undefined);
    },
  };
}
