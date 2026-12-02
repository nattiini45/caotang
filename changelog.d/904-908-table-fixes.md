---
section: Fixed
---

- Spreadsheet imports refuse rows whose final commit would exceed one import's entry, page or node cap, report unsupported part markers and reversed timeline ranges, read year-zero ISO dates, omit elapsed-time-only workbook values instead of inventing dates, and read SpreadsheetML ISO timestamps as whole-day dates with any dropped time counted (#904, #905, #906, #908).
