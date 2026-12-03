---
section: Interface shells and skins
---

- The windowed desktop keeps one Codex window (`codex:main`) and one Board window (`board:main`) that follow the selection, and adds windows pinned to one codex entry (`codex:<entry>`) or one board folder (`board:<folder>`), opened from the following window's own menu (**Open in a window of its own**) rather than from Start or the palette (#1011). A pinned window is one more instance of `CodexPanel` or `Corkboard` (`ShellRegions.codexFor`, `corkboardFor`), never a re-implementation, and it is pruned when its entry or folder is gone, live and on restore. [owner 2026-12-03]
