---
section: Export
---

- The academic recipe's front matter and the compile's cross-references share one list per kind (#444, #440): a recipe that prints its own front-matter list of figures or of tables keeps that page as the book's list, and the compile does not append a second list of that kind at the end. A matter field's own footnote gets a label the rest of the Markdown export does not use, so it cannot take over a manuscript note's label; a marker inside a moved note moves with it, and a generated label never takes a label another matter field defines or points at. In the prose PDF a row that marks a note moves only while the page's notes fit beside that row on an otherwise-empty page; a note that needs more keeps its marker in place and is split across the following pages' feet.
