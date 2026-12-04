---
section: Added
---

- **Coherence reviews through an MCP host's model (#81).** `coherence.brief` returns the exact extraction prompts Caotang's review would send for a scope. `coherence.apply` first validates the extraction answers and returns the exact verification prompts without writing; when the verification answers come back, it validates them and records the review's findings in `coherence.json` as derived state. Nothing is written for malformed or unverifiable answers.
