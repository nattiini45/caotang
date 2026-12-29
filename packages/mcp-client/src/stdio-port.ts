/**
 * The stdio port — [extensibility.md §3.2, §4 rule 6](../../../docs/architecture/extensibility.md).
 *
 * A local-process (stdio) server is spawned by native code in Caotang for desktop, never by the page: the browser
 * build has no port and refuses a stdio server with {@link STDIO_DESKTOP_ONLY}. The page's wire talks to the port;
 * the port returns a channel of raw JSON-RPC messages the MCP SDK reads like any transport's. Approval in the
 * native dialog and the process's life belong to the desktop shell, which enforces them before a program starts.
 */

/** Said wherever a stdio server is asked for where no local process can be started. */
export const STDIO_DESKTOP_ONLY =
  'Local-process (stdio) MCP servers are available only in Caotang for desktop — a browser tab cannot start a program on your computer.';

/** What the desktop host is asked to start: one server's program, arguments, environment and working folder. */
export interface StdioConnectSpec {
  readonly serverKey: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd?: string;
}

/** Why the host stopped the process: the child exited or failed, with one sentence when it has one. */
export interface StdioCloseInfo {
  readonly detail?: string;
}

/** One running local server, as the page's wire talks to it. Messages are JSON-RPC values, already parsed. */
export interface StdioChannel {
  /** The child's process id once it is running, when the host knows it. */
  readonly pid?: number;
  send(message: unknown): Promise<void>;
  close(): Promise<void>;
  onMessage(listener: (message: unknown) => void): () => void;
  onClose(listener: (info: StdioCloseInfo) => void): () => void;
}

/** The host's stdio port: the native approval dialog and the process that runs an approved command. */
export interface StdioHost {
  /** Asks the writer, in a native dialog, whether this exact command may run. False when the writer cancels. */
  approve(spec: StdioConnectSpec): Promise<boolean>;
  /** Starts the command if it was approved, and answers the message channel of the running process. */
  connect(spec: StdioConnectSpec): Promise<StdioChannel>;
  /** Forgets the saved approval for one server, so it must be allowed again: called when the server is removed. */
  revoke?(serverKey: string): Promise<void>;
}
