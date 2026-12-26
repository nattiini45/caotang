---
section: Extensibility
---

- The stdio MCP client (#145) is built in Caotang for desktop as the security rule already set requires: `McpServerConfig.transport` is `'http' | 'stdio'` with `command`, `args`, `env` and `cwd` for stdio; configs are created only in the desktop UI's Settings › MCP & tools; the desktop main process spawns the program with the MCP SDK's `StdioClientTransport` only for a command, arguments, environment and working folder the writer allowed in a native dialog in that run; the child is killed on Disconnect, Remove and app quit, and a crash is reported on the card with its process status shown; the browser build refuses stdio with a clear message; imported lists refuse `transport`, `command`, `args`, `env` and `cwd` by name and an export leaves stdio servers out; the renderer's wire reads and writes JSON-RPC over the bridge so pins, review, trust, approval cards, egress (none for stdio) and image staging stay the same paths. [delegated 2026-12-26]
