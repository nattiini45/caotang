# The citation engine (#426)

Caotang formats citations and bibliographies with its own engine for a closed subset of CSL 1.0.2, in the pure package
`@caotang/csl` (no DOM, no network, no store). The exporter, the CLI, the MCP server and a test call it the same way. The
engine is ours rather than a citeproc because the available processors are AGPL or CPAL; the style and locale files it
reads come from the Citation Style Language project (https://citationstyles.org/) as data, never as code.

It landed in three slices: the item model, the style reader, the locale loader and the refusals (H-11a, §1–§6); the
processor and the render to the prose pipeline's `Run[]` (H-11b, §7–§12); and the export seam — `[@key]`, one style per
recipe, the bibliography block, the "citation key not found" note, the `csl` lazy chunk and the six style files as
attributed assets (H-11c, §13–§14).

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
`<<===== NAME =====<<`, with `MODE`, `RESULT`, and `CSL`, `INPUT` or `LOCALE`. The modes are `style` (the RESULT
is an outline of the tree, or the refusals), `items`, `locale` (term look-ups), `locale-tag`, and `cite` — a style, a
locale, an `INPUT` of CSL-JSON items and a `CITATIONS` list of `{ id, locator?, label?, note?, cluster? }`, rendered by
`renderDocument` into one line per cluster and the bibliography. The fixtures' locale is Caotang's own
(`test/fixtures/locale-en-US.xml`), not the shipped file, so the corpus needs no fetch. No suite fixture is copied: the suite
has no licence file.

§7 The render surface. A citation and a bibliography entry render to `Run[]` — the exporter's own `Run`
(`packages/exporter/src/prose.ts`): `text`, `em`, `strong`, `code`, `href`, `br`, `noteId`. The package declares the
interface structurally, so it stays pure and H-11c proves the two are the same type where the exporter imports it. Two of a
style's marks have no field in `Run`, and §8.1's decision that a citation needs no new inline type stands, so they are
mapped: **small caps become upper case** (which is what a small-caps setting looks like beside normal text) and
**underline becomes `em`**, the house mark for emphasis. DIN 1505-2 is the only shipped style that asks for either.

Formatting, text case, quotes, `strip-periods` and affixes apply as CSL orders them: `text-case` first, then
`strip-periods`, then the style's marks, then the quotes, then the prefix and suffix. `capitalize-first` and `sentence` act on
the whole node rather than on each of its pieces, so a group's second child is not capitalised. A doubled mark where two
affixes meet (`2nd ed.` + `. `, `”` + `,`) is written once, and under a locale with `punctuation-in-quote="true"` a suffix's
comma or full stop moves inside the closing quote the node wrote — unless the content already ends in it. Every node kind
that can carry affixes or quotes takes them, not only `cs:text`. An empty render stays empty, affixes included.

§8 Names. `cs:names` with `cs:name`, `et-al`, `label` and `substitute`, with CSL 1.0.2's option inheritance: the `cs:name`
attribute, then the `cs:names` node, then the section (`cs:citation` / `cs:bibliography`), then `cs:style`, then the
locale's `cs:style-options`, then CSL's default. Initials follow `initialize-with` and only initialise a capitalised given
name, `form="short"` drops the given name, `name-as-sort-order` writes `Family, Given`, the `and` term is the locale's `and`
or its `symbol`, `delimiter-precedes-last` and `delimiter-precedes-et-al` decide the comma before it (and `after-inverted-name` follows the name
just before the last one), `et-al-min` / `et-al-use-first` truncate (and their `subsequent` variants in a note style's later
citations), `et-al-use-last` writes the last name after the delimiter and an ellipsis instead of the et-al term, `delimiter`
and `sort-separator` are the list's and the inverted name's, a hyphenated given name keeps both initials (`J.-L.`), and a name
with only a `literal` part — an organisation — is kept whole. A `substitute` child that is a `cs:names` inherits the
parent's `cs:name`, `et-al` and `label` when it has none of its own, which is how a substituted author still gets the right
form. A label whose term the locale leaves blank (`author` is blank in most locales) prints nothing, affixes included.

§9 Numbers and ranges. `numeric`, `ordinal`, `long-ordinal` and `roman` forms from the locale's ordinal terms, and
`page-range-format` (`expanded`, `minimal`, `minimal-two`, `chicago`) for a page or locator range. A `cs:text` naming a
number variable renders it as written, which is what APA's and DIN's `text variable="page"` mean.

§10 Dates. A `cs:date` with its own `date-part`s, or the locale's `text` or `numeric` form, limited by `date-parts`. Year,
month and day in every form CSL gives them (a month by its `month-01`… term or numerically, a day ordinally), literal dates
as written, `circa` from the item rather than rendered (the style asks for it with `text term="circa"` under
`is-uncertain-date`), and a range written once when the shown parts agree or `start–end` when they do not.

§11 The processor. One item, one style, one of the three modes: in-text (`(Author Year)`), note (a note style's citations, with
`position`) and numeric (`citation-number`, usually superscript). The evaluator reads layouts, groups, `choose` (all seven
conditions, `match` `all`/`any`/`none`), macros, names, dates, numbers, labels and terms. Two CSL rules carry most of the
correctness: a `cs:choose` is **transparent** to a group's delimiter — its branch's children are the parts the delimiter
falls between — and a `cs:group` is **suppressed** when it calls at least one variable and every variable it called was
empty, taking its terms, literals and affixes with it. That second rule is what stops APA printing "(Original work
published as)" for an item that has no original publication.

