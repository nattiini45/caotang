/**
 * What the page may ask of a local-process (stdio) MCP server — [extensibility.md §3.2, §4 rule 6](../../../docs/architecture/extensibility.md),
 * [desktop.md §Local tool servers (stdio MCP)](../../../docs/architecture/desktop.md).
 *
 * The page never starts a program. The main process asks the writer in a native dialog before a command is allowed, and starts
 * only a command it approved in this session; the page sends and receives JSON-RPC messages over the channel the main process
 * gives back, and tells the main process when the server is no longer in use. Environment values stay between the two native
 * sides: the page supplies them from app settings, and the bridge never prints them.
 */

/** Why a stdio call did not happen. */
export type StdioError = 'invalid' | 'unapproved' | 'spawn-failed' | 'not-running' | 'save-failed';

export type StdioReply<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: StdioError; readonly detail?: string };

/** One command the writer is asked to allow: the executable, its arguments, added environment and working folder. */
export interface StdioLaunchSpec {
  readonly serverKey: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd?: string;
  /** The page document that asked for this start; a connect outliving its document is refused or stopped. */
  readonly documentId?: string;
}

export type StdioProcessState = 'stopped' | 'running' | 'failed';

/** One local process as the writer's card shows it. */
export interface StdioProcessStatus {
  readonly serverKey: string;
  readonly state: StdioProcessState;
  /** Identifies this start of this server: channel calls, stale cleanups and events match it, never a replacement. */
  readonly connectionId?: string;
  /** The child's process id while it runs. */
  readonly pid?: number;
  /** One sentence from the child's own error output or the shell, when it failed or stopped. */
  readonly detail?: string;
}

/** One JSON-RPC message from the running program, already parsed, for the connection that produced it. */
export interface StdioMessage {
  readonly serverKey: string;
  readonly connectionId?: string;
  readonly message: unknown;
}

/** The `stdio` namespace the preload exposes. */
export interface NativeStdioBridge {
  /** Asks the writer, in a native dialog, whether this exact command may run. */
  approve(spec: StdioLaunchSpec): Promise<StdioReply<{ readonly approved: boolean }>>;
  /** Starts an approved command, and answers its running status with its process id. */
  connect(spec: StdioLaunchSpec): Promise<StdioReply<StdioProcessStatus>>;
  /**
   * Binds local processes to this page document: a previous document is invalidated, its pending starts are refused
   * at their next step, and its running children are ended before this call answers.
   */
  claim(documentId: string): Promise<StdioReply<null>>;
  /** Sends one JSON-RPC message to the child's standard input, only while that connection is still the running one. */
  send(serverKey: string, message: unknown, connectionId?: string): Promise<StdioReply<null>>;
  /** Ends the connection and kills the child process; with a connection id, only if that start is still the running one. */
  close(serverKey: string, connectionId?: string): Promise<StdioReply<null>>;
  /** Forgets the saved approval for one server, so it must be allowed in the dialog again: called when it is removed. */
  revoke(serverKey: string): Promise<StdioReply<null>>;
  status(): Promise<StdioReply<readonly StdioProcessStatus[]>>;
  onMessage(listener: (message: StdioMessage) => void): () => void;
  onStatus(listener: (status: StdioProcessStatus) => void): () => void;
}
