---
section: Agent and tools
---

- An app's Settings allow rule may carry a folder scope, `{ subtree: nodeId }` on a binder node of one project (#520). Scoped allows are machine-local and per project: they are kept in the app's own storage keyed by the project, never written into a project file, a bundle or an export, and a copy or import never inherits them — an incoming project whose id already has scoped rules on the machine is re-keyed on open as if it were a collision. A scoped allow approves a call only when every write the call makes is inside the scope: a mixed call is not approved by it, a call whose nodes are unknown is not approved by it, and reads never need covering. Deny and ask rules are unchanged and stay tool-level in app storage.
