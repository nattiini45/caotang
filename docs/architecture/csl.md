# The citation engine (#426)

Caotang formats citations and bibliographies with its own engine for a closed subset of CSL 1.0.2, in the pure package
`@caotang/csl` (no DOM, no network, no store). The exporter, the CLI, the MCP server and a test call it the same way. The
engine is ours rather than a citeproc because the available processors are AGPL or CPAL; the style and locale files it
reads come from the Citation Style Language project (https://citationstyles.org/) as data, never as code.

It lands in three slices: the item model, the style reader, the locale loader and the refusals (H-11a, this document's
§1–§6); the processor and the render to the prose pipeline's `Run[]` (H-11b); and the export seam, the `csl` lazy chunk and
the six style files as assets (H-11c). Until H-11c nothing in the app imports the package.

§1 The rule. Everything outside the subset is **refused by name**, never rendered approximately: a bibliography that renders a
style almost right is a wrong bibliography. A refusal (`Refusal` in `src/refusal.ts`) carries a code, the CSL name of what
was refused (`cs:institution`, `name="season"`, `colour`), where it was found (an element path such as
`style/macro[author]/names`, or `item[<id>]`) and a sentence the writer can read. A style with any refusal is not returned
at all, and the reader reports every refusal it finds rather than the first.

§2 The subset.

| Area | Read | Refused by name |
|---|---|---|
| Style elements | `style`, `info`, `locale`, `macro`, `citation`, `bibliography`, `sort` with any number of `key`s, `layout`, `group`, `text` (exactly one of `variable`, `macro`, `term`, `value`), `number`, `label`, `names` with `name`, `et-al`, `label` and `substitute`, `date` with `date-part`, `choose` with `if` / `else-if` / `else` | `cs:institution`, `cs:institution-part`, `cs:alternative`, `cs:name-part`, `cs:intext`; any other element, and any element outside the CSL namespace |
| Variables | Every variable CSL 1.0.2 defines, each where its kind belongs: name variables in `names`, date variables in `date`, number variables in `number` and `label`, any variable in `text` except names and dates, in `key` and in conditions | A name CSL does not define, or a variable of the wrong kind for its element |
| Conditions | All seven: `type`, `variable`, `is-numeric`, `is-uncertain-date`, `locator`, `position` (`first`, `subsequent`, `ibid`, `ibid-with-locator`, `near-note`), `disambiguate`; `match` `all`, `any`, `none` | A value outside the condition's domain (an unknown position, type or locator; `disambiguate` other than `true`); a branch with no condition; `else` anywhere but last |
| Dates | `year`, `month`, `day` parts; localized (`form="text"` / `"numeric"`) and spelled-out dates; literal dates; ranges; `circa` | Seasons (a `season` part, a `season` field, a month of 13 to 16), eras, more than three parts, `raw` date strings |
| Attributes | Formatting, affixes, delimiters, `display`, `quotes`, `strip-periods`, `text-case` and the name options, with the values CSL defines | A value CSL does not define for the attributes it enumerates |
| Styles | CSL 1.0.x, `class="in-text"` or `"note"` | Any other version or class |

The six styles the Halls ship (APA, Chicago author-date, Chicago notes and bibliography, DIN 1505-2, OSCOLA and Cite Them
Right Harvard) all read without a refusal. They sort bibliographies by four to fourteen keys, test variables well beyond
the ones the Halls fill in, and branch on `position` for *ibid*, which is why the subset is drawn around CSL's own lists
rather than a shorter one.

§3 The style reader. `readStyle(text | bytes)` reads on `@caotang/import-read`'s namespace-aware XML reader and returns a
typed tree (`Style`: class, options, info, inline locales, macros, `citation`, optional `bibliography`) or the refusals.
An element's attributes the tree has no field for are kept as written in `attrs`, so the processor sees every option. It
also checks that every macro a layout, a macro or a sort key calls is defined, and refuses a macro that calls itself
through any chain. `info` keeps the title, id, rights, links and the author and contributor listing, because the CC BY-SA
attribution asks for them.

§4 Locales. `readLocale` reads a locale file and the style reader reads inline `cs:locale`s the same way: terms (singular
and plural, by form and by gender form), the localized `text` and `numeric` dates, and `style-options`. `lookupTerm`
takes locales in priority order and applies CSL's form fallback (`verb-short` → `verb` → `long`, `symbol` → `short` →
`long`). Two locales ship, en-US and de-DE; `resolveLocaleTag` maps a tag to the shipped locale of the same language and
otherwise to en-US with `fellBack` set, which the compile log reports.

§5 Items. `readItems` reads CSL-JSON (an array, or one item) into `CslItem`s with names, dates, number variables (kept as
written) and other fields apart. Keys CSL does not define are ignored, because reference managers add their own. Names keep CSL's
`comma-suffix`, `static-ordering` and `parse-names` flags. An item with no id, a duplicate id, an unknown type, a name with
no family, given or literal part or with a property CSL does not define, a `circa` that is not true or false, or a date
outside §2 is left out
with a refusal naming the field; the other items are still returned.

§6 Fixtures. The corpus in `packages/csl/test/fixtures` is Caotang's own, written in the shape the CSL test suite uses so
the suite can become an extra run if it ever publishes a licence: sections between `>>===== NAME =====>>` and
`<<===== NAME =====<<`, with `MODE`, `RESULT`, and `CSL`, `INPUT` or `LOCALE`. The H-11a modes are `style` (the RESULT
is an outline of the tree, or the refusals), `items`, `locale` (term look-ups) and `locale-tag`. H-11b adds the citation
and bibliography modes. No suite fixture is copied: the suite has no licence file.
