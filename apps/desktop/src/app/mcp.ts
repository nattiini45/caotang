/**
 * The app's MCP client: one `McpClient` for the session, persisted through the app settings, with the bearer tokens in the
 * provider key vault (extensibility §3.1, §3.6, §8; ui-modules §5.2).
 *
 * What lives here, and why it is not in `@caotang/mcp-client`:
 * - **Persistence.** The client reports every change to the whole slice (`onChange`), and this file writes that slice into the
 *   app settings. The client never touches storage.
 * - **Tokens.** A bearer token is sealed by the same vault that holds provider keys (AES-GCM, provider-gateway §7), under a
 *   reference of its own (`mcp:…`). The settings record names the reference, never the token.
 * - **Imported tool selections.** An import may carry the tools a person kept enabled. The client takes the selection with the
 *   server (`addServer`'s `enabledTools`) and keeps it on the stored record, so a reload before the first connect keeps it, and
 *   the first connect applies it: a tool the selection does not name is disabled from then on. Known limit: the names in a
 *   selection are not checked against the server's tool list until that connect, so a name the server never lists does nothing.
 * - **Dev fixture.** `fixtureWireFactory` answers the servers a development page names in `__caotangMcpFixture`, instead of the
 *   network. The end-to-end suite uses it; the app calls it only in a development build (App.tsx).
 *
 * The parts live in `mcp/`: `types` (the ports, option shapes and bearer reference prefix), `app` (the `McpApp` class)
 * and `fixtures` (the development fixture wire factory). This module re-exports them as one MCP app.
 */

export { BEARER_REF_PREFIX, serverOrigin } from './mcp/types.js';
export type { AddServerInput, AddServerOutcome, ImportOutcome, McpAppOptions, McpKeyPort, McpSettingsPort } from './mcp/types.js';
export { McpApp } from './mcp/app.js';
export { fixtureWireFactory } from './mcp/fixtures.js';
