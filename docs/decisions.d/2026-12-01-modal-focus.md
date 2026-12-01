---
section: UI and accessibility
---

- Plain Tab and Shift+Tab cycle inside the top native dialog rather than leaving the document for the browser chrome. Why: a modal owns the keyboard until it is dismissed, and Chromium otherwise exposes a document-level stop outside the dialog between its last and first controls. [delegated 2026-12-01]
- The shared dialog layer's Tab cycling may raise the `app-shared` cap to 812,000 bytes. Why: the handler belongs to the already-loaded shared `Modal` layer, so lazy-loading it would open a focus escape race; the measured chunk is 803.5 kB after keeping an explicit focusable-candidate list because the shorter all-elements query counted non-focusable anchors. [delegated 2026-12-01]
