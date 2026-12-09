---
section: Agent and tools
---

- The run history's listing is metadata-only for settled runs: whether a restore action exists is answered from the run row's own baseline field rather than by rereading the baseline body, and the event stream is read on demand for the cards in view, never serially for every retained run. The cards mount in a window of the newest rows with a control that widens it; open runs are never windowed away. Retention, the run-log format and the recovery points are unchanged. ([issue #588], owner-delegated Impeccable performance follow-up)
