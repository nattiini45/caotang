---
section: Security
---

- **Dependency floors for three reachable advisories (#1054).** `zod` 4 under the MCP SDK now resolves to 4.6.6 or later, `cross-spawn` under the lint and packaging tools to 7.1.1 or later, and Vite to 8.3.3. A toolchain test fails if any of them resolves below its floor again.
