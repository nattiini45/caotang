# Decision fragments

Do not edit `docs/decisions.md` in a pull request. Add one new file here instead, so two open pull requests never change the same lines. A maintainer folds the fragments into the log when cutting a release (`node tools/fragments.mjs fold`, see CONTRIBUTING.md).

Name the file `docs/decisions.d/<YYYY-MM-DD>-<short-slug>.md, the date you write it, for example docs/decisions.d/2026-11-30-docx-tables.md`. Write a front-matter block, then one or more `- ` bullets, exactly as they should read in the log:

```md
---
section: Export
---

- The export dialog shows a refused compile beside Compile (#123).
```

`section` is optional and names a `## ` heading of `docs/decisions.md` (for example `Editor` or `Imports`); without it the bullets go to the end of the file. Keep the usual tags, such as `[delegated 2026-11-30]` or `[owner]`.
To change or remove an entry that is already in the log, edit the log itself; fragments only add. `pnpm verify` checks every fragment (`test/fragments.test.ts`), and `node tools/fragments.mjs check` does the same on its own.
