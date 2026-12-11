/**
 * The single-writer lock: one live writer per folder, a stale lock taken over, and a
 * lock never removed by a process that does not hold it.
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import * as realFs from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { acquireProjectLock, LOCK_FILE, LOCK_TAKEOVER_FILE, ProjectLockedError } from '../src/folder-api.js';
import type * as lockModule from '../src/lock.js';
import { setupFolder } from './fixture.js';

/**
 * The budget for the race below — explicit and per-test, never `vitest.config.ts`'s default.
 * The fixture is 40 rounds of eight writers taking one stale lock over, so it is 40 × 8 exclusive
 * creates, reads, markers and removals: the contention is the subject matter, not an accident.
 * Measured on one development machine: **315 ms** alone and **4 514 ms** under the full suite's
 * worker pool — within 500 ms of the default, so the default was never a budget for its claim.
 * 30 000 ms clears the recorded figures with headroom and still fails a hang. The sibling takeover
 * race in `packages/mcp-server/test/binary.test.ts` declares 180 000 ms for the same shape.
 */
const RACE_TIMEOUT = 30_000;

type LockModule = Pick<typeof lockModule, 'acquireProjectLock' | 'ProjectLockedError'>;

/** The lock module as the rest of the package imports it, with the real filesystem. */
const REAL: LockModule = { acquireProjectLock, ProjectLockedError };

/**
 * The lock module with a scripted `node:fs/promises` in it. The two reads of the lock in one
 * takeover are the width of one write apart, and a write that fails is a fault of the disk, so
 * neither can be reached from outside the module: the test has to speak for the filesystem.
 */
async function withFs(overrides: Partial<typeof realFs>, run: (lock: typeof lockModule) => Promise<void>): Promise<void> {
  vi.resetModules();
  vi.doMock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof realFs>();
    return { ...actual, ...overrides };
  });
  try {
    await run(await import('../src/lock.js'));
  } finally {
    vi.doUnmock('node:fs/promises');
    vi.resetModules();
  }
}

/** What taking the lock rejected with, or `undefined` when it was taken. */
function rejectionOf(lock: LockModule, root: string): Promise<unknown> {
  return lock.acquireProjectLock(root).then(
    () => undefined,
    (caught: unknown) => caught,
  );
}

/** The refusal of a folder another writer holds, asserted to be one. */
async function refusalOf(lock: LockModule, root: string): Promise<ProjectLockedError> {
  const error = await rejectionOf(lock, root);
  expect(error).toBeInstanceOf(lock.ProjectLockedError);
  return error as ProjectLockedError;
}

/**
 * The environment a spawned child gets: ours, without `NODE_OPTIONS`. The test runner fills that variable with its own preload
 * script, which a child started elsewhere cannot resolve, so the child would die before running anything (#812).
 */
function childEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const { NODE_OPTIONS: _runnerPreload, ...rest } = process.env;
  return { ...rest, ...extra };
}

/** A pid that belonged to a process which has exited. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { env: childEnv() });
  const pid = child.pid;
  await new Promise<void>((done) => child.once('exit', () => done()));
  if (pid === undefined) throw new Error('could not start a child process');
  return pid;
}

/** Clears the lock and the marker, whether or not they are there. */
function clearLock(root: string): void {
  for (const name of [LOCK_FILE, LOCK_TAKEOVER_FILE]) {
    const path = join(root, name);
    if (existsSync(path)) unlinkSync(path);
  }
}

/** Runs a case and clears the lock and the marker after it, however it ended. */
async function thenClear(root: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } finally {
    clearLock(root);
  }
}

/** The body of a lock or a takeover marker, as a writer this test speaks for leaves it. */
function lockBody(pid: number, token: string): string {
  return JSON.stringify({ pid, token, startedAt: new Date().toISOString() });
}

/** The pid the lock file names now. */
function holderPidOf(path: string): number {
  return (JSON.parse(readFileSync(path, 'utf8')) as { pid: number }).pid;
}

/** Sets a file's times to `offsetMs` from now: in the past to look left behind, in the future to look written right now. */
function touch(path: string, offsetMs: number): void {
  const at = new Date(Date.now() + offsetMs);
  utimesSync(path, at, at);
}

/** A stale lock, held by a pid that has exited, and the path of the marker beside it. */
async function staleLock(root: string): Promise<{ readonly lock: string; readonly marker: string; readonly pid: number }> {
  const pid = await deadPid();
  const lock = join(root, LOCK_FILE);
  writeFileSync(lock, lockBody(pid, 'gone'));
  return { lock, marker: join(root, LOCK_TAKEOVER_FILE), pid };
}

