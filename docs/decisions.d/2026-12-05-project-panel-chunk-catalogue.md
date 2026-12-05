---
section: Interface localisation
---

- The project details dialog and its hall card are one lazy chunk with their own catalogue (`components/project-panel-catalogue.ts`), like Settings, the windowed desktop and Home's hall chooser: their 53 sentences leave the entry catalogue instead of travelling in the first load, and the dialog waits for its catalogue before its first render. Measured: the first load is 1,126,520 bytes gzip with the hall card added, 135 bytes below main's 1,126,655 and 480 below the 1,127,000 ceiling, so no cap moved. [delegated 2026-12-05]