§12 The document pass. `renderDocument` renders every citation of a document against one style, which is where the
document-level rules live:

- `citation-number` per item: from the `cs:citation` sort when the style sorts, otherwise the order items are first cited.
- `position`: `ibid` when an item follows itself with no different locator, `ibid-with-locator` when the locator differs,
  `near-note` when it was cited within the style's `near-note-distance` notes (CSL's default 5), `subsequent` for any other
  repeat and `first` otherwise, for a `class="note"` style.
- `first-reference-note-number`, from the note each item was first cited in.
- A cluster: consecutive citations the writer wrote in one bracket share a `cluster`, are joined by the layout's delimiter
  and take the layout's affixes once — `(Author, 2020; Other, 2021)` — while a single citation keeps its own.
- `disambiguate-add-year-suffix`: items whose rendered citation is identical take `a`, `b`, … in bibliography order, and
  those citations see `disambiguate="true"` so a style's disambiguation branch renders.
- The bibliography: deduplicated by item, sorted by the style's `cs:sort`, with `subsequent-author-substitute` standing
  where the names of an entry whose author list repeats the one before would be — compared by the names themselves, not their
  rendered text, because two authors can both render as `Example`.

What the document pass does not do is CSL's full disambiguation (`disambiguate-add-names` and `disambiguate-add-givenname`
adding names one at a time until the citations differ). It is refused by name rather than approximated: a style asking for
either reads, renders without that step, and `renderDocument` reports it in `unsupported` so a compile can say which part
of the style it did not apply. `collapse="year"` and `collapse="year-suffix"` are not applied for the same reason.

§13 `[@key]`. The manuscript keeps the citation syntax `sources-and-evidence.md` uses and gains no other. A body writes
`[@key]` where a citation belongs; `[-@key]` leaves the author out of an in-text citation, `[@key, p. 12]` and `[@key, §3]`
carry a locator, and `[@see @key]` a prefix. `findCitations` (`src/citations.ts`) reads them in one pass, and code is never a
citation: a fenced block and a code span are skipped, because a writer documenting the syntax is not citing. A key is the
character set the bracket can read (`A-Za-z0-9_:.#$%&+?<>~/-`), which is exactly what the bus accepts for a bibliography key,
so a key that reads in a body is a key an entry may carry. `parseLocator` reads the table `p`/`pp`/`chap`/`sec`/`section`/
`para`/`fig`/`n`/`note`, a leading `§` as a section, and leaves any other label in the locator as the writer wrote it.

A key resolves against a codex entry of type `source` whose `citation.bibliographyKey` is exactly the key
(`packages/store/src/manifest.ts`). The entry's citation block is the bibliography line `halls.md` §4.3 gives a source before
the shelf exists: `bibliographyKey`, `type`, `authors`, `year`, `title` and `publisher`, each written only when set.
`sourceIndex` (`src/resolve.ts`) turns those entries into CSL-JSON items through `readItems`, so one refusal path covers both
a file and the codex; a `type` is read through the CSL type map (`book`, `article-journal`, `chapter`, `report`, `thesis`,
`webpage`, `legal_case`, `legislation`), an author string is read as `"Example, Ada"` family-first, a `{braced}` name and a
single word are literals, and two entries claiming one key keep the first and are reported. `renderBodyCitations` renders
every body's citations against one style and returns the citations with their document and offsets, the bibliography, the
keys that resolved to nothing, and the style options the engine did not apply.

