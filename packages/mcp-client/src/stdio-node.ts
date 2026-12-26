/**
 * The MCP SDK's stdio transport, for the desktop shell's main process only — [desktop.md §Local tool servers (stdio MCP)]
 * (../../../docs/architecture/desktop.md). It reaches the SDK through this package's declared dependency, so the shell never
 * imports into another package's `node_modules`. The browser build never loads this subpath.
 */
export { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
