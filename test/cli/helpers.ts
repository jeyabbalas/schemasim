/**
 * Helpers of the command-line tests: run the command in this process with stand-in streams,
 * and lay out schema and specification files in a temporary directory.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { runCli } from '../../src/node.js';

/** The streams the command writes to. */
export type Streams = NonNullable<Parameters<typeof runCli>[1]>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** What a run of the command left behind. */
export interface Outcome {
  /** The exit status the command resolves to. */
  status: number;
  /** Standard output as text. */
  stdout: string;
  /** Standard output as it was written (binary formats). */
  bytes: Uint8Array;
  stderr: string;
}

function join(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Run `schemasim <args>` in this process and collect what it writes. */
export async function cli(...args: string[]): Promise<Outcome> {
  const chunks: Uint8Array[] = [];
  let stderr = '';
  const streams: Streams = {
    stdout: {
      write(chunk) {
        chunks.push(typeof chunk === 'string' ? encoder.encode(chunk) : chunk.slice());
        return true;
      },
    },
    stderr: {
      write(chunk) {
        stderr += chunk;
        return true;
      },
    },
  };
  const status = await runCli(args, streams);
  const bytes = join(chunks);
  return { status, stdout: decoder.decode(bytes), bytes, stderr };
}

/** Write a file (JSON unless text is given), making its directory. Returns the path. */
export function put(path: string, value: unknown): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  return path;
}

/** The long options a help text documents, in the order they appear. */
export function documentedOptions(help: string): string[] {
  const names = new Set<string>();
  for (const line of help.split('\n')) {
    // An option line starts with the option: "  -s, --spec <file>   …" or "      --seed <seed>  …".
    const match = /^\s+(?:-\w, )?--([a-z][a-z-]*)/.exec(line);
    if (match) names.add(match[1]!);
  }
  return [...names];
}
