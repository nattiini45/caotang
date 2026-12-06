---
section: MCP server and client
---

- The first-load gzip ceiling rises from 1,127,000 to 1,128,000 bytes for the MCP resources and prompts work (#77) on the merge of main `d651b980`: the branch measures 1,127.8 kB gzip, and main without it already measures 1,127.3 kB against the 1,127.0 kB ceiling, because #1068's home-agent session, #1076's input card and the source artifact work landed after the last measurement. Named: the compiled English catalogue's resource-picker, prompt-preview and input-card sentences, which must precede first paint (i18n.md §3.3); the MCP client's resource reading and elicitation answers, which the session wires before the first turn; the composer's `@` rows, which are the composer's own body. The picker panel, the prompt preview card and the input card stay in the lazy agent chunk; nothing here can move without moving the composer or the session bootstrap itself. [delegated 2026-12-06]