/**
 * An exclusive create of `name`, refused with `code` once and then handed to the real
 * filesystem, or on every attempt. Only a `wx` create is intercepted, so the fake models the
 * exclusive create and not every open of that path. `attempts` reads the number of tries, so a
 * test can pin the bound or its absence.
 */
function refusedExclusiveCreate(
  name: string,
  code: string,
  mode: 'once' | 'always',
): { readonly open: typeof realFs.open; readonly attempts: () => number } {
  let attempts = 0;
  return {
    attempts: () => attempts,
    open: (async (target: string, flags: string) => {
      if (String(target) !== name || flags !== 'wx') return realFs.open(target, flags as never);
      attempts += 1;
      if (mode === 'once' && attempts > 1) return realFs.open(target, flags as never);
      throw Object.assign(new Error(`${code}: refused, open '${target}'`), { code });
    }) as unknown as typeof realFs.open,
  };
}

/** A `readFile` that answers the lock at `path` from a script, read by read, and reads every other file from disk. */
function scriptedLockReads(path: string, answer: (read: number) => string): typeof realFs.readFile {
  let reads = 0;
  return (async (target: string, options?: unknown) => {
    if (String(target) !== path) return realFs.readFile(target, options as never);
    reads += 1;
    return answer(reads);
  }) as unknown as typeof realFs.readFile;
}

const CLEAR_ADVICE = /no other Caotang or MCP process is using the folder/;

describe('the project lock', () => {
  const folder = setupFolder('lock', { seed: false, per: 'file' });

  it('is created while held, and removed on release', async () => {
    const path = join(folder.root, LOCK_FILE);
    const lock = await acquireProjectLock(folder.root);
    expect(existsSync(path)).toBe(true);
    expect(holderPidOf(path)).toBe(process.pid);
    await lock.release();
    expect(existsSync(path)).toBe(false);
  });

  it('refuses a second writer while the first is alive, and names the holder', async () => {
    const first = await acquireProjectLock(folder.root);
    try {
      expect((await refusalOf(REAL, folder.root)).holderPid).toBe(process.pid);
    } finally {
      await first.release();
    }
  });

  it('takes over a lock whose holder has exited', async () => {
    const { lock: path } = await staleLock(folder.root);
    const lock = await acquireProjectLock(folder.root);
    expect(holderPidOf(path)).toBe(process.pid);
    await lock.release();
  });

  it('does not remove a lock it no longer holds', async () => {
    const path = join(folder.root, LOCK_FILE);
    const lock = await acquireProjectLock(folder.root);
    writeFileSync(path, lockBody(process.pid, 'someone-else'));
    await lock.release();
    expect(existsSync(path)).toBe(true);
    lock.releaseSync();
    expect(existsSync(path)).toBe(true);
    writeFileSync(path, '');
  });

  it('refuses a lock it cannot read, and says how to clear it, because nothing proves whose it is', async () => {
    const path = join(folder.root, LOCK_FILE);
    writeFileSync(path, '{"pid":');
    await thenClear(folder.root, async () => {
      const error = await refusalOf(REAL, folder.root);
      expect(error.refusal.unreadableLock).toBe(path);
      expect(error.message).toContain(path);
      expect(error.message).toMatch(/delete that file/);
      expect(error.message).toMatch(CLEAR_ADVICE);
      // The lock is left alone: a writer that is writing it right now would lose it.
      expect(existsSync(path)).toBe(true);
    });
  });

  it('refuses a lock it cannot read whatever its age is, so no clock decides it', async () => {
    const path = join(folder.root, LOCK_FILE);
    writeFileSync(path, '{"pid":');
    await thenClear(folder.root, async () => {
      // An old lock whose body is lost, and a lock whose time is in the future because the clock
      // was stepped back. Neither is proof of a dead holder, and neither is taken over.
      for (const offset of [-60_000, 60_000]) {
        touch(path, offset);
        expect((await refusalOf(REAL, folder.root)).refusal.unreadableLock).toBe(path);
      }
      expect(existsSync(path)).toBe(true);
    });
  });

  it('gives a stale lock to exactly one of the writers that race for it', async () => {
    const pid = await deadPid();
    // Every round leaves one lock whose holder is gone, and every caller reaches the
    // takeover at the same moment, which is the window the takeover has to close.
    for (let round = 0; round < 40; round += 1) {
      writeFileSync(join(folder.root, LOCK_FILE), lockBody(pid, `gone-${round}`));
      const outcomes = await Promise.all(
        Array.from({ length: 8 }, () =>
          acquireProjectLock(folder.root).then(
            (lock) => ({ held: lock, refused: undefined }),
            (error: unknown) => ({ held: undefined, refused: error }),
          ),
        ),
      );
      const held = outcomes.flatMap((outcome) => (outcome.held === undefined ? [] : [outcome.held]));
      const refused = outcomes.flatMap((outcome) => (outcome.refused === undefined ? [] : [outcome.refused]));
      expect(held, `round ${round} left ${held.length} writers holding one folder`).toHaveLength(1);
      // Every other writer was refused for the lock, and not for some other failure of the takeover.
      expect(refused).toHaveLength(7);
      expect(refused.every((error) => error instanceof ProjectLockedError)).toBe(true);
      await held[0]?.release();
    }
  }, RACE_TIMEOUT);
});

