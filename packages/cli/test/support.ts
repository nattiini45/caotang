/** Shared helpers for the CLI's tests: a project folder, a captured process, and a folder's bytes. */

import {
  folderBytes as sdkFolderBytes,
  seedProject as sdkSeedProject,
  tempDir as sdkTempDir,
} from '../../sdk/test/fixture.js';
import type { AgentIo } from '../src/run-agent.js';

export { CHAPTER_ONE, CHAPTER_TWO, FRIEND, LANDING, OPENED, SHOTS_FOLDER, STORM } from '../../sdk/test/fixture.js';

/** Removes a folder the tests made. Retries cover Windows holding a file handle for a moment after close. */
export { removeDir } from '../../sdk/test/fixture.js';

/** A fresh folder under the system temp directory. The caller removes it. */
export function tempDir(label: string): string {
  return sdkTempDir(label, 'cli');
}

/** A project with the three scenes the demo provider's intents name (The Landing, The Storm, The Friend), written by the store. */
export async function seedProject(root: string, shotAction?: string, shotImage?: string): Promise<void> {
  await sdkSeedProject(root, {
    codex: false,
    ...(shotAction === undefined ? {} : { shot: { action: shotAction, ...(shotImage === undefined ? {} : { image: shotImage }) } }),
  });
}

/** Every file under a folder, relative and sorted, with its bytes: the whole observable state of the folder. */
export function folderBytes(root: string, dir = ''): Record<string, string> {
  return sdkFolderBytes(root, 'base64', dir);
}

export interface Captured extends AgentIo {
  /** Everything written to stdout, in order, as the chunks the command wrote. */
  readonly out: string[];
  readonly err: string[];
}

/** An `AgentIo` that records what the command writes, with the environment and stdin a test gives it. */
export function capture(over: { env?: NodeJS.ProcessEnv; stdin?: string; cwd?: string } & Partial<AgentIo> = {}): Captured {
  const out: string[] = [];
  const err: string[] = [];
  const { env, stdin, cwd, ...rest } = over;
  return {
    env: env ?? {},
    cwd: cwd ?? process.cwd(),
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    readStdin: () => Promise.resolve(stdin ?? ''),
    out,
    err,
    ...rest,
  };
}

/** The lines of a stream, each parsed on its own. Throws when the stream does not end with a newline or a line is not JSON. */
export function jsonLines(chunks: readonly string[]): Record<string, unknown>[] {
  const text = chunks.join('');
  if (text !== '' && !text.endsWith('\n')) throw new Error('stdout does not end with a newline');
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}
