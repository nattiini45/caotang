---
section: Agent and tools
---

- The all-JS bundle ceiling rises to 11,710,000 bytes for the plan review view (#75): the merge over main at 80c581d2a measures 11,593,615 against that tree's own 11,579,932, so the branch costs 13,683 bytes. What grew, by where it ships: the review dialog, its model and its stylesheet, the word-diff module and their catalogue text, all inside the lazy agent chunk, and the prompt preview extracted to the entry unchanged in size; diff-match-patch was already a dependency in its own lazy chunk, so no dependency was added and the first load does not move. The ceiling is the measurement plus about one percent, rounded up to the thousand. [bundle-raise rule 2026-12-08]