describe('a lock name that is taken', () => {
  const folder = setupFolder('lock-name-taken', { seed: false, per: 'file' });

  it('refuses the folder for the live holder when the exclusive create finds the name taken', async () => {
    // The create finds a readable lock held by this live process, so the caller re-reads the lock
    // and refuses the folder for its holder rather than take it over or fail with the raw error.
    const lock = join(folder.root, LOCK_FILE);
    writeFileSync(lock, lockBody(process.pid, 'held'));
    const refusal = refusedExclusiveCreate(lock, 'EEXIST', 'always');
    await thenClear(folder.root, async () => {
      await withFs({ open: refusal.open }, async (lockModule) => {
        const error = await refusalOf(lockModule, folder.root);
        expect(error.holderPid).toBe(process.pid);
        expect(error.refusal.takeoverMarker).toBeUndefined();
      });
      // No second create and no takeover, and the live holder's lock was left where it was.
      expect(refusal.attempts()).toBe(1);
      expect(JSON.parse(readFileSync(lock, 'utf8'))).toMatchObject({ pid: process.pid, token: 'held' });
    });
  });

  it('tries the lock again when the name has vanished by the time the lock is re-read', async () => {
    // The holder released between the create and the re-read: there is nothing to refuse or take
    // over, so the caller tries the lock again and takes it.
    const lock = join(folder.root, LOCK_FILE);
    const refusal = refusedExclusiveCreate(lock, 'EEXIST', 'once');
    await thenClear(folder.root, async () => {
      await withFs({ open: refusal.open }, async (lockModule) => {
        const held = await lockModule.acquireProjectLock(folder.root);
        expect(holderPidOf(lock)).toBe(process.pid);
        await held.release();
      });
      expect(refusal.attempts()).toBe(2);
      expect(existsSync(lock)).toBe(false);
    });
  });
});

describe('a name Windows refuses while another writer is deleting it', () => {
  const folder = setupFolder('lock-deleting', { seed: false, per: 'file' });

  it('refuses the folder for the marked takeover, and does not fail with the refusal of the name', async () => {
    // A stale lock, and the marker of a takeover of it that died and left the marker behind. The
    // marker is being removed at that moment: the first create is refused with `EPERM`, and the
    // name is still there when the writer looks again.
    const { lock, marker, pid } = await staleLock(folder.root);
    writeFileSync(marker, lockBody(pid, 'marker'));
    const refusal = refusedExclusiveCreate(marker, 'EPERM', 'once');
    await thenClear(folder.root, async () => {
      await withFs({ open: refusal.open }, async (lockModule) => {
        const error = await refusalOf(lockModule, folder.root);
        expect(error.refusal.takeoverMarker).toBe(marker);
        expect(error.message).toContain(marker);
      });
      // The create was tried once more, and neither file was the loser's to remove.
      expect(refusal.attempts()).toBe(2);
      expect(existsSync(lock)).toBe(true);
      expect(existsSync(marker)).toBe(true);
    });
  });

  it('takes the lock when its own name is refused for a moment while it is being removed', async () => {
    const lock = join(folder.root, LOCK_FILE);
    const refusal = refusedExclusiveCreate(lock, 'EPERM', 'once');
    await thenClear(folder.root, async () => {
      await withFs({ open: refusal.open }, async (lockModule) => {
        const held = await lockModule.acquireProjectLock(folder.root);
        expect(holderPidOf(lock)).toBe(process.pid);
        await held.release();
      });
      expect(refusal.attempts()).toBe(2);
      expect(existsSync(lock)).toBe(false);
    });
  });

  it("reports a refusal that outlasts the tries as the folder's, rather than as lock contention", async () => {
    const refusal = refusedExclusiveCreate(join(folder.root, LOCK_FILE), 'EPERM', 'always');
    await withFs({ open: refusal.open }, async (lockModule) => {
      const error = await rejectionOf(lockModule, folder.root);
      expect(error).not.toBeInstanceOf(lockModule.ProjectLockedError);
      expect((error as NodeJS.ErrnoException).code).toBe('EPERM');
    });
    // The bound is exact — the first try and five retries — because the spec promises six tries in all.
    expect(refusal.attempts()).toBe(6);
  });

  it.each(['EACCES', 'EBUSY', 'ENOSPC'])('does not retry %s, which is not Windows deleting the name', async (code) => {
    const refusal = refusedExclusiveCreate(join(folder.root, LOCK_FILE), code, 'always');
    await withFs({ open: refusal.open }, async (lockModule) => {
      expect(((await rejectionOf(lockModule, folder.root)) as NodeJS.ErrnoException).code).toBe(code);
    });
    expect(refusal.attempts(), `${code} was retried`).toBe(1);
  });
});

