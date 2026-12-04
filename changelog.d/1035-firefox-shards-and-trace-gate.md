---
section: Fixed
---

- Firefox's end-to-end shards are balanced by measured duration like WebKit's, in four legs instead of Playwright's three count-based ones, so no leg runs near its 40-minute limit (#1035).
- The Trace tab no longer lists a turn that ran while "Keep agent traces for this tab" was off: a turn is traced only if recording was on when it started (#1032).
