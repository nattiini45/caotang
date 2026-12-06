---
section: Project format and storage
---

- A PDF reading projection stores each extracted text item's line index and page-fraction box beside its lines, so the reader can paint its text layer without re-deriving geometry while quote verification still uses only the lines [delegated 2026-12-06] (#833).
- The reader worker does not invoke pdf.js's document-JavaScript surface because pdf.js 6.4 no longer exposes the older `isEvalSupported` switch [delegated 2026-12-06] (#833).
- The total-JavaScript ceiling rises to 11,590,000 bytes for pdf.js extraction: 11,475,025 bytes measured with the `pdf` and `pdf.worker.min` chunks lazy and out of the first load, plus about one percent [delegated 2026-12-06] (#833).
