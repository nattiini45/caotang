---
section: Added
---

- Settings › Agent holds folder-scoped allow rules: an allow that covers one folder of the open project and approves a call in Ask mode only when everything the call writes stays inside it (#520). The rule is kept on this machine, never in the project, so copies, bundles, exports and imports carry none of it; a deleted folder makes its rule inert.