describe('a takeover marker left behind by a writer that died', () => {
  const folder = setupFolder('lock-takeover', { seed: false, per: 'file' });

  it('refuses the folder while a takeover is marked, and says which file is in the way and how to clear it', async () => {
    const { marker, pid } = await staleLock(folder.root);
    writeFileSync(marker, lockBody(pid, 'marker'));
    await thenClear(folder.root, async () => {
      const error = await refusalOf(REAL, folder.root);
      expect(error.refusal.takeoverMarker).toBe(marker);
      expect(error.message).toContain(marker);
      expect(error.message).toMatch(/delete that file/);
      expect(error.message).toMatch(CLEAR_ADVICE);
      // The marker in the way is left where it is: it is not the writer's to remove.
      expect(existsSync(marker)).toBe(true);
    });
  });

  it('names the writer that marked a takeover, so the person can tell a live takeover from one that died', async () => {
    const { marker } = await staleLock(folder.root);
    writeFileSync(marker, lockBody(process.pid, 'marker'));
    await thenClear(folder.root, async () => {
      const error = await refusalOf(REAL, folder.root);
      expect(error.refusal.takeoverPid).toBe(process.pid);
      expect(error.message).toContain(`pid ${process.pid}`);
      // The writer that marked it is still running, so the advice is to wait for it; the way out is
      // named as well, because a pid is reused.
      expect(error.message).toMatch(/still running/);
      expect(error.message).toMatch(/wait for it to finish/);
      expect(error.message).toMatch(CLEAR_ADVICE);
      expect(error.message).not.toMatch(/the next writer takes the lock over/);
    });
  });

  it('waits for a takeover whose marker is still being written, and does not tell the person to delete it', async () => {
    // The marker has been created and its body not written yet. It is pinned to a time in the
    // future, so the clock cannot turn it into an orphan however long this test takes.
    const { marker } = await staleLock(folder.root);
    writeFileSync(marker, '');
    touch(marker, 60_000);
    await thenClear(folder.root, async () => {
      const error = await refusalOf(REAL, folder.root);
      expect(error.refusal.takeoverMarker).toBe(marker);
      expect(error.refusal.takeoverPid).toBeUndefined();
      expect(error.message).toMatch(/being marked right now/);
      expect(error.message).not.toMatch(/delete that file/);
    });
  });

  it('names a marker whose body says nothing and that has been there for a while, and says how to clear it', async () => {
    const { marker } = await staleLock(folder.root);
    writeFileSync(marker, '{"pid":');
    touch(marker, -60_000);
    await thenClear(folder.root, async () => {
      const error = await refusalOf(REAL, folder.root);
      expect(error.refusal.takeoverMarker).toBe(marker);
      expect(error.refusal.takeoverPid).toBeUndefined();
      expect(error.message).not.toMatch(/being marked right now/);
      expect(error.message).toMatch(/delete that file/);
      expect(error.message).toMatch(CLEAR_ADVICE);
    });
  });

  it('takes the lock in a folder that holds only a marker, and leaves the marker where it is', async () => {
    const pid = await deadPid();
    const marker = join(folder.root, LOCK_TAKEOVER_FILE);
    writeFileSync(marker, lockBody(pid, 'marker'));
    const lock = await acquireProjectLock(folder.root);
    expect(holderPidOf(join(folder.root, LOCK_FILE))).toBe(process.pid);
    expect(existsSync(marker)).toBe(true);
    await lock.release();
  });

  it('names a marker left beside the lock of a live holder, because a later writer would be refused for it', async () => {
    const pid = await deadPid();
    const marker = join(folder.root, LOCK_TAKEOVER_FILE);
    writeFileSync(marker, lockBody(pid, 'marker'));
    const lock = await acquireProjectLock(folder.root);
    try {
      const error = await refusalOf(REAL, folder.root);
      expect(error.holderPid).toBe(process.pid);
      expect(error.refusal.takeoverMarker).toBe(marker);
      expect(error.message).toContain(marker);
      expect(error.message).toMatch(CLEAR_ADVICE);
    } finally {
      await lock.release();
      clearLock(folder.root);
    }
  });

  it('names a marker it could not read, because a read that failed is not a marker that is gone', async () => {
    // The marker on disk names this live process and is pinned to the future, so a read that went
    // through would say "still running": the unreadable branch is the one that must be reported.
    const { marker } = await staleLock(folder.root);
    writeFileSync(marker, lockBody(process.pid, 'marker'));
    touch(marker, 60_000);
    const readFile = (async (target: string, options?: unknown) => {
      if (String(target).endsWith(LOCK_TAKEOVER_FILE)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return realFs.readFile(target, options as never);
    }) as unknown as typeof realFs.readFile;
    await thenClear(folder.root, async () => {
      await withFs({ readFile }, async (lock) => {
        const error = await refusalOf(lock, folder.root);
        expect(error.refusal.takeoverMarker).toBe(marker);
        expect(error.message).toContain(marker);
        expect(error.refusal.takeoverPid).toBeUndefined();
        expect(error.message).toMatch(/being marked right now/);
        expect(error.message).not.toMatch(/still running/);
      });
    });
  });
});

describe('a takeover that finds a lock another writer is writing', () => {
  const folder = setupFolder('lock-winner', { seed: false, per: 'file' });

  it('leaves the lock of the writer that won alone, and refuses the folder instead', async () => {
    // The first read is the judgment, and sees the stale lock. Every later one is the takeover's
    // re-read, and sees the winner's lock: created, and not yet written.
    const { lock: path } = await staleLock(folder.root);
    const stale = readFileSync(path, 'utf8');
    await withFs({ readFile: scriptedLockReads(path, (read) => (read === 1 ? stale : '')) }, async (lock) => {
      await refusalOf(lock, folder.root);
      expect(existsSync(path)).toBe(true);
    });
  });

  it('does not call a lock unreadable once it can be read, so the refusal does not tell the person to delete it', async () => {
    // The judgment sees the stale lock; the takeover's re-read fails while the winner writes its
    // lock; the read after it sees the winner's lock, whole.
    const { lock: path } = await staleLock(folder.root);
    const stale = readFileSync(path, 'utf8');
    const winner = lockBody(process.pid, 'winner');
    await withFs({ readFile: scriptedLockReads(path, (read) => [stale, ''][read - 1] ?? winner) }, async (lock) => {
      const error = await refusalOf(lock, folder.root);
      expect(error.refusal.unreadableLock).toBeUndefined();
      expect(error.message).not.toMatch(/could not be read/);
      expect(existsSync(path)).toBe(true);
    });
  });

  it('leaves no marker behind when the marker cannot be written, so the folder is not refused for good', async () => {
    const { lock: path, marker } = await staleLock(folder.root);
    let failed = false;
    const open = (async (target: string, flags: string) => {
      const handle: FileHandle = await realFs.open(target, flags as never);
      if (failed || !String(target).endsWith(LOCK_TAKEOVER_FILE)) return handle;
      failed = true;
      // The marker is created and then filled: a write that fails leaves the file behind.
      return {
        writeFile: async () => {
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        },
        close: () => handle.close(),
      } as unknown as FileHandle;
    }) as unknown as typeof realFs.open;
    await withFs({ open }, async (lock) => {
      expect(((await rejectionOf(lock, folder.root)) as Error).message).toContain('ENOSPC');
      // The marker is gone, the stale lock is still there, and the next writer takes the folder over.
      expect(existsSync(marker)).toBe(false);
      expect(existsSync(path)).toBe(true);
      const taken = await lock.acquireProjectLock(folder.root);
      await taken.release();
      expect(existsSync(path)).toBe(false);
    });
  });
});
