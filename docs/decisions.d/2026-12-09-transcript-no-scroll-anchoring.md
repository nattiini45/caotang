---
section: Agent and tools
---

- The agent transcript's scroller carries no browser scroll anchoring (`overflow-anchor: none`): a citation passage card opening in flow at the bottom edge made Chromium raise the scroll offset by the card's height, moving the hovered chip out from under the pointer and swallowing its first click, while the panel's own end-following already implements the follow behaviour deliberately and insertions in this transcript only ever happen at its end (#1120). [delegated 2026-12-09]