A citation is written back into the body as Markdown by `rewriteBody`, so the prose pipeline parses it into the runs it
already writes: an in-text style puts the rendered citation in place of the bracket, and a note style writes `[^csl-N]` and
its `[^csl-N]: …` definition after the body — the GFM footnote form `parseProse` reads back into a `Run.noteId` and its note
blocks. A rendered citation escapes the inline Markdown characters a style can emit, and its emphasised text keeps the
`*em*`/`**strong**` marks. This is why no renderer and no block kind needed to learn about citations for the citation half
(§8.1's argument holds), and why the same rendered text reaches DOCX, EPUB, the prose PDF and Markdown.

Each mark `findCitations` reads is a cluster of its own, because the scanner reads one citation per bracket: two citations
the writer wrote one after the other take their own parentheses rather than joining one cluster, and it is the document pass
that would merge them, only when the scanner emits a bracket holding several. `[-@key]`'s suppressed author reaches the
style's layout and is left out there: a names node that would print the author, directly or through a `cs:substitute` child
(APA's in-text one reaches `author` from `composer`), prints no names and does not fall back to its substitutes, which would
otherwise put the title where the reader expects no author at all.

§14 The export seam. A compile renders citations only when its recipe names a style: `options.citationStyle`, one of the six
shipped ids (`CITATION_STYLE_IDS`, `packages/bus/src/citation-styles.ts`, held equal to this package's `CITATION_STYLES` by
`test/csl-styles.test.ts`). Absent, a body's brackets stay as the writer wrote them and no bibliography is written, so every
recipe saved before this slice compiles to the file it always did. The option reaches the compile through
`ExportRecipeOptions` → `CompileOptions`; `citationPlanOf` records the style, the codex's sources and the project language at
plan time, and `renderCompileCitations` (`packages/exporter/src/citations.ts`) loads the style and its locale files once per
compile, renders, and hands back each cited body's rewritten text and the bibliography. A body with no `[@` keeps its exact
bytes. The engine is imported inside that render rather than by the exporter's own module graph, and the plan keeps no citation plan
unless the recipe names a style *and* a body writes one, so a compile that names no style — or whose bodies cite nothing — never
reaches the engine and fetches no `csl` chunk.

The bibliography is a `bibliography` block the plan appends to the render input, not a flatten kind: it is the compile's own
output, so it needs no binder node and reads nothing from the project. Every prose renderer writes it at the book's end in
its own idiom — an `#` heading and the entries in Markdown, a Heading 1 and paragraphs in DOCX, a section file of its own in
the EPUB (so a reading system's navigation carries it), a page of its own in the prose PDF, and an upper-case heading with the
plain paragraphs in plain text. Its heading is the project language's word (`Boilerplate.bibliography`, "Bibliography",
"Literaturverzeichnis").

Nothing here refuses a compile. A style the host cannot read, a key no source answers, and a style option the engine does not
apply are all named in the compile log's `notes[]` — the one place a compile explains itself — and the export is still
written: a writer who has typed `[@key]` into a thesis must get the rest of the chapter, and a key that resolves to nothing
is said in the writer's words ("citation key not found: … a citation key resolves against a codex entry of type source whose
bibliography key is exactly that") rather than dropped.

The style set is data, never code. The six styles and the two locale files live in `packages/csl/styles/` with the CSL
project's CC BY-SA 3.0 licence text and their own `cs:info` author and contributor listings, and the app fetches them from
its own origin (`apps/desktop/src/app/citation-styles.ts`, through Vite's `?url` imports, so nothing is fetched until a
compile asks for a style). A Node host reads them from the package (`@caotang/csl/node`). `THIRD-PARTY-NOTICES.md` names
the project, links https://citationstyles.org/ and reproduces the licence, which is the attribution the licence asks for
(halls.md §8.1). The engine's own module set is the `csl` lazy chunk, fetched by a compile that names a style and writes a
citation, with its cap in `tools/check-bundle-size.mjs`; the styles and locales are fetched assets and touch no JavaScript cap.
What does reach the first load is the seam around the engine: the recipe option's validation and serializer, the codex `source` citation
block's validator, loader and writer. The dialog's citation picker — its label, the six style names, the off row and its help
sentence — travels in the export dialog's own catalogue (`chunks/export-dialog`, i18n.md §3.3), which is fetched with the
dialog rather than with the first paint. On main e86ecc24 the whole seam measures 1,125,771 B gzip against the fixed
ceiling of 1,127,000, 1,229 B spare; the dialog's catalogue is what frees that room (#1051, #1052).
