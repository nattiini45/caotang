/** A lazy load (a separate download, and what is made from it) that runs once per success: a load that failed is forgotten, so the next call asks again. */
export interface RetryingImport<T> {
  (): Promise<T>;
  /** The load in flight or done, or `null` when none has started or the last one failed. Starts nothing. */
  readonly started: () => Promise<T> | null;
}

export function retryingImport<T>(load: () => Promise<T>): RetryingImport<T> {
  let loading: Promise<T> | null = null;
  const get = (): Promise<T> => {
    loading ??= load().catch((error: unknown) => {
      loading = null;
      throw error;
    });
    return loading;
  };
  return Object.assign(get, { started: () => loading });
}
