---
section: Agent and tools
---

- The hall briefing an agent reads is derived from the project's live state, never stored as prose in the project [delegated 2026-12-05]. `project.overview` carries `hall: {id, name, starter?}` and nothing for a hall-less project, so its bytes are unchanged; `hall.describe` renders the same text the `caotang://hall` resource will serve, from the hooks, recipes and codex labels the project actually holds, so a hook the writer deleted or switched off can never be described as if it were on. The harness never fetches a definition: the host passes the hall's own name in, which is what keeps an MCP host reading a folder from needing the app's `public/halls/`.
