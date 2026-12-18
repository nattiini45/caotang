/** Tasks that run one after another, in the order they were queued: a project has one writer, and so does its folder. */
export interface SerialQueue {
  /** Runs `task` once every task queued before it has settled. A task that fails does not stop the ones after it. */
  run<T>(task: () => Promise<T>): Promise<T>;
  /** Resolves once every task queued so far has settled. */
  idle(): Promise<void>;
}

export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run(task) {
      const next = tail.then(task);
      tail = next.catch(() => undefined);
      return next;
    },
    idle: () => tail.then(() => undefined),
  };
}
