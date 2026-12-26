# Halls — starting rooms for a project

> Status: **specified, not built.** This document is the contract for the Halls epic (#414); §9 says which phase delivers what, and §10 records the decisions it rests on.
> Cross-refs: the manifest keys = [project-format.md](project-format.md) §2 · the compound apply = [command-bus.md](command-bus.md) §9 · codex types = [codex.md](codex.md) §2 · hooks and the `deny` check = [hooks.md](hooks.md) §5 · ordering seams = [modern-interface.md](modern-interface.md), [window-manager.md](window-manager.md) · the planner addendum = [context-assembly.md](context-assembly.md) §2 · the bundle gate = `tools/check-bundle-size.mjs`.

## 0. What this is

A **Hall** is a starting room. It is a set of ordinary project data a writer already owns — a binder skeleton, statuses, codex type labels and the two or three real codex types Study and Professional need, one or two compile recipes, a `CAOTANG.md`, a few hooks, saved filters, a goal, maybe a skill folder — plus one small hint about which things come first in the interface. Nothing else. A hall is *not* a mode, a template engine, a second store, or a place where features hide.

Three ship: **Creative** (fiction, scripts, comics — today's behaviour), **Study** (essays, Hausarbeiten, theses), **Professional** (reports, proposals, grants, handbooks; **Legal** is a starter inside it). German: **Schreibstube**, **Studierstube**, **Amtsstube**.

The word "preset" is never used in the interface: it already means provider presets and AV speech-rate presets (#415).

## 1. What exists today, and what a hall may therefore touch

| Area | Today (at `main 97191895`) | Consequence for halls |
|---|---|---|
| Manifest | `caotang.json` at format v1–v4, additive-by-construction fields, unknown keys dropped on save with one notice (project-format §2, §6) | The hall key is additive; **no `formatVersion` bump** (#416). |
| Commands | `COMMAND_NAMES` holds 87 names (counted at `main`), closed set, each with a descriptor and a risk class (command-bus §9; the spec's prose still says 74, which is stale) | A hall applies *these*, never its own writes. |
| Undo | One group per user gesture; **nothing joins two gestures into one group** (bus/undo.ts) | #417's "one undoable group" needs a seam that does not exist yet: see **H2**. |
| Codex types | Closed enum `character · location · object · lore · subplot · other`; custom types only via `codexDetailFields` (codex.md §2.1), and `codex.upsert` refuses an undeclared type | Study's "Source · Term · Argument" needs either real types (#421) or labels (**H4**). |
| Ordering seams | `ShellRegions.viewOrder` and `ShellRegions.create.order` are **already wired** (regions.ts:107, 115) and read by `orderViews`/`orderNewKinds`; nothing sets them yet | #430's prominence is a one-line seat at the composition root, not a new mechanism. |
| Windowed desktop | `packages/windows` pure model, `window-manager` lazy chunk 54,583 B raw / 17,125 B gzip, fallback `initialLayout` (window-manager §3, §5.8) | Halls must not touch the window model; the reach is ordering and a preset (**H6**). |
| Agent harness | Rules (`deny`/`ask`/`allow`, project files may only restrict), hooks (7 events, pure checks), skills (`skill.import`/`skill.write`, review + pin in app settings), macros, `project.setInstructions` | A hall writes all of these through their existing commands; nothing new is needed (#417, #427, #429). |
| MCP server | Lists harness tools; `project.overview` is the shape a host reads; `.agents/skills/` travels in the folder and the bundle | A hall adds **no** tool and **no** command; MCP depth is only what the hall *writes* (**H8**). |
| Imports | Every reader exists; `binder.importTree` commits a previewed tree as one undo group | The import destination question (#391) and hall-created skeletons share the same "additive only" rule. |
| i18n | Per-chunk lazy catalogues (`chunk-catalogues.json`), `defaultTitleOf(kind, language)` for content titles, project language ≠ interface language (i18n §7.1) | Hall content follows **project language**; the few interface strings go in each chunk's own catalogue (#431). |
| Bundle gate | First load **1,125,079 B gzip** measured with the chooser against a ceiling of **1,127,000** (1,921 B spare); `totalJs` 9,691,500 of 9,786,000; entry CSS 107,675 of 106,648+1%; `modernFirstLoadDelta` 37,000 fixed | A hall plan must fit in what the first load has left, or take an explicit cap line naming the measurement. See §3. |

Two facts worth stating because they cost phases if discovered late:

- **The ordering hooks are in but empty.** `orderViews`/`orderNewKinds` accept a `prominence` hint today; nobody passes one. So #430 is genuinely small, and a hall's prominence needs no new region, no new prop, and no Classic change beyond menu order.
- **No multi-command undo group exists.** `UndoTarget` is minted per dispatch for a user gesture and per turn for the agent (`bus/undo.ts:197-219`). A `hall.apply` that must be one undoable group cannot be implemented as "the UI dispatches twelve commands"; and it cannot be implemented as one command that dispatches eleven others either — the bus has no nested dispatch, and the compound applies in the tree (`binder.importTree`, `timeline.apply`, the comic and picture batches) all build their state **directly** and register **one** compensable restore. That constrained #417 deeply enough to be a decision rather than an implementation detail (**H2**, settled in §10: one compound command, one compensable restore).

## 2. What a Hall is to the writer

Short version, which is also the guide's opening sentence: *a hall is a suggested starting point for a project, made of things you own. Choosing one writes those things into the project; nothing is ever deleted, renamed or hidden, and you can change or remove your hall at any time without losing a word.*

What the writer sees:

1. **Home › New project** asks *What are you writing?* — **Blank** first and default (Enter on the name field still makes a Blank project), then Creative, Study and Professional with 2–5 named starters each ("Novel", "Short story", "Screenplay" · "Essay", "Hausarbeit", "Thesis", "Reading notes" · "Report", "Proposal or grant", "Handbook", and Legal's "Contract review", "Brief", "Filing"). Picking a starter is optional; picking Study without a starter is allowed and is the same as Study's default starter.
2. **Project details** gains one hall card: the line `Hall: Study › Thesis` (or *No hall*), a **Change hall** select, and **Remove hall**. The select lists every hall and starter, so it is also how another hall or starter is added beside the current one — there is no second control. The preview card lists exactly what will be added and what will be relabelled, in the project's language, and states in one sentence that nothing is removed. Hooks a previous hall wrote — tagged with that hall's `origin` — are offered for removal one at a time, kept by default. **Remove hall** clears only the hall key and the codex labels — never a node, a document, a recipe, a hook or a word of text.
3. **After creating**, the writer lands in the same project view as today, with the hall's skeleton in the binder and its start-here document open. There is no tour, no wizard, no second screen: whatever the hall made is visible, editable and deletable like anything else.

What a hall explicitly is **not**:

- Not an edition or a SKU (one app, per #414's decisions).
- Not global: one project has one primary hall, and parts of another can be added.
- Not a feature gate: every command, view, format and menu item stays reachable in ⋯, the palette and every New menu. A hall changes **order** and **words**, never availability.
- Not a shell choice: it never picks Classic or Modern, never sets a theme, provider or key. Both shells read the same hint.

## 3. How a Hall loads (the bundle budget, and #432)

The epic's own rule: **hall definitions are fetched static JSON, never imported**, and the chooser and the applier are lazy chunks. Here is what that means against the gate as it actually is today.

**Measured with the chooser landed** (H-4, `pnpm --filter @caotang/web build && node tools/check-bundle-size.mjs`), against the same build on `main`:

| Line | Measured | Cap | Spare |
|---|---|---|---|
| First load (gzip) | 1,125,079 | 1,127,000 | **1,921 B** |
| All JS (raw) | 9,691,500 | 9,786,000 | 94,500 B |
| Entry CSS (raw) | 107,675 | 106,648 × 1.01 = 107,714 | **39 B** |
| `hall-chooser-lazy` (raw) | 6,773 | 6,840 | 67 B |
| `modern-shell` (raw) | 54,583 | 70,000 | 15,417 B |
| `window-manager` (raw) | — | 67,400 | — |
| Modern first load over Classic | 30,400 B gzip | 37,000 | 6,600 B |

`totalJs` moved from 9,683,000 to 9,786,000 with the chooser (the measurement plus about 1%), and the first-load ceiling did not move: what reaches the entry is Home's lazy loader and nothing else, because the chips, their words and the apply are in the chunk. The definition parser is not in this chunk: the chooser and the shells' live order read a definition through `app/hall-model.ts`, one reader, whose parser sits in the shared `src` chunk the shells already load.

So the plan is shaped by three hard numbers, not by taste:

1. **Hall JSON is an asset, never a module.** Each `hall.json` lives in `apps/desktop/public/halls/` and is fetched on demand, so it lives in *no* chunk and costs *no* JS cap line. Vite copies `public/` verbatim and never runs it through `assetsInlineLimit`, so no hall file can become a `data:` URL as long as nothing *imports* one; a module that imported a hall file would put it in a chunk, and that is the failure to guard. **#432 must assert this, not assume it**: the built `dist/halls/` holds every file, and no chunk carries hall JSON.
2. **The chooser is one lazy chunk with a named `BUDGET.lazy` cap** — the gate's own mechanism for pinning a split, which fails the build if the chunk goes missing, overruns, or leaks into the first load (this is exactly how `modern-shell` and `window-manager` are pinned). The planned `hall-chooser`/`hall-apply` pair is one chunk, `hall-chooser-lazy`, at 6,773 B raw: the chips and starter lists and the apply travel together, because the create that uses the choice is the same gesture as the choice, and splitting them cost 4.5 kB more and still needed the definition parser in one of the two. It reads the definition through `app/hall-model.ts`, the reader the shells use, so there is one definition reader and not two. H-5's Project details card is that second caller, and it took no chunk of its own: Project details is already a lazy chunk (`ProjectPanel`), so the card and its stylesheet ride there, and `hall-chooser-lazy` stays the one hall chunk at its named cap.
3. **The first load may grow by a few hundred bytes of English catalogue strings and must not grow otherwise.** The only first-load obligation is the *words* of the Project details line and the chooser's own copy, and i18n §3.3 requires a chunk's strings to sit in that chunk's catalogue — so even those should land in the two chunk catalogues, leaving `initialGzip` untouched. **If anything does reach the entry, it takes a `[delegated]` cap line naming the measurement**; the cap does not move because a feature wanted it.
4. **`totalJs` moved by the chooser** and is now 9,786,000, the measurement plus about 1%. It is the only cap that moved; `initialGzip` did not.
5. **Study and Professional never add weight to a Creative project's first load.** A writer who stays in Creative loads no hall JSON at all beyond the chooser's index. This is the point of the asset design and it is worth an assertion (#432) precisely because it is invisible when it breaks.

**Where the definitions live.** Committed under `apps/desktop/public/halls/<id>.json` plus a `halls/index.json` listing `{id, version, starters, assetUrl}`. `public/` is served from the app's own origin, so `default-src 'self'` holds, the Electron `app://caotang` scheme serves it unchanged, and no CDN or network is involved. A later hosted or third-party hall is a different question and is not in this epic.

**Failure posture.** A missing or unreadable `hall.json` shows the chooser's catalogue entry as unavailable with one sentence and refuses the apply; it never half-applies. A `hallVersion` newer than this build is refused **by name** — "this hall needs a newer Caotang" — and never read as version 1 (#416, mirroring `ExtensionManifest.manifestVersion`). An unknown *field* is refused, not ignored: the field set is closed, because a hall is a document this build has to be able to apply faithfully.

## 4. The manifest format (#416)

Two additive keys in `caotang.json`, per #416, and one new file read by the applier. **No `formatVersion` bump**: an older loader ignores both keys (project-format §1, §2), and a hall-less project writes neither.

### 4.1 The manifest keys

```json
{
  "hall": { "id": "study", "version": 1, "starter": "thesis" },
  "codexTypeLabels": { "character": "Source", "location": "Argument" }
}
```

| Key | Type | Contract |
|---|---|---|
| `hall.id` | `creative \| study \| professional`, or a future id this build does not know | An id this build does not know is **kept as written** and shown as its own string — the same posture as an unknown codex type (codex.md §2), so a project made by a newer build does not lose its hall on an older one. |
| `hall.version` | integer ≥ 1 | The hall definition's version that was applied last. Used only to say "this project's hall is older than the definition" and to offer the additions a later version brings; never to re-apply by itself. |
| `hall.starter` | string, 1–40 chars, or absent | The starter inside the hall, e.g. `thesis`. A starter this build (or this hall version) does not know is kept and shown as-is. |
| `codexTypeLabels` | object, key = a codex type, value = a string 1–40 chars | **Display label only**: the stored `entry.type` keeps its canonical id (see §4.3). Absent or empty writes no key. Unknown keys under it are dropped on save with the §6 notice, exactly as other unknown fields are. |

Both are written only when present, so a Blank project's manifest is byte-identical to today's. Serializer order: after `agent`, before `timeline` — a stable, documented position so git diffs from two writers do not shuffle.

**H1 is settled: additive in format v1, no bump, with a `[delegated 2026-12-04]` line in `docs/decisions.d/` recording the measurement and the reason** — an older build ignores the key, and the load notice names what it dropped. That is the posture `codex[]`, `filters[]`, `goals[]` and `assets[]` all already take, and it keeps a hall project openable on every pre-Halls build.

### 4.2 `hall.json` — the definition (fetched, never imported)

```ts
interface HallDefinition {
  hallVersion: 1;                        // newer value refused by name, never read as 1
  id: 'creative' | 'study' | 'professional' | string;   // /^[a-z][a-z0-9-]{1,39}$/
  version: number;                       // integer ≥ 1; bumped when content changes
  titles: Record<'en' | 'de' | string, { name: string; blurb: string }>;
  starters: Starter[];
  prominence?: Prominence;
}

interface Prominence {                   // a hint, never a gate (H5)
  views?: ('write' | 'board' | 'timeline' | 'codex' | 'pictures')[];   // order only; all stay
  newKinds?: ('scene' | 'chapter' | 'screenplay' | 'dialogue' | 'storyboard' | 'comic')[];
  compileFormats?: string[];             // order only; every format stays offered
}

interface Starter {
  id: string;                            // /^[a-z][a-z0-9-]{1,39}$/
  titles: Record<string, { name: string; blurb: string }>;
  codexTypeLabels?: Record<string, string>;
  /** Everything the starter writes, as data. Applied through existing commands or one compound apply (H2). */
  skeleton?: SkeletonNode[];             // binder nodes, in reading order
  statuses?: { id: string; name: Record<string, string>; color: string }[];
  labels?: { id: string; name: Record<string, string>; color: string }[];
  recipes?: StarterRecipe[];
  instructions?: Record<string, string>; // language → CAOTANG.md text
  hooks?: StarterHook[];                 // shape of ProjectHook minus id and origin, written with hook.save; the apply stamps origin
  rules?: StarterRule[];                 // never written; offered in the preview as a one-click suggestion (H3)
  filters?: StarterFilter[];             // shape of SavedFilter minus id/timestamps
  goal?: { metric: 'words' | 'chars'; comparator: 'at-least' | 'at-most' | 'about'; target: number };
  /** Codex entries from the starter: `source` and `term` rows the writer starts with. */
  codex?: { type: CodexTypeId; title: Record<string, string>; description?: Record<string, string> }[];
  skills?: { name: string; files: { path: string; text: string }[] }[];  // written as unreviewed skills
  checks?: string[];                     // coherence checks suggested in the Findings tab; never written
  startHere?: { title: Record<string, string>; body: Record<string, string> };  // one document, opened on create
}

interface SkeletonNode {
  type: 'folder' | 'document';
  title: Record<string, string>;         // per language; en required
  children?: SkeletonNode[];
  place?: 'manuscript' | 'research';     // default manuscript for folders, research for documents is refused; see below
}
```

Field rules that matter and are easy to get wrong:

- **Every human string is per language**, keyed by language subtag, with `en` required. This is the same rule `defaultTitleOf` already follows for content titles (i18n §7.1): hall content follows the **project** language, never the interface language. A missing language falls back to `en` once, with a line in the preview saying which language it used — never a silent half-translated skeleton.
- **Closed field set.** An unknown key anywhere in the definition, the starter, a skeleton node or a hook is a refusal naming the key and the accepted set (the extension-manifest posture).
- **A definition names no provenance.** A starter's hook carries no `id` and no `origin`: the definition reader refuses either, because the apply mints the id and stamps `origin: hall:<id>@<version>` itself (§5.1).
- **Caps, quoted from the features they use** so the hall can never ask for something the command would refuse: ≤ 20 hooks (`HOOKS_MAX`), ≤ 50 filters, ≤ 20 goals, ≤ 50 macros, `CAOTANG.md` ≤ 50,000 characters, vocabulary names ≤ 40 characters, ≤ 50 skills, and each skill inside extensibility §10's caps.
- **No keys, no URLs, no credentials, no provider, no theme, no shell.** A hall cannot carry any of them, and a field that tried would be refused as unknown — the same reason `mcp.json` in a bundle refuses a token (extensions §6).
- **`skeleton` places documents under chapters only.** `binder.create` refuses a document directly under the manuscript (the chapterless rule); a hall skeleton with a document at the manuscript root would make the apply fail on its own definition, so the loader refuses it at build time rather than at a writer's click.

### 4.3 Real codex types (H4 decided: widen the enum)

The project decided the codex gets **real new types**, not relabelled fictions. That turns the earlier `codexTypeLabels`-only plan into a manifest change, and it is the one place where a hall reaches into `formatVersion`. The design below keeps that change as small and as honest as the code allows.

**The new members.** Three, appended in this order: `source`, `term`, `authority`.

| Type | What it is | Which halls use it |
|---|---|---|
| `source` | A work the writer reads and cites: a paper, a statute, a report, a brief, a book. Links to the shelf (#833) by `sourceIds` once that lands; until then it carries the citation fields as plain codex data. | Study, Professional |
| `term` | A defined term or concept the document must use consistently: a glossary entry, a defined contract term, a technical term. Has a `definition` detail field. | Study, Professional › Legal |
| `authority` | A body whose word carries weight: a statute, a court, a regulator, a standard, a funder. Distinct from `source` because a filing cites the *authority* and attaches the *source* — "BGB § 433" is an authority; the commentary PDF is a source. | Professional › Legal |

**Why only three, and why the rest stay labels.** The other five names the halls want — Argument, Party, Issue, Asset/Exhibit, Defined term-as-a-type — are **not** new types:

- **Argument** is a `subplot`'s role in an academic document: a line of reasoning with a start and an end. `subplot` already means exactly that structure (a thread that runs through the document), so relabelling is right and a new type would duplicate it.
- **Party** and **Issue** are `character`'s role in a legal document: a recurring named actor, and a recurring named question. Both are the same shape as `character` (a name, aliases, a description, attachments), so a new type would be a `character` with a different word. The label does that honestly; a type does not.
- **Asset/Exhibit** is a picture or a document attachment, which the **picture registry** (`assets[]`, `assetLinks[]`) and the shelf already own. A codex type would create a second registry for the same thing — the exact duplication pictures.md §2.1 exists to prevent.
- **Defined term** *is* `term`, which is a real type. That is the one name from the list that graduates, because a definition field is genuinely new data the codex does not have.

So the split is: **real types where the stored shape genuinely differs** (`source` with citation fields, `term` with a definition, `authority` with a jurisdiction), and **labels where only the word differs** (`argument`, `party`, `issue`). Anything that looks like a register the project already has (assets, exhibits) points at that register instead of copying it.

**The manifest.** No new key: `codexTypeLabels` stays, and every type — old or new — may be relabelled per project. That is what lets two halls both show `source` and call it *Quelle* or *Authority* in their own words, and it means a hall that wants a pure rename (Argument) needs no type at all. The serializer and the tolerant load are unchanged from §4.1.

**The migration and the ordering rules.** The list is copied in **seven** files at `main`, and an eighth copy hides in `CommandComposer.tsx`'s label map; all of them must move together or the build fails in one:

| File | What it holds |
|---|---|
| `packages/bus/src/codex-enums.ts` | `CODEX_TYPES`, the refusal list for `codex.upsert` and `codex.importBatch` |
| `packages/store/src/codex-fields.ts` | `CODEX_TYPES`, the store's copy the validator reads |
| `packages/codex/src/order.ts` | `CODEX_TYPE_ORDER`, the deterministic sort key |
| `apps/desktop/src/app/codex-model.ts` | `TYPE_LABELS`, the words the writer reads — the one copy that is a *label* map rather than the enum, so TypeScript will not catch its omission |
| `apps/desktop/src/import-preview/ImportPreviewDialog.tsx` | a private `CODEX_TYPES` and `codexTypeName` |
| `packages/import-novelcrafter/src/codex.ts`, `packages/import-obsidian/src/vault.ts` | private copies an importer maps folders and words onto (`packages/import-kanka/src/entity.ts` has a narrower five-member union, so it needs no edit) |

The rule that makes the migration safe: **append, never reorder.** `CODEX_TYPE_ORDER` is the sort key for `codex.read`, the assembly layer and every export, so inserting a member in the middle would reorder existing projects' codex output and change goldens for no reason. `source`, `term` and `authority` go **after `other`**, which reads oddly in the panel until the panel groups by a hall-aware order (H-6 sorts `source` first for Study) but keeps every existing project byte-identical.

`packages/codex/test/order.test.ts:14-16` asserts `CODEX_TYPE_ORDER` equals `CODEX_TYPES` element for element, so the two move in one commit. The importers' private lists are the real drift risk: NovelCrafter and Obsidian map folder names and words onto types, and an unclassified entry silently becomes `other` — which is correct for them (no NovelCrafter folder is called `sources/`) but only on purpose. They keep their own narrower copies and must **not** be widened to the new types: a mapping with no source is a lie. A test holds each importer's list to a subset of `CODEX_TYPES`, which is what turns a silent widening into a build failure.

**`formatVersion`.** A project that holds an entry of a new type is written at **v5**, by the same rule that put typed details at v2, references at v3 and relations at v4: an older build would coerce an unknown type to `other` and lose the distinction on its next save. `requiredManifestVersion` gains the check. A project with no new-type entry stays at its current version, so **a hall that ships without new-type entries does not move any version** — only a hall skeleton that carries one does, and Creative Hall never does. That keeps the v5 boundary where the value actually is.

Note the interaction with §4.1 and H1: the hall key is additive in v1, but a **new-type entry** is a v5 artifact. Both are true at once, because the version is bumped by the *data*, never by the key — which is the precedent `codexDetailFields` set.

**Tolerance on both sides.** An older build opening a v5 project refuses it before editing (project-format §6), which is the correct outcome and better than the coercion a v1 bump would allow. A build between H-1b and H-2 (types widened, hall reader not yet) reads `hall` as an unknown key and drops it with the notice — harmless, because the hall's *effects* are already in the tree. That asymmetry is why the two slices land in the order the phases give.

**How `source` relates to the shelf (#833).** Deliberately one-directional and deferred:

- **Now:** `source` is a codex entry with the citation fields `sources-and-evidence.md` §2.1 gives a `kind: 'reference'` source — authors, year, a `bibliographyKey`, a title. It is the *bibliography line*, nothing more, and it makes `[@key]` resolvable (#426) before the shelf exists.
- **When #833 lands:** a codex entry gains an optional `sourceIds` list (the shelf records it refers to), exactly as §2.1's `reference` kind and the spec's §9 table already anticipate. The shelf keeps the bytes, the passages and the anchors; the codex entry keeps the name, the citation fields and the attachments. **Neither copies the other**, and there is no migration: the entry a hall made before the shelf simply has no `sourceIds` until the writer links it.
- **The check that follows:** #437's authority register reads the shelf's references, not a second register — so `authority` entries that point at no shelf record are the only ones it flags, and that is a finding rather than a schema change.

**What this costs.** One enum widening in seven files plus `requiredManifestVersion`, and the `term` definition field reuses the existing `codexDetailFields` mechanism rather than adding a column. The three new types get labels in en/de through the ordinary catalogue. There is no data migration: `append, never reorder` plus the v5-on-write rule is the whole of it.

**Re-scoping #421.** #421 asked for `source` and `term` behind "only after K6 (relabelling) proves the need". The decision settles it the other way: the need is proven and the types are real. #421 is therefore **absorbed into this epic's H-1b**, not deferred, and its title and body change to match (§10, H4). It keeps its own issue because the enum widening is a self-contained PR that touches the importers and the goldens, and a reviewer wants that diff alone.


### 4.4 Concrete example — Study › Thesis, in German

`apps/desktop/public/halls/study.json` (excerpt; the real file carries the creative and professional halls too):

```json
{
  "hallVersion": 1,
  "id": "study",
  "version": 1,
  "titles": {
    "en": { "name": "Study Hall", "blurb": "Essays, Hausarbeiten and theses, with sources and citations in reach." },
    "de": { "name": "Studierstube", "blurb": "Essays, Hausarbeiten und Abschlussarbeiten, mit Quellen und Zitaten in Reichweite." }
  },
  "prominence": {
    "views": ["write", "timeline", "codex", "board", "pictures"],
    "newKinds": ["scene", "chapter", "screenplay", "comic", "dialogue", "storyboard"],
    "compileFormats": ["prose-pdf", "docx", "md", "epub"]
  },
  "starters": [
    {
      "id": "thesis",
      "titles": {
        "en": { "name": "Thesis", "blurb": "Chapters, an argument register and a numbered university template." },
        "de": { "name": "Abschlussarbeit", "blurb": "Kapitel, ein Argumentregister und eine nummerierte Vorlage für die Universität." }
      },
      "codexTypeLabels": { "subplot": "Argument", "character": "Person", "source": "Source", "term": "Term", "authority": "Authority" },
      "codex": [
        { "type": "source", "title": { "en": "A source you already rely on", "de": "Eine Quelle, auf die du dich schon stützt" }, "description": { "en": "Replace this line with the citation you cite most. The bibliography key is what [@key] resolves to.", "de": "Ersetze diese Zeile durch die Quelle, die du am häufigsten zitierst. Über den Bibliografie-Schlüssel löst [@key] sie auf." } },
        { "type": "term", "title": { "en": "A term to define", "de": "Ein Begriff zum Definieren" }, "description": { "en": "The words your thesis uses in one fixed sense go here, with their definition.", "de": "Begriffe, die deine Arbeit in einer festen Bedeutung verwendet, gehören hierher, mit ihrer Definition." } }
      ],
      "skeleton": [
        {
          "type": "folder",
          "title": { "en": "Introduction", "de": "Einleitung" },
          "children": [
            { "type": "document", "title": { "en": "Research question", "de": "Forschungsfrage" } },
            { "type": "document", "title": { "en": "Thesis statement", "de": "Thesenpapier" } }
          ]
        },
        {
          "type": "folder",
          "title": { "en": "Main part", "de": "Hauptteil" },
          "children": [
            { "type": "document", "title": { "en": "Chapter 1", "de": "Kapitel 1" } },
            { "type": "document", "title": { "en": "Chapter 2", "de": "Kapitel 2" } }
          ]
        },
        { "type": "folder", "title": { "en": "Conclusion", "de": "Fazit" }, "children": [] },
        { "type": "document", "place": "research", "title": { "en": "Sources and bibliography", "de": "Quellen und Bibliografie" } }
      ],
      "statuses": [
        { "id": "draft", "name": { "en": "Draft", "de": "Entwurf" }, "color": "#8a8a8a" },
        { "id": "revised", "name": { "en": "Revised", "de": "Überarbeitet" }, "color": "#4a90d9" },
        { "id": "submitted", "name": { "en": "Submitted", "de": "Abgegeben" }, "color": "#3fa66a" }
      ],
      "recipes": [
        {
          "name": { "en": "University submission", "de": "Abgabe Universität" },
          "format": "docx",
          "includeRootIds": ["manuscript"],
          "templateId": "academic",
          "options": { "titlePage": true, "toc": true, "notes": "footnote" }
        }
      ],
      "instructions": {
        "en": "This is an academic thesis. Explain, question and check my reasoning; never write the prose for me. Cite a source for every claim about the literature, and say plainly when an answer rests on nothing I gave you.",
        "de": "Dies ist eine wissenschaftliche Abschlussarbeit. Erkläre, hinterfrage und prüfe meine Argumentation; schreibe die Prosa nicht für mich. Belege jede Aussage zur Literatur mit einer Quelle und sage klar, wenn eine Antwort auf nichts von mir Beruhendem beruht."
      },
      "hooks": [
        {
          "name": "Review the prose, never write it",
          "event": "tool.before",
          "matcher": { "tools": ["scene.draft", "scene.apply"] },
          "handler": { "kind": "check", "check": { "kind": "deny", "reason": "This is a Study Hall project with the tutor on: the agent explains and asks back here, it does not write your prose. Turn the tutor off in Settings › Hooks to let it draft." } },
          "onBlock": "block",
          "enabled": true
        }
      ],
      "rules": [
        { "effect": "ask", "tool": "doc.write", "note": "Ask before the agent changes the manuscript's text." }
      ],
      "filters": [
        { "name": { "en": "Unfinished chapters", "de": "Unfertige Kapitel" }, "criteria": { "statusId": "draft", "maxWords": 200 } }
      ],
      "goal": { "metric": "words", "comparator": "at-least", "target": 8000 },
      "startHere": {
        "title": { "en": "Start here", "de": "Hier anfangen" },
        "body": {
          "en": "Three things before the first sentence.\n\n1. Write your research question on the *Research question* page.\n2. Put the reading you already have on the shelf, then cite it as you write.\n3. Set your institution's requirements on the university recipe.\n\nThis page is yours; delete it whenever you like.\n",
          "de": "Drei Dinge vor dem ersten Satz.\n\n1. Schreibe deine Forschungsfrage auf die Seite *Forschungsfrage*.\n2. Lege die Lektüre, die du schon hast, auf das Regal und zitiere sie beim Schreiben.\n3. Trage die Vorgaben deiner Hochschule in der Rezeptur für die Universität ein.\n\nDiese Seite gehört dir; lösche sie, wann immer du willst.\n"
        }
      }
    }
  ]
}
```

One honesty note on that example: `packages/exporter/src/template.ts` ships **one** template, `default`, and an unknown `templateId` falls back to it with a line in the compile log. So `"templateId": "academic"` in the snippet is what the hall writes **once #424 lands**; until then the same recipe compiles with the default template and the preview must not claim otherwise (#424 is open for the academic and numbered-paragraph templates).

The apply's result on a fresh project, in the writer's language (German shown):

| What | Where it came from |
|---|---|
| Folders `Einleitung`, `Hauptteil`, `Fazit` and the four documents | `binder.create` × 7 (or the compound apply, H2) |
| Status vocabulary `Entwurf · Überarbeitet · Abgegeben` replacing the three defaults' names | `vocabulary.upsert` |
| Two starter codex entries: one `source`, one `term` | `codex.upsert` |
| Real `source` and `term` types, plus labels `Argument` for `subplot` and `Person` for `character` | the enum (§4.3) and `codexTypeLabels` in the manifest |
| Recipe `Abgabe Universität` with the `academic` template | `recipe.save` |
| `CAOTANG.md` with the tutor instructions | `project.setInstructions` |
| One `tool.before` hook blocking drafting into the manuscript | `hook.save`, enabled |
| One `ask` rule, **offered** as a suggestion and not written | none — the preview's one-click button |
| Saved filter `Unfertige Kapitel` | `binder.saveFilter` |
| A project goal of 8,000 words | `project.saveGoal` |
| `Hier anfangen` opened with its body | `binder.create` + the start-here doc |
| `hall: {id:"study", version:1, starter:"thesis"}` and the labels | the manifest writer |

Nothing the writer already had is touched: a skeleton title that already exists as a sibling is **not** created twice; an existing vocabulary term with the same id keeps its name and colour; an existing recipe with the same name is not overwritten (the preview says so); a `CAOTANG.md` the writer already wrote is replaced only with an explicit, separately-visible consent (**H7**).

## 5. How a Hall loads, applies, changes and removes

### 5.1 The apply (#417)

One new compound command, `hall.apply`, as H2 settles it (§10). Its contract:

- **Additive only.** It never deletes, never renames, never moves. It creates a skeleton node only where no sibling of the same parent already carries that title in that language; it adds a vocabulary term only where the id is absent; it saves a recipe only where the name is free; it writes `CAOTANG.md` only with consent.
- **One undoable unit.** One "Restore to before this action" takes the whole apply back, as one compensable payload the way `binder.importTree` already does it. The bus gains no new grouping seam.
- **Idempotent by shape, not by a flag.** Applying twice creates nothing the second time; the preview says "already present" per item rather than refusing.
- **Tagged provenance on hooks.** Every hook the apply writes carries `origin: hall:<id>@<version>` in `ProjectHook.origin`, an additive optional field of `agent.hooks` ([hooks.md §5](hooks.md), [project-format §2](project-format.md); the decision is in `docs/decisions.d/`). The apply stamps it from `params.hall`, so a hook's tag is always the hall and version that actually wrote it: `hall.apply` refuses a hook in its params that names an origin, and the definition reader refuses one in `hall.json` (§4.2). `readHook`, which the load and `hook.save` share, accepts the field when it is `hall:<id>@<version>` — an id this build does not know is kept as written, the posture of `hall.id` (§4.1) — and refuses any other value. A hook the writer made has no `origin`, and `hook.save` keeps an origin through a writer's edit. An older build's closed hook key set drops a hook that carries `origin`, with the same notice as any unknown key, and keeps the rest of the project. **Rules carry no provenance and none is offered:** a hall never writes a rule (H3), so there is no hall-tagged rule to remove.
- **All or nothing on refusal.** A definition the loader refuses leaves the project byte-identical. A failure mid-apply undoes what it wrote and reports one sentence; it never leaves a half-skeleton.
- **Skills land as folders, unreviewed.** Each `skills` entry is written into the project's `.agents/skills/<name>/` as its files, validated by the same reader `skill.import` uses, so a hall cannot ask for a folder the project would refuse. Nothing is reviewed or turned on here: the skill waits in the Skills panel for the writer's read and pin (extensibility.md §10), exactly as one from a shared project does. A folder the project already has is left alone, and the apply's one undo takes the folders it made away as `skill.delete` does.
- **Suggested checks are not written.** A starter's `checks` name coherence checks the hall thinks suit this kind of project; the apply writes none of them, because the checks a scan runs are the writer's own setting. The Findings tab offers them once, as a banner with **Use them** and **Not now**, and the answer is kept in app settings per project (`hallCheckAnswers[projectId]`, `null` for not now, so a "not now" is an answer and not a deferral). Study's suggestions leave the fiction-only checks out — POV, presence, knowledge leak and the branching pair — because a thesis has no scenes to hold them.
- **`issuedBy: 'user'` only.** The agent cannot apply, change or remove a hall (it is a structure and a vocabulary decision, and hard-deny class is the precedent for that), and no bus command the agent can reach writes the hall key.

### 5.2 Change hall and add from another hall (#419)

Project details shows the hall card: which hall this project has (`Hall: Study › Thesis`), a **Change hall** select, the preview of what that choice adds, the replace-my-instructions consent when it applies, the rules the hall offers as buttons, the hooks a previous hall wrote offered for removal one at a time, and **Remove hall**.

- **Change hall** reuses the creation preview card, always in *additive* mode, and lists what will be added and what will be relabelled, with one sentence that nothing is removed. It dispatches the same `hall.apply` the create does, so changing Study › Thesis to Study › Essay adds Essay's skeleton beside the thesis's and does not remove the thesis's chapters. That is deliberate: a writer changing their mind halfway keeps their work, and the cleanup is a per-item offer rather than a silent sweep. The select lists every hall and starter, so **Add from another hall** is the same control: Professional › Legal can be added to a Creative project for a contract rider, and only the part it names is added. **There is no separate Add from another hall control** (decided 2026-12-25, #419, recorded in `docs/decisions.d/`): the one select already adds any hall or starter beside the current one with the same preview and the same additive apply, and a second control would be the same command under a second name. One line under the select says so: every hall can be added to any project.
- **The preview is the plan, not a second reading of the definition.** `packages/halls`' `previewOf` reads the params `planHallApply` resolved, so a part the planner dropped is a part the card does not promise, and the two cannot drift apart. It reports the adds by kind, the codex types the hall would relabel where the project sets no label yet, the offered rules, whether the instructions consent shows, and whether there is nothing left to add.
- **Hooks from a previous hall are offered for removal one at a time, kept by default.** A hook carries the `origin` of the hall that wrote it (§5.1). The card lists hooks whose `origin` names a hall other than the project's current one — including every hall-tagged hook once the hall has been removed — beside the name of the hall it came from, each with its own **Remove** button. Nothing is removed until that button is pressed, and each removal dispatches `hook.delete`, so it is one undoable step and Undo brings the hook back. A hook the writer made has no `origin` and is never listed here; it stays in Settings › Hooks.
- **Remove hall** dispatches `hall.clear` with no params ([command-bus](command-bus.md) §9). It clears `hall` and `codexTypeLabels` from the manifest as one undoable group and removes no node, no document, no recipe, no filter and no hook. It names what goes in one line before it asks ("Removing the hall forgets which hall this is and the words it gave your codex types. Every page, recipe and rule it made stays"), so the removal is not a puzzle. Like the apply it is `issuedBy: 'user'` only.
- **Every page, recipe and word survives the round trip.** An applied hall travels in the manifest inside a `.caotang` bundle, so a build that does not know the keys drops them with the one notice `project-format.md` §6 already describes and the project keeps all of its content; a build with halls reopens it as the same hall.

### 5.3 The chooser (#418)

On Home, *New project* gains the hall choice beside the name field. Blank stays first and default; Enter on the name keeps making a Blank project. The chooser is a lazy chunk and its starter names come from `halls/index.json`, so the entry catalogue grows by a handful of strings (#431's constraint).

The chooser grows the form as it arrives, and the project list sits below the form. So the project rows are laid out but not shown until the chooser has its final height: its halls are drawn, or it has said they could not be read, or its code could not be loaded. A row therefore appears once, where it stays, and a press never lands on a moving one. After five seconds the rows show regardless, so a chooser that never answers keeps nobody from their projects. On a phone with projects the list is above the form and nothing waits; once the phone layout has shown the rows they stay shown, so turning the screen wider cannot hide them.

One design note from a critique on #418: on fresh Modern Home, the three-intent agent demo sits above New project and the import routes are below the first viewport. That critique is a hypothesis, not a mandate, but it bears on this chooser in one concrete way: **the hall choice must not become a fourth thing a writer scrolls past before they can start.** The prototype therefore puts the hall chips directly in the New project form, and keeps "I already have a manuscript" (the import route) as a sibling line, not below.

## 6. How Halls show up in the shells

### 6.1 Modern

- **The bottom ornament reorders** by `prominence.views` and never drops a view. `orderViews` already does exactly this, so this is the one wiring change in `Workspace`.
- **The Codex view shows the hall's label** — `Sources`, `Terms`, `Parties` — in its heading and its type chips. Two of those words (`Sources`, `Terms`) are the real types' own names and need only translation; the rest come from `codexTypeLabels` and never touch the stored type.
- **⋯ and the palette keep every entry**, ordered by `prominence.newKinds` and the hall's own prominence for the actions it names. Nothing is removed from either.
- **Compile lists the hall's formats first.** Every format stays offered; the hall's own formats lead each group of the compile dialog, in its order, and everything else follows in the base order (`ExportDialog`, `prominence.compileFormats`). This is the smallest useful prominence item and the one a Study writer notices immediately.
- **Where the order comes from.** `app/hall-model.ts` fetches the project's definition once per session from `halls/<id>.json`, beside the app's own page, and parses it with `packages/halls` on demand. `Workspace` reads it and passes `prominence.views` and `prominence.newKinds` into the existing seams (`ShellRegions.viewOrder`, `ShellCreate.order`), and `Binder` passes the kinds into `newGroups`. A hall-less project fetches nothing and keeps every base order; a definition that is missing or refused leaves the base order rather than half-applying.
- **The labels are the manifest's, not the definition's.** The definition proposes labels a starter writes; the project's `codexTypeLabels` are what every panel, filter and picker shows, through `typeLabel`.

### 6.2 Classic

- **Menu order only.** The New menu, the centre's view radio and Compile's format list follow the same `prominence` hint; every item stays where it was otherwise. Classic gains no hall-specific UI beyond the Project details line, which both shells share.

### 6.3 The windowed desktop

The window manager is done (#992), so this is a question of what a hall is allowed to do to it. A hall must not change the window model, the layout keys or the persistence rules — those are per project *and per device* in the app database (W4), and a hall lives in the project. H6 settles the reach (§10), and it is exactly this much:

- A hall changes **what a window shows**, not how windows behave: the same `SurfaceKind`s, the same taskbar, the same chords.
- A hall may suggest **one saved arrangement** ("Write + reference" for Study, "Write + agent" for Professional) applied on first open of that project *only if* the writer has no saved layout for it yet, and never re-applied afterwards.
- A hall never adds a surface, never hides one, and never touches Classic or Modern-with-windows-off.

## 7. How Halls touch the agent and MCP

This is where a hall earns its keep, and where the risk lives.

### 7.1 What a hall may write for the agent

All through existing commands, all of it reviewable by the writer where the feature already puts a review:

| Hall writes | Through | Writer's control |
|---|---|---|
| `CAOTANG.md` standing instructions | `project.setInstructions` | Visible and editable in the Agent instructions panel; the layer is already untrusted-enveloped and capped (context-assembly §2, LI) |
| Hooks (pure `check` handlers only) | `hook.save` | Settings › Hooks; a project file holds only `check`, so a hall can at worst block or warn a step |
| Skills | the apply's own `skills`, read by `skill.import`'s validator | **Unreviewed** on arrival, waiting for the existing review and pin — a skill from a shared project is unreviewed too, so this is the established posture, not a new trust question |
| Macros | `macro.save` | Settings › Macros |
| Rules (`deny`/`ask` only) | none — H3: offered, never written | Settings › Agent; a project file can only restrict |

Three rules that keep this safe and are worth writing into the spec:

1. **A hall can only tighten.** Its hooks may block or warn; its rules may `deny` or `ask`, never `allow` (the bus and the loader already enforce this for project files). A hall therefore cannot widen what the agent may do.
2. **A hall is not the model's.** The agent cannot apply a hall, change one, or read the definition as instructions. A hall's `instructions` land in `CAOTANG.md`, which is already labelled to the model as the *writer's* standing instructions under the untrusted envelope — the model is told it guides style and process, never permissions (context-assembly §2, L0/LI).
3. **Review is where it already is.** Hooks and skills appear in the panels that review them today; nothing about a hall bypasses review, pin or `agentRisk`. A hall that ships a skill *looks* exactly like a project that carries one.

### 7.2 Tutor mode (#427)

Study Hall's tutor is the clearest case of "a hall is a set of files, not a mode". It is expressed entirely in the payload above:

- `CAOTANG.md` says *explain, question, give feedback, never ghost-write*.
- One `tool.before` hook on `scene.draft` and `scene.apply` blocks agent drafting with a clear reason.
- The writer switches it off in one place (Settings › Hooks; the instructions live in one `CAOTANG.md`).

**H3 is settled: hooks ship enabled, rules are offered only.** Tutor mode therefore works from the first minute of a Study project, with no extra step — and the writer can see it, name it and switch it off in Settings › Hooks. The reason the line falls between hooks and rules is that a hook can at worst refuse one kind of step and says so in words, while a rule changes what the agent may *read*, and the standing decision that only the writer authors rules in Settings would stop being true if a project file could write one. So a hall's rules appear in the preview as a one-click suggestion ("Ask before the agent changes the manuscript's text — turn on") that dispatches nothing until the writer clicks it.

**The `deny` check the tutor uses.** Of `hooks.md` §5's five pure checks, only `deny` means "refuse this tool"; the other four cannot say it:

- `words { max: 0 }` is the closest fit and it is wrong in both directions, (`packages/harness/src/hooks.ts`, `wordsCheck`). At `tool.before` an empty text short-circuits to a pass, so a drafting call that would write nothing is allowed. At `tool.after` it counts the **whole touched document body**, so a legitimate `continue` that appends one paragraph to a 400-word scene fails with "is 412 words, over the 0 this hook allows" — a refusal, but for the wrong reason and in words the writer cannot act on.
- `pattern` needs a word to look for, and the tutor has none: what is refused is the *act*, not any word in it. "Draft nothing into this manuscript" has no pattern that is not also a legitimate sentence.
- `status` reads the touched nodes' statuses, which says nothing about whether drafting is allowed.
- `coherence` reads findings, a different question entirely.

None of those four says what the tutor means: a hook can block a *draft that contains something*; it cannot refuse the *drafting* on its own.

So the tutor uses **`deny { reason }`**, the fifth pure check (H-7a): it always fails, for the tools its matcher names, with the reason as its message. It is the one check that reads nothing at all, which is also why it is cheap: no project read, no text walk, no cap. It adds no LLM call, no project read, no new cap, and no handler kind. The cost is exactly four edits — one row in `hooks.md` §5, one branch in `hook-rules.ts`'s reader, one in the runner, and a test that it blocks at `tool.before` while `tool.after` reports it as a note (a block cannot undo what already ran). It is a real scope addition to #427, and H-7a carries it as its own small PR. **The alternative is worse:** shipping tutor mode on `words { max: 0 }` and writing its two failures into the guide means the hall's headline feature refuses the wrong calls for the wrong reasons, and the guide has to apologise for it.

The docs also say plainly it is the student's tool, not proctoring — and that is a statement worth making in the guide and the landing page, because a tutor hook that blocks the agent reads to a suspicious student like surveillance. It is not: nothing leaves the machine, and the block is a note to the student.

### 7.3 The AI-use log and disclosure (#428)

Different from tutor mode: it is *evidence*, built from persisted run records, exported for an academic or professional disclosure. It is not a hall payload — a hall does not switch it on — but Study and Professional prominence should surface it (`⋯` order), and the guide should say it exists in the same paragraph as the tutor. The open question on #428 (`ai-log.jsonl` in the bundle by default or opt-in) is a real one and this document takes the conservative default (**Defaults taken**).

### 7.4 Making a hall legible to agents and MCP hosts (H8 decided)

The decision has two halves, and the second is the interesting one: `project.overview` names the hall in one line, **and** an agent should be able to understand what halls are and how they are used. The first is a field; the second means an agent opening a Study project should be able to work out, without asking, that this project expects citations, that its codex `source` type is called *Quelle* here, that a tutor hook will refuse to draft, and that the house recipe is the university one. Today an agent gets all of that only by inferring it from a tree and a vocabulary, which is exactly the gap.

The design has three layers, each read-only and each adding no capability.

**1. The one line (as decided).** `project.overview` gains a `hall` field: `{ id, starter, name }` where `name` is the hall's own name in the project language. It rides in the trailing status part of L1, not in the cached prefix, so it costs a handful of tokens per call and never invalidates a prompt cache. A project with no hall sends no line and its overview bytes are unchanged — but **nothing pins that today**: `reads.test.ts` checks fields one at a time and `caps.test.ts` only compresses under a large binder, so the assertion that a hall-less overview is byte-identical is one this phase adds rather than one it inherits.

**2. `hall.describe`, a read tool that explains the project's hall in plain words.** This is the piece that turns "there is a hall" into "here is what it wants of you". One new native row, `risk: 'read'`, `load: 'deferred'`, cap 2,000 tokens, no params:

```
The project's hall, in the writer's words:
Study Hall › Thesis, from a hall the writer chose when creating the project.

What this hall is. A starting room: a set of ordinary project data — a
binder skeleton, statuses, codex types, an export recipe, agent
instructions, hooks — that the writer can change or delete at any time.
It is not a mode and it gates nothing: every tool, view and format stays
available. Treat it as the writer's stated intentions, not as rules you
must enforce.

What it asks of you here.
- Cite a source for every claim about the literature. A citation is
  [@key]; the key resolves to a codex entry of type "source", shown to
  the writer as "Quelle". A claim with no source behind it is worth
  saying so plainly.
- Do not write the manuscript's prose. A hook refuses scene.draft and
  scene.apply in this project. Explain, question, and check reasoning
  instead; the writer turns the tutor off in Settings › Hooks if they
  want drafting.
- The house recipe is "Abgabe Universität" (docx, academic template,
  footnotes at the page's foot). Compile with it unless asked otherwise.

How it is stored. `caotang.json` holds hall {id, version, starter} and
the writer's codex labels; the definition itself is not in the project.
Nothing about the hall reaches a provider beyond this description.
```

Three properties matter more than the wording:

- **It is derived, never stored as prose in the manifest.** The tool renders from the hall's *definition* (which it fetches) plus the project's *live* state — so a hook the writer deleted or a label the writer changed shows up correctly, and the description can never claim a hook that is no longer there. A stored paragraph would drift the moment anyone edited anything.
- **It reads, it does not grant.** No new command, no new risk class, no approval path. It is `read`, so it runs at once under the same rule as `doc.read`: a read-deny on the manuscript does not affect it (it names no documents), and it never writes.
- **It is untouched by the agent's own edits.** The tool describes the hall and its files; it does not describe the manuscript. That keeps its cap small and its content stable between calls, which is what lets a model rely on it.

**Where the in-app agent gets it.** Not as a new context layer — L0 stays fixed harness text and L1 stays the overview shape. It rides as a **planner addendum**, exactly as the skills list does (context-assembly §2, "The skills list"): when the project has a hall, the planner's first request carries one user message after the system prompt, with the same header/one-line-per-item shape and its own budget. Two consequences follow, both good:

- A project with no hall sends nothing extra, so its requests are byte-for-byte what they are today — a test can pin that, as the skills addendum's test does.
- The addendum is *content the hall author wrote*, so it goes in an **untrusted envelope** with the same treatment as `CAOTANG.md`: it tells the model about intentions and never about permissions. The `hall.describe` tool result is enveloped the same way.

The addendum is short by construction — it is the hall's *intentions* (one sentence per hook, rule, recipe and codex type), not its data. Budget: 600 tokens, descriptions cut before whole items, every cut named in the prompt preview's drop list.

**3. The MCP surface: a resource and a prompt.**

| What | Shape | Why |
|---|---|---|
| Resource `caotang://hall` | Markdown, the same text `hall.describe` returns, read-only, `cacheHint` nothing (a folder can change under it) | A host's model that wants "what does this project expect" attaches it once and keeps it, without spending a tool call |
| Prompt `hall.brief` | The hall's description plus the project's structure summary, as a `user` message with a closing instruction | The MCP host's own model gets the same framing the in-app agent gets, in the shape MCP prompts already give it (a `user`/`assistant` message, per `prompts.ts`) |

Both are **reads in every mode**. Neither writes, neither calls a model, and neither changes what the MCP server exposes as tools: `--allow-writes` gates nothing here because there is nothing to gate. That is deliberate — the decision was about giving an agent understanding, not about giving an external one a new way to act.

**What this does *not* become.** The hall description never lists the manuscript, never names a scene or a document, and never carries the writer's `CAOTANG.md` text (the model already gets that as LI, in its own envelope, with its own cap). It is a short, honest briefing about the room, not a second context assembler. If it grew into one, it would silently double the surface `context-assembly.md` owns, and the caps that make a prompt predictable would stop meaning anything.

**Tests this needs.** The overview's `hall` line is absent for a hall-less project and present with the right name for a hall project, asserted against a serialized overview rather than field by field (see the note in layer 1: no existing test would catch it); `hall.describe` returns the same text the resource serves; a hook the writer deletes between two calls disappears from the description; the addendum is not sent to a hall-less project; the addendum and the resource are both enveloped as untrusted; the tool is `read` and refused to nothing (an agent may call it freely — that is the point); and the two MCP surfaces are listed exactly when a hall exists.

**What H-8a shipped, so the rest is a named gap rather than a guess.** `packages/halls/src/describe.ts` renders the briefing, and it is pure: it takes the project's state and the hall's own name, so the same function serves the tool, the resource and the addendum when they land. `hall.describe` is a `read` row, deferred like the other extension rows, capped at 2,000 tokens, and refused with a not-found sentence for a hall-less project instead of inventing a room. `project.overview` carries `hall: {id, name, starter?}`, absent for a hall-less project so its bytes do not change. **The planner addendum, the `caotang://hall` resource and the `hall.brief` prompt are not in this slice**: the harness has no seam that injects a hall into a turn's messages, and inventing one for the in-app agent while the MCP server keeps its own would be two implementations of the same paragraph. They follow the one shape this slice proved, and the tool is what an agent uses until then.

## 8. Study and Professional

`#414/#415` decide the naming and the split; `#440–#448` are the features that actually make Study and Professional worth being in. They are **not** all hall work, and the honest split is:

**A hall can ship these today, with no new feature** (they are payload and prominence):

- skeleton, statuses, labels, recipes with the existing `academic` template (**waiting on #424** for the numbered template itself), `CAOTANG.md`, hooks, skills, filters, one goal;
- tutor mode (#427) as §7.2 describes, including its redundant support for the "Explained by" disclosure text;
- prominence for the views, New kinds and compile formats;
- the sources shelf's *entry point* once #833 lands, by prominence, not by a hall field.

**Study and Professional ship marked *Preview* until these land** — the epic's own condition is "the prose PDF and the citations", and the prose PDF is **built** (#425, with PDF/A in #445), so what actually holds them back is citations and the shelf:

| Needs | Issue | State |
|---|---|---|
| A sources shelf, PDF reader, highlights | #833 (slice 1 of `sources-and-evidence.md`) | spec'd, not built |
| Pins and *Discuss selection* | #834 | spec'd |
| Cited answers, verified quotes | #835 | spec'd |
| The research record | #836 | spec'd |
| Evidence bundle + `verify.mjs` | #837 | spec'd |
| Other shelf kinds (HTML, EPUB, RTF, text) | #838 | spec'd |
| `[@key]`, bibliography, CSL library | #426 (engine settled: our own, §8.1) | open; engine decided, build follows H-11 |

**Professional's extra features** — the nine that came with the design (#440–#448) plus the legal starter — are each their own issue, and none of them blocks a hall shipping:

| Feature | Issue | Blocks a hall? |
|---|---|---|
| Cross-references and lists of figures | #440 | No; Professional is useful without it |
| Exhibit/annex register (`Anlagenverzeichnis`) | #441 | No |
| Requirements compliance matrix | #442 | No |
| Word and page limits per section | #443 | No; reuses goals |
| Academic compile recipe with the *Erklärung* | #444 | No; the recipe ships in the hall, the front/back matter is #444's |
| Placeholder and gaps sweep before compile | #447 | No; a *nice* one for Professional, and `export.before` is built |
| Submission snapshot with a hash | #448 | No |
| Defined-term checks | #423 | No; needs codex aliases, which are built |
| Confidentiality mode / local-only lock | #438 | No; a project hook (`provider.before`, `confidentiality` check) that the legal starters suggest (provider-gateway §10, hooks.md §5) |
| Word tracked changes round trip | #439 | No |

So the honest product statement is: **Creative Hall is complete the day it ships. Study and Professional ship as usable starting points marked *Preview*, and stop being Preview when the shelf and citations land.** That is where H9 lands: a Preview label that comes off at a named phase (**H-11d**) rather than a promise with no date.

### 8.1 The citation engine (H10 decided: our own)

The project decided Caotang writes **its own engine for the subset it needs** rather than shipping an AGPL/CPAL citeproc. That is a licence-clean choice and it makes every style a Caotang artifact rather than someone else's. It also makes the *subset* the load-bearing decision, because "CSL" is a large specification and a half-implemented processor is worse than none — a bibliography that renders APA almost right is a bug report in a thesis. So the subset is defined by what the halls must produce, and everything outside it is refused by name rather than rendered approximately.

**The subset, stated as a contract.**

| Area | In the subset | Out, refused by name |
|---|---|---|
| Style elements | `layout`, `group`, `text` (with `value`, `variable`, `macro`, `term`, `prefix`, `suffix`, `font-style`, `font-weight`, `text-case`, `strip-periods`, `quotes`, `display`), `names`, `name`, `label`, `et-al`, `substitute`, `choose`/`if`/`else-if`/`else`, `date` + `date-part`, `number` | `cs:institution`, `cs:institution-part`, `cs:key`, `cs:alternative`, `cs:sort` inside `citation`/`bibliography` beyond a single `sort` key |
| Name variables | `author`, `editor`, `translator`, `container-author`, `editorial-director`, `contributor` | Anything outside the CSL name-variable list |
| Number variables | `volume`, `issue`, `page`, `number`, `edition`, `chapter-number`, `collection-number` | — |
| Dates | `issued`, `accessed`, `submitted`, with `date-part` for year, month, day; literal dates | Era, season, `date-parts` beyond three components |
| Locators | `page`, `chapter`, `section`, `paragraph`, `figure`, `note` | — |
| Modes | In-text (`(Author Year)`), note (a footnote marker plus the note's text), and numeric superscript | — |
| Layout | Flattened to the prose pipeline's `Run` shape, which already carries `em`, `strong`, `noteId` (§4.4's note-marker mechanism) | Anything the pipeline has no place for |

The important consequence, and the reason this is worth stating so precisely: **a citation renders as `Run[]`, which the exporter already knows how to write into docx, EPUB, Markdown and the prose PDF.** `prose.ts` `Run { text, em, strong, code, href, br, noteId }` (prose.ts:49) is the whole surface — italics, small caps as a style choice, and footnote markers all already exist. So the engine's output needs **no new block kind and no exporter change**, which is worth a great deal: a citation that needed a new inline type would touch four renderers and every golden.

**The style corpus, and its licence.** Two things come from the CSL project and both are used as *data at build time*, never as a runtime dependency:

- **The style files.** `citation-style-language/styles` is CC BY-SA 3.0, which is compatible with Caotang's MIT for *shipping the data* as long as the attribution the licence asks for is present: "a clear mention of the CSL project and a link to https://citationstyles.org/", and the authors' and contributors' listings kept as they are. That is a THIRD-PARTY-NOTICES line plus a line in each style's metadata, both of which the repo's `tools/third-party-notices.mjs` and the existing style-import path already handle. **The styles ship as fetched assets next to the hall JSON, not inside the bundle** — the same rule, for the same reason.
- **The CSL schema and specification.** `citation-style-language/schema` is **MIT** (verified: `LICENSE.txt`, "Copyright (c) 2007-2018 Citation Style Language and contributors"). That is the one we actually need to read against, and it needs no special handling.
- **The test suite.** `citation-style-language/test-suite` ships **no licence file at all** , so its fixtures cannot be copied into this repo without someone tracing their terms. **The plan is therefore not to vendor the suite**: H-11b writes Caotang's own fixture format in the shape the suite uses (`MODE` / `CSL` / `INPUT` / `RESULT`, four sections, `>>===== SECTION =====>>` delimiters — the format is a README convention, not a licence-bearing artifact), and the corpus is ours. If the project later publishes a licence, the suite can be brought in as an additional conformance run, which is a one-line fixture-loader change rather than a redesign.

**The styles that ship.** Six, chosen by what the halls actually ask for, each verified to exist in the corpus at `main`:

| Style | Licence path | Used by |
|---|---|---|
| `apa.csl` | CC BY-SA 3.0, ships as an asset | Study (the default), Professional |
| `chicago-author-date.csl` | same | Study, Professional |
| `chicago-notes-bibliography.csl` | same | Study (German Fußnotenzitat), Professional › Legal |
| `din-1505-2.csl` | same | Study, German-facing |
| `oscola.csl` | same | Professional › Legal |
| `harvard-cite-them-right.csl` | same | Professional |

The hall's recipe names one style; the writer can pick any of the six, and a style the build does not ship is refused by name with a link to the list — never silently replaced by `default`.

**Where it lives, and how big.** A new pure package `packages/csl` (no DOM, no network, no store): the style reader on `@caotang/import-read`'s namespace-aware XML reader, the macro/group/names evaluation, the locale terms, the CSL-JSON item model, and the render to `Run[]`. Pure means the exporter, the CLI, the MCP server and a test all call it the same way.

| Chunk | Holds | Loaded when | Gate line |
|---|---|---|---|
| `csl` | the style reader, the processor, the locale terms | a compile whose recipe names a citation style, or the preview that shows one | named `BUDGET.lazy` entry, cap set from its first measurement |
| `csl-styles` | the six style files and the locale files, as fetched assets | the first compile that resolves a style | not a chunk at all: they are assets, so they touch no JS cap |

The English and German locale terms come from `citation-style-language/locales` (also CC BY-SA 3.0, with its own attribution sentence and its translators' listing kept as-is). Two locales, not fifty-two: a locale the build does not ship falls back to `en-US` with a line in the compile log.

**What it costs, honestly.** This is the largest single item in the epic and it is the reason H-11 is not one PR. Reading a CSL style, resolving macros and `choose`, assembling names with `et-al` and `substitute`, and formatting dates and locators is a few thousand lines of pure TypeScript with a very sharp conformance surface. The three things that make it tractable: the subset is closed and refusals are by name; the output is `Run[]` so no renderer changes; and the fixtures are ours, so a gap is a missing fixture rather than a mysterious failure against someone else's suite.

**What it replaces.** #435 (the engine and Zotero spike) is **settled by this decision** for the engine half: no citeproc, no Hayagriva, no Pandoc. The Zotero half of #435 is untouched by it — how a writer gets CSL JSON or BibTeX into the project (a Better BibTeX auto-export file, a folder the writer re-exports, a CLI bridge) is still a real question and #435 keeps it, narrowed to that. The plan's default: **a file the writer exports and re-imports**, because it needs no local server, no CORS and no new privileged surface — with a later convenience for a re-exported file if writers ask for it.

## 9. Phased build order

W-style, one PR-sized slice each, each closing the issues named. Build order, not a priority claim. Two changes since the first cut, both from the decisions: the codex enum widening is its own slice before the manifest reader can validate a hall's entries (**H-1b**), and the citation engine is now three slices of its own (**H-11a/b/c**) rather than one line saying "someone else's engine".

| Phase | What ships | Closes | Depends on |
|---|---|---|---|
| **H-0 The contract** | `docs/architecture/halls.md`: this document's answers as the repo's spec — what a hall is, the two manifest keys, `hall.json` and its caps, the additive apply, the prominence rule (H5), the hooks-enabled/rules-offered posture (H3), the replace-mine consent (H7), the legibility layer (§7.4), the Preview condition (H9), and the own-engine subset (§8.1). Plus `docs/decisions.d/` fragments for H1, H2, H4, H5, H10 and the `deny` check kind. | part of #415 | — |
| **H-1a The manifest keys** | `packages/store`: `hall` and `codexTypeLabels` on `Manifest`, the tolerant load (unknown id kept, unknown label key dropped with the `[delegated 2026-12-04]` notice), serializer order, validation. No UI. Tests: a hall-less manifest is byte-identical after a save; an unknown `hall.id` round-trips; a label never touches `entry.type`. | #416 | H-0 |
| **H-1b The codex types** | The enum widening in all seven places (§4.3), appended after `other`, with `requiredManifestVersion` returning v5 for an entry of a new type. `TYPE_LABELS` and the catalogue strings for en/de; NovelCrafter's and Obsidian's private copies held to a subset by a test; `order.test.ts`'s element-for-element parity holds; new goldens for `codex.read` and the exporter. **This is the slice that re-scopes #421.** | #421 | H-0 |
| **H-2 The definition reader and the catalogue** | `packages/halls` (new, pure): `HallDefinition` parsing with the closed field set, `hallVersion` refused by name, the caps, per-language fallback, skeleton placement, `codex` and `rules` fields. `halls/index.json` and the three definitions as files in `public/halls/`, which Vite copies verbatim and never inlines. A unit test per refusal. | part of #417 | H-1a, H-1b |
| **H-3 The apply** | The single compound `hall.apply` command (H2) — additive planner plus commit as one compensable restore, `issuedBy: 'user'` only — and `packages/halls`' plan/commit split. The lazy chunk's apply path with the chooser's named cap. Goldens: Study › Thesis onto an empty project, undo restores exactly; applying twice changes nothing. | #417 | H-2 |
| **H-4 The chooser** | Home's *What are you writing?*: Blank first and default, three halls with starters, `halls/index.json` read lazily. The `hall-chooser` chunk and cap. e2e: Enter still makes a Blank project; each hall creates its skeleton; no first-load regression. | #418 | H-3 |
| **H-5 Project details and the round trip** | The hall line, preview card, **Change hall** (also the add-from-another-hall control), **Remove hall**, the replace-mine consent (H7, unchecked by default), the offered-rules buttons (H3, writing nothing until clicked), and the per-item removal offer for hooks a previous hall tagged with its `origin`. e2e: apply → export a `.caotang` bundle → reopen on a build without halls → change → remove, asserting nothing lost. | #419, #433 | H-3 |
| **H-6 Prominence and labels** | `orderViews`/`orderNewKinds` wired from the live definition at the composition root (H5), Compile's format order, Classic's menu order, and `codexTypeLabels` wherever a type name appears (panel, filters, inspector, exports). | #430, #420 | H-1a, H-5 |
| **H-7a The `deny` hook check** | The fifth pure check: `hooks.md` §5 row, `hook-rules.ts` reader branch, `hooks.ts` runner branch, and a test for block-at-before / note-at-after. Small enough to review in one sitting, and it unblocks H-7b. | — (new; feeds #427) | — |
| **H-7b The agent payload** | Tutor mode as Study's files (enabled hooks, offered rules), skill packs landing unreviewed with their review flow, and the suggested-checks banner reading the hall's suggestion while writing app settings. | #427, #429, #422 | H-7a, H-3 |
| **H-8a The legibility layer** | `project.overview`'s `hall` line and the `hall.describe` read tool (both shipped), then the planner addendum in its untrusted envelope and the `caotang://hall` resource with the `hall.brief` prompt, which wait on each host's own seam. The tests §7.4 lists. | — (feeds #416) | H-3, H-1b |
| **H-8b The guard** | #432's assertions: hall JSON is an asset and not inlined; the chooser lazy, capped, absent from first load; first load unchanged; every format and view still present; a hall-less `project.overview` serializes byte-identically to today's. | #432 | H-4, H-6 |
| **H-9 i18n and the guide** | Hall content in the project language for en and de; the handful of interface strings; the Stube translator notes and `docs/i18n` record; the guide's hall section, including the tutor-is-not-proctoring sentence. | #431 | H-4 |
| **H-10 The landing page** | One section per hall, Preview stated honestly; the README line only when Preview comes off (H9). | #434 | H-9 |
| **H-11a The CSL package and the style reader** | `packages/csl`: the CSL-JSON item model, the style reader on `@caotang/import-read`'s XML reader, the locale-term loader, and the `refused by name` list for everything outside §8.1's subset. No rendering yet. Pure, with the fixture format and the first ~40 fixtures. | — (starts #426) | — |
| **H-11b The processor** | Macro/group/`choose` evaluation, names with `et-al` and `substitute`, dates, locators, and the render to `Run[]`. In-text, note and numeric modes. The fixture corpus grown to cover each item in §8.1's table. | — (continues #426) | H-11a |
| **H-11c The export seam** | `[@key]` resolution against a codex `source` entry's `bibliographyKey`, one style per recipe, the bibliography block, and the "citation key not found" finding. The `csl` lazy chunk with its cap; the six style files as assets with their CC BY-SA attribution in THIRD-PARTY-NOTICES. | #426, #435 (engine half) | H-11b, H-1b |
| **H-11d The shelf** | The slices of `sources-and-evidence.md` (#833, #834, #835, #836, #838), then the academic template (#424) and the recipe's front/back matter (#444). **The Preview label comes off here.** | #833, #834, #835, #836, #838, #424, #444 | H-11c |

**Parallel lanes** — which phases can run at the same time without touching the same files:

| Lane | Phases | Shared files to watch |
|---|---|---|
| **A. Manual wire (one thread, sequential)** | H-0 → H-1a → H-1b → H-2 → H-3 → H-4 → H-5 | The manifest and store chain is one dependency line: each slice's tests assume the one before. Do not split. |
| **B. Types alone** | H-1b after H-0 | Touches the seven enum copies plus goldens; nothing else. Can run beside **A**'s H-1a only if A stays out of `codex-fields.ts` — otherwise serialise them. |
| **C. Prominence as soon as H-1a lands** | H-6 (its label half waits for H-1b) | `codex-model.ts`, `views.ts`, `new-menu.ts`, `Workspace.tsx`. Can run beside **A**'s H-3 if it does not touch the apply. Run the label half after H-1b. |
| **D. Agent payload** | H-7a → H-7b | `hook-rules.ts`, `hooks.ts`, then the harness and skill panels. Disjoint from **A** until H-7b's skill flow; run beside H-6 if the two do not both touch `AgentPanel`. |
| **E. Legibility** | H-8a | `metadata.ts`, `reads.ts`, `prompts.ts`, `resources.ts`, `context/assemble.ts`. Disjoint from everything except H-6's `codex-model.ts` (it reads labels, does not change them). Can run beside **A**'s H-5. |
| **F. CSL, fully independent** | H-11a → H-11b → H-11c | A new package and, at c, the exporter's recipe and the new chunk. H-11a and H-11b can start the day H-0 lands and run beside **A** throughout; H-11c needs H-1b's `source` type and H-11b's processor. |
| **G. Docs and mirrors** | H-9 → H-10 | Guide, catalogues, site. Wait for H-5 so the screenshots are stable. |

**Serialisation notes.** Three couplings are easy to miss and are the ones that will actually bite: H-2's definition reader and H-11c's bibliography both want a `source`-typed entry, so **H-1b must land before either**; H-6's label half and H-1b both edit `codex-model.ts`, so **H-1b owns that file** and H-6 changes only the call sites; and H-8a's addendum sits in `context/assemble.ts` while H-11c's citation rendering does not, so **H-8a and the CSL lane are safe in parallel** — the one pair that looks risky and is not.

**Deliberately not phased**, because they are their own areas rather than hall work: #437 (needs #835), #440–#443, #447, #448, #438, #439. Each is listed in §8 with what it needs. #423's defined-term checks become buildable the day H-1b lands and stay in the coherence area's backlog.

**Why this order and not "the chooser first"**: the chooser cannot be written before the apply exists (it commits one), and the apply cannot be written before the definition reader exists. A slice that shipped a chooser which only set the manifest key would be the worst of both — the writer picks Study and nothing happens.

## 10. Decisions (settled 2026-12-04)

All ten forks are closed. Seven needed a product decision; three were engineering calls that come with the design. All ten are recorded here, each with what it commits us to, so nobody reopens one by accident. Each entry states the decision, then what it commits us to. H1, H2 and H5 are the three that came with the design; the other seven are product decisions recorded here so the spec can cite them.

**H1 — the hall key and the format version. Decided: additive in v1, no bump.** The `hall` key joins the manifest as one more additive field; `formatVersion` stays where it is, and a `docs/decisions.d/` fragment records why. An older build opening a hall project ignores the key and, on its next save, drops it — which the load notice names, as it already names dropped unknown keys. (Engineering call.)

**H2 — how `hall.apply` is one undoable group. Decided: one new compound command, one compensable restore.** `hall.apply` writes the state directly and registers a single restore, exactly as `binder.importTree` and `timeline.apply` do; it is `issuedBy: 'user'` only and no agent tool reaches it. The bus keeps its one-group-per-gesture rule untouched. The cost accepted: some writes exist both here and in the individual commands, the duplication every compound command in the tree already pays. (Engineering call.)

**H3 — hooks and rules. Decided: hooks ship enabled, rules are offered and never written.** The apply writes the hall's hooks and leaves every rule alone; a rule the hall suggests appears as a one-click button in Project details and writes nothing until the writer clicks it. The line sits where it does because a hook can at worst block or warn one kind of step, is visible in Settings › Hooks and is one switch away from off, while a rule is how much the agent may *read* — and a project file that could write one would make "a project may only restrict the agent, never grant it power" false in practice. What this commits us to: **a hook that refuses a tool needs a check kind that can refuse**, which does not exist (§7.2, H-7a).

**H4 — Study's and Professional's vocabulary. Decided: add real types to the codex.** `source`, `term` and `authority` join the closed enum after `other`; everything else stays a label. Argument is a `subplot` label, Party and Issue are `character` labels, Asset and Exhibit are the picture registry's, and Defined term *is* `term`. The enum lives in seven places that must move together (§4.3), the append order is permanent, and `requiredManifestVersion` returns v5 only for a project that actually holds an entry of a new type. What this commits us to: the widening slice lands before anything that needs a `source` entry — the definition reader's `codex` field and the citation engine's bibliography both do.

**H5 — where prominence lives. Decided: in the hall definition, read live.** The project stores the hall id and nothing about ordering; the order is resolved from the live definition at the composition root, so two devices agree, a hall update reorders immediately, and there is one source of truth. The cost accepted: a writer cannot save their own reordering as "mine" until a separate feature gives them somewhere to put it. (Engineering call.)

**H6 — how far into the windowed desktop. Decided: ordering plus one suggested arrangement on a project's first open.** A hall orders the views and the new-item menu, and on a project's very first open — only when no layout has been saved — it may suggest one arrangement, which the writer can undo and which their later moves override permanently. What this commits us to: an undo path and a visible "no thanks" for that one first-open step, and a saved-layout check that is a real condition, not a hope.

**H7 — an existing `CAOTANG.md`. Decided: never overwrite silently.** When the project already has agent instructions, the preview shows the hall's text beside an **unchecked** "replace my agent instructions with this" box. Unchecked means the hall's instructions are not written at all: the hall does less than it could, which is the correct direction to be wrong in. What this commits us to: the apply's planner must treat "instructions exist and consent is absent" as a *skip*, with the preview saying so, not as an overwrite and not as a refusal of the whole hall.

**H8 — whether the hall travels to an agent or an MCP host. Decided: yes, and more than one line.** `project.overview` names the hall in one line, and the same decision asks for an agent to understand what halls are and how they are used. Naming one and explaining one are different jobs, so §7.4 answers with three layers: the overview line, a deferred `hall.describe` read tool, and an untrusted planner addendum for the in-app agent, plus the `caotang://hall` resource and the `hall.brief` prompt for hosts. None of it grants anything, all of it is read-only, and a hall-less project's requests stay byte-identical.

**H9 — the front-door promise. Decided: widen it only when Preview comes off.** Until Study and Professional leave Preview, `README.md` keeps its long-fiction line and the halls are named in `docs/USER-GUIDE.md` and on the landing page, marked Preview. When the label comes off (H-11d), the README widens in the same pull request that removes it, so the front door and the app never disagree.

**H10 — the citation engine. Decided: our own, for a closed subset.** No citeproc, no Hayagriva, no Pandoc dependency: a pure `packages/csl` that reads CSL styles on the XML reader we already have, evaluates a declared subset (§8.1), and renders to the `Run[]` the exporter already understands — so no renderer and no block kind changes. The style and locale files are fetched assets under CC BY-SA 3.0 with their attribution and author listings kept in `THIRD-PARTY-NOTICES.md`; the `citation-style-language/test-suite` has no licence, so we do not vendor it and write our own fixtures in the same shape. What this commits us to: "we implement CSL" is now a project with an owner (H-11a/b/c), and every style outside the subset must be refused **by name** rather than rendered wrongly.

### What the decision set changes elsewhere in this document

Three of these decisions reached into sections already written, which is why they now read as they do. H3 put the `deny` check in the phase list as **H-7a**, a fifth pure check that can refuse a tool — none of the four can, and the `words { max: 0 }` interim is worse than nothing because it passes a drafting call that writes nothing and fails a legitimate `continue` for being 412 words (§7.2). H4 produced **§4.3** and moved the enum widening in front of the manifest reader as **H-1b**, absorbing #421 into it rather than deferring it. H8 produced **§7.4** and, with H10, made the CSL work three slices (**H-11a/b/c**) whose last one is what lets the Preview label come off.

Each answer is also recorded in the project decision log with its date. This document records the decision and its consequences, because it becomes the repo's spec (`docs/architecture/halls.md`), and a spec states what is true, not the argument that got there.

## 11. Defaults taken

Defaults the design takes for itself, not forks. None of them is worth a decision on its own; each is listed so a reviewer can object to one cheaply.

1. **`hall.id` values** are `creative`, `study`, `professional`; Legal is a **starter inside Professional**, not a fourth hall. German names are the three Stube words (#414/#431).
2. **`hall` and `codexTypeLabels` sit after `agent`, before `timeline`** in the serializer, and are written only when present.
3. **Hall content follows the project language**, not the interface language, exactly as content titles do (`defaultTitleOf`); a missing language falls back to `en` with a line in the preview.
4. **Hall JSON lives in `apps/desktop/public/halls/`**, served from the app's own origin, excluded from asset inlining, so `default-src 'self'` and the Electron `app://caotang` scheme are untouched.
5. **The chooser is `hall-chooser-lazy`**, with a named `BUDGET.lazy` cap (6,840 B); a hall adds no allow-list entry and no first-load module beyond Home's own lazy loader, and `initialGzip` does not move.
6. **The apply and the clear are `issuedBy: 'user'` only** and no agent tool reaches either: `hall.apply` and `hall.clear` are both on the harness's never-exposed list, so no tool and no MCP call can write or forget a hall.
7. **Skills from a hall land unreviewed**, waiting for the existing review and pin — the established posture for a shared project.
8. **A hall never sets provider, key, theme, interface (Classic/Modern) or window behaviour**, and never carries a URL or credential.
9. **Study and Professional ship marked *Preview*** (H9). The label comes off at **H-11d**, when the last of the shelf slices, the academic template and the recipe's front/back matter have landed on top of a working citation engine — a condition with a phase number rather than a noun, so it can be checked instead of argued about.
10. **`ai-log.jsonl` stays out of a `.caotang` bundle by default** (#428): a bundle is the thing a writer hands around, and an AI-use log is evidence they should choose to attach. The export is an explicit action in the compile dialog.
11. **Findings checks stay app-level**, with the hall offering its own suggestion as a one-click banner in the Findings tab (#422). The apply writes no check: the banner is the rule-from-a-hall shape (H3), one click and nothing before it, and the finding itself belongs to the project's coherence state rather than to the hall.
12. **A hall applies additively and never removes**: changing a hall from Study › Thesis to Study › Essay adds Essay's skeleton beside it, and the cleanup is the per-item offer in Project details.

## 12. What is still open

- **#435's remaining half is not the engine.** H10 settled the engine (our own, §8.1, H-11a/b/c); what #435 still owns is how a bibliography's *entries* get in — a Zotero library read over its API or a writer-exported CSL JSON / BibTeX file — and the working default is the file, because the API means a credential, a network dependency and a sync story the app has no other use for.
- **Whether the `academic`/`professional` templates are enough for Study's Hand-in** depends on #424 and #444. The design assumes the hall can ship a recipe with `templateId: "academic"` once #424 lands, and that the *Erklärung* is #444's rather than the hall's; if #424's template list differs, the recipe's id moves with it and nothing else does.
- **Per-chunk lazy catalogues and the two new chunks**: this document assumes a hall's interface strings can live in each chunk's own catalogue (the `window-manager` precedent), so the entry catalogue does not grow. If that is not possible for the Project details line (which is inside an existing dialog), the first load grows by its strings and needs a `[delegated]` line — measured, not estimated.
