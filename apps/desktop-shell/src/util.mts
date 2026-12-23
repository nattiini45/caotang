/** The main process's small shared helpers. No Electron here, so the modules a unit suite loads in plain Node can use them. */

/** The `code` a Node error carries (`ENOENT`, `EPERM`, …), or `undefined`. */
export function errorCode(error: unknown): unknown {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined;
}

/** Waits for `work` and answers `null`: the value a channel gives for a call that only acts. */
export async function nothing(work: Promise<unknown>): Promise<null> {
  await work;
  return null;
}

/** One operation at a time, in the order they were asked for: each starts once the one before has settled, whichever way it settled. */
export function serialQueue(): <T>(run: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (run) => {
    const next = tail.then(run, run);
    tail = next.then(() => undefined, () => undefined);
    return next;
  };
}
