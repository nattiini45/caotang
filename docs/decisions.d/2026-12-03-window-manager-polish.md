---
section: Interface shells and skins
---

- The mounted-editor cap of the windowed desktop (W9) unloads only minimised document windows: an editor on screen always stays mounted, however many windows are open, and the cap counts minimised ones after them (#997). Unloading a visible editor would replace text the writer is looking at with a line. [owner 2026-12-03]
- Document window ids are allocated from a counter saved with the layout (`documentSeq`) and never reused, so a load that arrives for a closed window can never land in a newer one (#997). [owner 2026-12-03]
- Windows stays off by default inside the Modern interface after W-6 (#991): Modern with the switch off remains the interface the guide and the reachability tests describe first, and the windowed desktop has no agent tools through `createAgent` yet. [owner 2026-12-03]
