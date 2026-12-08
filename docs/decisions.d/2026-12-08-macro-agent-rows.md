---
section: Agent and tools
---

- A macro the writer has reviewed is callable by the agent as the generated deferred row `macro.<slug>` (#57), resolving D21's deferred half: the review is the pin of the macro's exact bytes, kept per project in the app's runtime store and never in the project, so a shared project carries no trust. Saving or editing a macro approves the pin it leaves; any other change invalidates it. The row is generated live from `macros[]` by the registry itself, so there is still one declaration seam, and its execution is the expansion's plan run through the harness's own machinery — the undo group, the run log and the permission effects are `executePlan`'s by construction. The MCP server lists and runs no macro: it has no review store, and a server-side allow list would be trust the writer never gave. Script macros stay deferred (D21).
