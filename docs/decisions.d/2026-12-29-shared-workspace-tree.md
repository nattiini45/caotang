---
section: Interface shells and skins
---

- Both shells draw one workspace tree (`components/shell/tree.tsx`): the frame, the stage, the rail's `nav` with its tabpanel and the binder footer's place, and the centre's `main` with the editor's box and the centre views are the same elements in Classic and Modern, and a shell is an arrangement (`components/shell/arrangement.ts`) that says what those hosts wear and which chrome goes around them, so a live switch never remounts the manuscript's regions (#698, #1056). Classic's hosts wear transparent wrappers (`display: contents`) so its layout is unchanged, a shell's own chrome may still remount, and the windowed desktop stays a separate arrangement that does not draw the shared hosts. [owner 2026-12-27]
