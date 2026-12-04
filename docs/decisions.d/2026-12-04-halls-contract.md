---
section: Product and principles
---

- A hall is written to `caotang.json` as the additive `hall` and `codexTypeLabels` keys; `formatVersion` does not move for them, and an older build drops them on save with the unknown-key notice [delegated 2026-12-04] (#416, halls.md §4.1).
- `hall.apply` is one compound command that writes its state directly and registers one compensable restore, like `binder.importTree`; it is `issuedBy: 'user'` only, and the bus gains no multi-command grouping seam [delegated 2026-12-04] (#417, halls.md §5.1).
- The codex enum gains `source`, `term` and `authority`, appended after `other` and never reordered; a project holding an entry of a new type is written at format v5, and every other hall vocabulary is a per-project label [owner 2026-12-04] (#421, halls.md §4.3).
- A hall's view, new-item and compile-format order is read live from its definition at the composition root; the project stores only the hall id, and a hall changes order and words, never availability [delegated 2026-12-04] (#430, halls.md §6).
- Citations use Caotang's own CSL engine for a closed subset, rendering to the exporter's `Run[]`; a style outside the subset is refused by name, and CSL styles ship as fetched CC BY-SA assets with attribution [owner 2026-12-04] (#426, halls.md §8.1).
- Hooks gain a fifth pure check, `deny { reason }`, which always fails for the tools its matcher names: it blocks at `tool.before` and is a note at `tool.after`; a hall's hooks ship enabled and its rules are only offered [owner 2026-12-04] (#427, halls.md §7.2).
