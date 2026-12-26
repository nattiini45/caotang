/**
 * Types for `@caotang/mcp-client/stdio-node`, the Node-only subpath the main process imports for the MCP SDK's stdio
 * transport (desktop.md §Local tool servers (stdio MCP)). The runtime module is `packages/mcp-client/src/stdio-node.ts`,
 * which resolves the SDK through mcp-client's own declared dependency.
 */
declare module '@caotang/mcp-client/stdio-node' {
  type Sdk = typeof import('../../../packages/mcp-client/node_modules/@modelcontextprotocol/client/dist/stdio.js');
  export const StdioClientTransport: Sdk['StdioClientTransport'];
  export type StdioClientTransport = InstanceType<Sdk['StdioClientTransport']>;
  export const getDefaultEnvironment: Sdk['getDefaultEnvironment'];
}
