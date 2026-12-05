---
section: Added
---

- A recipe can name a citation style (APA, Chicago author-date, Chicago notes and bibliography, DIN 1505-2, Cite Them Right
  Harvard or OSCOLA). A body's `[@key]` then becomes a rendered citation in that style, a note style writing a real footnote,
  and the works cited are listed in a bibliography at the end of the compile.
- `[@key]` resolves against a codex entry of type `source`, whose citation block carries the bibliography key, the item type,
  the authors, the year, the title and the publisher.
- A citation key that resolves to nothing is named in the compile log rather than dropped, and so is a style option this build
  does not apply.
