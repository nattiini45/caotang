---
section: Added
---

- The Study › Thesis recipe is now an academic submission: the Academic template, A4 paper, roman-then-arabic Word page numbers, lists of figures and tables, and a declaration page at the end with its heading, the writer's own wording and a signature line (recipe options `subjectSemester`, `module`, `semester`, `matriculationNumber`, `abstract`, `abbreviations`, `appendix`, `declaration`, `declarationHeading`, `listOfFigures`, `listOfTables`, `declarationPage`, `pageNumbering`, with the existing `pageSize`). The export dialog offers the Deckblatt lines and the front and back matter settings for the prose formats; the AI-use annex (#428) is specified in the exporter notes and not built here (#444).
- A recipe that prints its own list of figures or of tables in the front matter keeps that page as the book's list; the compile no longer appends a second list of that kind at the end (#444).
