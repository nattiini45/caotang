---
section: Project format and storage
---

- The lazy `SourceShelf` chunk cap rises to 16,000 bytes for the shelf's block kinds (#838): 15,084 bytes raw measured on the merged six-slice chain over main 31971fc2, where the first slice measured 14,162. What grew is the shelf's file-kind acceptance and import routing for saved web pages, ebooks and rich-text files, the matching wording, and their English catalogue text, which i18n.md §3.3 lays statically into the feature chunk; the block reader is a separate lazy chunk (8,420 bytes measured). The cap is the measurement plus about one percent (15,235), rounded up to the thousand. Why: the feature is the spec's own (sources-and-evidence.md §2.5), and the catalogue architecture has no seam below the centre view. [bundle-raise rule 2026-12-26]
