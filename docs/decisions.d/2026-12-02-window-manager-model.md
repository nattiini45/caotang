---
section: Interface shells and skins
---

- The windowed desktop is a toggle inside the Modern interface, not a third interface; Classic and Modern with the toggle off stay as they are. Binder opens go into tabs inside a document window, and a tab can be dragged out into its own window. The layout is pure data in `packages/windows` and the per-window lifecycle is the `windows.window` table in `packages/machine`, not XState (window-manager.md, #985). [owner 2026-12-02]
