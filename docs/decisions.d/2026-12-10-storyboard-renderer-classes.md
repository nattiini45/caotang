---
section: Media track
---

- `@caotang/storyboard` keeps no renderer classes of its own: `ShotListCsvRenderer` and `ContactSheetPdfRenderer` (with its `ContactSheetEmitter` port and `ContactSheetDocument`) are gone, because nothing but their own tests used them. The two recipes of storyboard.md §6 are the exporter's `shot-list-csv` (from `renderShotListCsv`) and `contact-sheet-pdf` (from `planContactSheet`) formats, which never went through the classes. [delegated 2026-12-10]
