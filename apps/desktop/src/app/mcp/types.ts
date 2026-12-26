/**
 * The ports and record shapes the app's MCP client reads and writes (extensibility §3.1, §3.6, §8; ui-modules §5.2): the
 * bearer reference prefix, the address a server's token binds to, the settings and key ports the client is given, and the
 * form and import outcomes. Part of the app's MCP client (mcp.ts); the class lives in app.ts and the development fixture
 * wire factory in fixtures.ts.
 */
import type { ElicitationAnswer, ElicitationAsk, ImportRefusal, McpServerConfig, McpSettings, StdioHost, WireFactory } from '@caotang/mcp-client';

/** The reference prefix a bearer token is stored under in the key vault. The vault binds it as additional data. */
export const BEARER_REF_PREFIX = 'mcp:';

/** What the MCP app needs from the settings store: the slice as it stands, and a write of the whole slice. */
export interface McpSettingsPort {
  current(): McpSettings;
  update(patch: { readonly mcp: McpSettings }, options?: { readonly publishAfterSave?: boolean }): Promise<string | null>;
}

/**
 * The address a server's own URL names: where its bearer token may be sent, and nothing else. A URL that does not parse names
 * an address nothing reaches, so the token it would bind is denied rather than sent anywhere.
 */
export function serverOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'https://invalid.invalid';
  }
}

/** The part of the key store the MCP client uses: a token is put, read, checked and removed under its reference. */
export interface McpKeyPort {
  /** Stores a server's token for that server's own origin: a host that keeps its own keys records the pairing (#864). */
  put(ref: string, token: string, origin: string): Promise<void>;
  reveal(ref: string): Promise<string | undefined>;
  has(ref: string): Promise<boolean>;
  remove(ref: string): Promise<void>;
  /**
   * Puts back the token a failed replacement overwrote, where the store can. A store that keeps the token itself answers
   * `reveal` with a handle instead of the token, so re-putting what `reveal` gave would store the handle: the undo is the
   * store's to do.
   */
  restore?(ref: string): Promise<void>;
}

export interface McpAppOptions {
  readonly settings: McpSettingsPort;
  readonly keys: McpKeyPort;
  /** The transport. Absent in a shipped build, where the SDK's Streamable HTTP wire is used. */
  readonly wire?: WireFactory;
  /**
   * The fetch the default transport uses, when the host makes the call itself: the desktop app's port. The token it carries is a
   * handle the host swaps for the one in its keychain, so the page never holds a server's bearer token.
   */
  readonly fetch?: (url: string | URL, init?: RequestInit) => Promise<Response>;
  /** How a failed call is classified. A host that makes the call has no CORS, so a failure there is a network failure. */
  readonly probe?: (url: string) => Promise<boolean>;
  /**
   * The app's input card for a server's mid-call question (elicitation). Absent — as in the headless CLI — the client
   * declares no elicitation capability, so a server never asks, and a question is never auto-answered.
   */
  readonly elicit?: (ask: ElicitationAsk, signal: AbortSignal) => Promise<ElicitationAnswer>;
  /** The desktop shell's stdio port. Absent in a browser build, where a local-process server is refused. */
  readonly stdio?: StdioHost;
}

/**
 * What the add form may ask for: a remote server (a name, a URL, and either no credentials or a token the form holds
 * for one moment), or a local-process server of the desktop app (a name, command, arguments, environment and folder).
 */
export type AddServerInput =
  | { readonly name: string; readonly transport?: 'http'; readonly url: string; readonly token?: string; readonly enabled?: boolean }
  | {
      readonly name: string;
      readonly transport: 'stdio';
      readonly command: string;
      readonly args?: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
      readonly cwd?: string;
      readonly enabled?: boolean;
    };

export type AddServerOutcome = { readonly ok: true; readonly server: McpServerConfig } | { readonly ok: false; readonly message: string };

export interface ImportOutcome {
  readonly added: readonly string[];
  readonly refused: readonly ImportRefusal[];
}
