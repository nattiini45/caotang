import { ipcMain, type IpcMainInvokeEvent } from 'electron';

/** What a channel set is registered on: the running app's `ipcMain`, or a spec's own, so its handlers are testable without Electron. */
export type IpcHost = Pick<typeof ipcMain, 'handle'>;

/** The answer a channel gives whatever went wrong: its value, or the reason it was refused. */
export type Reply<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

/**
 * Whether an IPC call came from the studio's own top frame at the shell's entry URL (desktop.md §Runtime and trust boundary).
 * Every handler in this shell asks this first — the folder calls, the provider port, the vault and the OS integration — because
 * the preload exists in every frame the page can make, and a frame that is not the studio, a nested one or a document a link put
 * there, is answered as a refusal and never runs anything.
 */
export function fromStudioFrame(event: IpcMainInvokeEvent, entryUrl: string): boolean {
  const frame = event.senderFrame;
  return frame !== null && frame.parent === null && frame.url === entryUrl;
}

/** The one way this shell registers an invoke channel: a caller `allowed` refuses gets `refused`, and `run` never sees it. */
export function handleGuarded<T>(
  channel: string,
  allowed: (event: IpcMainInvokeEvent) => boolean,
  refused: T,
  run: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>,
  ipc: IpcHost = ipcMain,
): void {
  ipc.handle(channel, async (event, ...args: unknown[]): Promise<T> => allowed(event) ? run(event, ...args) : refused);
}

/**
 * Runs `run` and answers its value, or the refusal `errorOf` names for what it threw: a page that cannot be served gets a value it can
 * show, and an internal failure never becomes an unhandled rejection in the renderer.
 */
export function settle<T, E>(run: () => T | Promise<T>, errorOf: (error: unknown) => E): Promise<Reply<T, E>> {
  return Promise.resolve()
    .then(run)
    .then((value): Reply<T, E> => ({ ok: true, value }), (error: unknown): Reply<T, E> => ({ ok: false, error: errorOf(error) }));
}
/**
 * A channel set whose every handler asks `fromStudioFrame` first and gives a refused caller the set's own `refused` answer.
 * OS and account handlers use it directly; a settled reply set below wraps it.
 */
export function studioChannels(
  prefix: string,
  entryUrl: string,
  ipc: IpcHost = ipcMain,
): <T>(name: string, refused: T, run: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>) => void {
  return <T,>(name: string, refused: T, run: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>): void => {
    handleGuarded(`${prefix}:${name}`, (event) => fromStudioFrame(event, entryUrl), refused, run, ipc);
  };
}

/**
 * The one way a settled reply channel set registers its handlers: `<prefix>:<name>` answers only the studio's own top frame,
 * a refused caller gets `{ ok: false, error: 'invalid' }` and never reaches `run`, and a failure in `run` becomes `errorOf`'s
 * reason. Folder, vault and provider channels share this shape.
 */
export function settledChannels<E extends string>(
  prefix: string,
  entryUrl: string,
  errorOf: (error: unknown) => E,
  ipc: IpcHost = ipcMain,
): <T>(name: string, run: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>) => void {
  return <T,>(name: string, run: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>): void => {
    const refused: Reply<T, E> = { ok: false, error: 'invalid' as E };
    handleGuarded<Reply<T, E>>(`${prefix}:${name}`, (event) => fromStudioFrame(event, entryUrl), refused, (event, ...args) => settle(() => run(event, ...args), errorOf), ipc);
  };
}
