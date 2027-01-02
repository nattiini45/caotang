#!/usr/bin/env node
/**
 * The bundle-size gate: reads the desktop build and fails when it grew past what the owner accepted.
 *
 * Run: `node tools/check-bundle-size.mjs [dist]` after `pnpm build` (dist defaults to apps/desktop/dist). CI runs it right after the
 * build. A `dist-mobile` directory is the mobile mode's build, measured against MOBILE_BUDGET (docs/architecture/mobile.md §3.1).
 * It prints every JS chunk with its raw and gzip size, and what loads at start, then exits 1 on any of:
 *   - a chunk over BUDGET.chunkLimit that is not on BUDGET.allow;
 *   - a chunk over its own cap on BUDGET.allow (fontkit is one library, already loaded only for CJK and emoji text, so it has 750 kB);
 *   - an allow-list entry whose chunk has fallen under the limit or gone, so a split is never left covered by an old exception;
 *   - the first load (the module script and the modulepreload links in index.html) over BUDGET.initialGzip;
 *   - all JS over BUDGET.totalJs;
 *   - a lazy chunk on BUDGET.lazy over its own raw cap, missing from the build, or in the first load (Modern's `modern-shell`,
 *     modern-interface.md §12, loads only while Modern is on);
 *   - the entry stylesheet (the stylesheet links in index.html) more than BUDGET.css.entryMargin over BUDGET.css.entry, or a lazy
 *     stylesheet over its cap on BUDGET.css.caps (Modern's, 96.6 kB raw);
 *   - "Modern first load" (the first load plus `modern-shell`'s JS and CSS, gzip) more than BUDGET.modernFirstLoadDelta over Classic's
 *     first load.
 *
 * Vite's own "chunks are larger than 500 kB" warning is turned down to the highest cap (apps/desktop/vite.config.ts), because it names
 * no chunk's reason and moves for no one; this script is the gate. The numbers live in BUDGET below. Everything except the 500 kB
 * limit and fontkit's 750 kB is the size of a real build plus about 5%, so a change that grows the app by more than that is a decision
 * somebody makes and writes down, in the change that does it. To raise a number: build, run this, put the new size plus the margin in
 * BUDGET, and say why in the change. To split a chunk: remove its entry when the script says it is no longer needed.
 *
 * Sizes are bytes in the file and zlib's default gzip; 1 kB is 1000 bytes, as Vite counts.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

/** The limits, in bytes. */
export const BUDGET = {
  /** A JS chunk over this must be on the allow-list. */
  chunkLimit: 500_000,
  /**
   * Chunks allowed over the limit, by chunk name (the file name without its hash), each with its own cap.
   * `fontkit.es` is one indivisible library, already loaded only for CJK and emoji text in a PDF. `index` is debt: the entry (the app shell,
   * gateway, coherence checks and stores; the agent harness and exporters load on use after PR #147). It is capped a little above what it measured,
   * so a feature that adds to the entry is a deliberate cap change here rather than a surprise; the cap comes down as the rest is split
   * (#31). The Ink compiler (`ink-full`, 244 kB) loads when a project holds a dialogue container, which took the shared `src` chunk
   * under the limit, so `src` has no entry any more.
   *
   * **I3 (#193) raised `index` and `initialGzip` for the compiled English catalogue and the Lingui runtime**, which must be in the
   * entry before the first paint (i18n.md §3.3, §3.5). Measured on the final I3 build: `index` 1,270.8 kB raw / 382.8 kB gzip (from
   * 1,262.0 / 379.3 at I2), first load 769.2 kB gzip (from 765.7). The installed `en` catalogue is 25 bytes of compiled data; the rest
   * is the about 3.5 kB gzip of runtime. No non-English catalogue ships in I3, so there is **no locale chunk to measure** yet: each
   * later locale is its own lazy chunk and its size is recorded when it ships.
   *
   * **I5 (#196) raised `index` for the shell, home and Settings conversion.** The English source catalogue grew from the I3/I4 witness
   * set to 622 messages; the converted surfaces' English text is in the entry catalogue because every screen renders from it before a
   * paint. Measured on the L6 build: `index` 1,340.0 kB raw / 403.5 kB gzip. The cap is that measurement plus about 5%:
   * 1,339,957 bytes × 1.05 = 1,406,954.85, rounded down to the thousand as I3 did, = 1,406,000. The first load (795.3 kB gzip) and all
   * JS (5,397.5 kB raw) stayed under their existing caps, so neither moved. I6's catalogue growth carries the same measurement and
   * margin obligation.
   */
  // The entry measured 1,419.9 kB with the agent trace store, the Trace tab and the trace export (Wave 19); its cap was 1,450 kB.
  // 1,458.6 kB measured with macros (#57): the bus's macro reader, the harness's checkMacro and expandMacro, the store's commands and loader, and the
  // Save as macro dialog with its model; the cap is that plus about 1%. The Macros panel is in the Settings chunk.
  // 1,481.1 kB measured with macros (#57), the prompt-injection guards (#54) and the export Preview (#106) together, on top of main's wave 20 review fixes; the cap is that plus about 1%.
  // PR side before the merge: I6's catalogue growth, measured bytes plus 5%, rounded up to 1,000; owner-approved basis in i18n.md §3.5.
  allow: {
    'fontkit.es': 750_000,
    // pdf.js's parser worker is one indivisible upstream file, emitted only when a PDF source is opened; 1,172,469 B measured after the build's own minify pass (#833).
    'pdf.worker.min': 1_173_000,
    // 1,495.9 kB measured with the narrow layout (#18) and external-call progress (#79) together, on top of wave 22; the cap is that plus about 1%.
    // 1,516.6 kB measured with the result schemas of every callable row (#58), whose specs the registry builds at start; the cap is that plus about 1%.
    // 1,532.9 kB measured with those and hooks (#59) together: the bus's hook reader and commands, the store's loader and serializer, the harness's runner and
    // its checks, and the plan card's hook line, which put the entry 0.9 kB over the old cap; the cap is that plus about 1%.
    // 1,549.2 kB measured with prompt caching (#86): the gateway's cache parts, policy and per-provider markers, the assembler's per-layer
    // parts and cache boundary, the harness's cache watch and the Settings switch, on top of main's context limits (#254), which put the
    // entry 0.2 kB over the old cap; the cap is that plus about 1%.
    // 1,565.0 kB measured with the FDX tree reader (#264) on top of the interface setting (#314), 22 bytes under the old cap; the FDX reader
    // adds about 1 kB here (the rest of it is in the locale chunk); the cap is that plus about 1%.
    // 1,133.8 kB measured on the merge of main into #322 (2026-10-31): #322 adds pictures, timelines, comics and i18n. The entry is
    // smaller than main's 1,565.0 kB because #322's lazy harness and exporters keep the agent loop, the run log and the export
    // pipelines out of it; the editor's projection and paste pipeline that main's agent chunk shared are in it now. The cap is that
    // plus about 1%, rounded up to the thousand.
    // 1,190.7 kB measured on the merge of main c69b6ff7 into #322 (2026-11-01): main's work since the last merge (#317 import core,
    // #321 FDX import, #327 script settings, #331 tokens, #333 the shared import preview dialog, #330 the shell actions and Classic
    // shell, #329 the plain-text reader, #320 footnotes in the editor) is in the entry, beside #322's own review fixes. The cap is that
    // plus about 1%, rounded up to the thousand.
    // The project store: 695.7 kB raw, 212.5 kB gzip, every view that loads first reads it. It is one chunk because the chunks that load
    // on use (the exporter, the hosted open) read it too, and the default splitting carved it into a chunk per module for them, at 2.6 kB
    // gzip more in the first load than the hosted path itself weighs. Splitting it again means paying that back. The cap is the
    // measurement plus about 1%. Plottr import (#290) adds the import-only visual-reference and linked-note attachment resolution,
    // measured 702.7 kB after keeping those fields out of the general codex batch validator; the cap is that measurement plus about 1%,
    // rounded up to the thousand.
    // CSV/TSV import (#288): startup modules shared with lazy readers are layered into app-shared (785.9 kB raw measured for the Markdown import command wiring, after the folder walker was deduplicated and the reader/source kept lazy)
    // and package-shared (529.8 kB raw measured) instead of dozens of small chunks. The caps are those measurements plus about 1%.
    // Modal Tab cycling (#919) must be installed before any native modal opens: 804.5 kB raw measured after the candidate list was kept explicit
    // (the shorter all-elements query counted non-focusable anchors), so the cap is that measurement plus about 1%, rounded up to the thousand.
    'app-shared': 812_000,
    // Section limits (#443) add the estimated-pages goal metric, the goal exclusions and the hooks limits field with their
    // validation messages to the furniture and bus modules startup loads: 537.0 kB raw (537,033 bytes) measured on the merge
    // of main at 7e84973de, where main measures 527.8 kB. The validation runs synchronously on project load and every command,
    // so it cannot move to an on-use chunk; the scanner itself rides vendor-store under its cap, no dependency was added and
    // no module moved onto the first load. The cap is that measurement plus about 1%, rounded up to the thousand.
    // [bundle-raise rule 2026-12-27]
    // The Word redline's review (#439) adds the entry's model and caps and the `review.set` descriptor the bus registers at start:
    // 544,428 bytes raw measured on this branch over main 2207edc28, where main measures 541,799. Tried first: marking
    // `packages/review` side-effect-free in the build's tree-shaking changed no byte of the build (measured), and the descriptor is in
    // the registry the app builds at start, so it cannot load on use. The first-load ceiling is untouched at 1,115.2 kB gzip measured
    // (1,131,000). The cap is that measurement plus about 1%, rounded up to the thousand: 550,000. [bundle-raise rule 2027-01-01]
    'package-shared': 550_000,
    // #389's shared-preview validation adds the explicitly unattached codex row shape: 716.0 kB raw measured, while the whole first load stays under its fixed ceiling. The cap is that measurement plus about 1%, rounded up to the thousand. [bundle-raise rule 2026-12-03]
    // A hall's starter (H-3, halls.md §5.1) adds the compound \`hall.apply\` apply and the plan it commits: 728.0 kB raw measured on the merged
    // Halls phases, +8.9 kB over main's 719.1 kB. Tried first: the apply reuses the store's own \`addNode\`/\`addDocument\`, \`mintFurnitureId\` and
    // \`mintHookId\` rather than carrying copies, and every part is validated by the descriptor of the command it stands for, so no second
    // validator ships; the definitions themselves are fetched files and the planner is not in this chunk. What is left is the apply, one
    // restore and the activity summary. The cap is that measurement plus about 1%, rounded up to the thousand. [bundle-raise rule 2026-12-04]
    // The source re-extraction command (#833) adds `source.retext`'s descriptor, registration and declared params: 736.3 kB raw
    // measured. Tried first: the apply rides the import commit's lazy chunk (it is excluded from this chunk with the imports), the
    // inspector's section and its reading/hashing path are lazy components, the artifact-path regex shares its prefix, and the two
    // cosmetic message edits were reverted. What is left is the irreducible cost of one command in the registry table. The first-load
    // ceiling is untouched at 1,119.0 kB gzip measured. The cap is that measurement plus about 1%, rounded up to the thousand. [bundle-raise rule 2026-12-08]
    // The `extension.*` commands (#62) measure the chunk at 737.6 kB raw on the rebase onto main dee281465 (#1117), where that main measures
    // 736.3 kB: the store package itself is unchanged, so what grows is the tree-shaken residue the new command surface references. Tried and
    // rejected: the applies and the staging already live in the app's lazy host chunk (they never were here), and no store module of the
    // feature remains that could move. The cap is the measurement plus about 1%, rounded up to the thousand. The first-load ceiling is
    // untouched at 1,118.7 kB gzip measured. [bundle-raise rule 2026-12-08]
    // The research record (#836) adds the record's own file reader (`project-research.ts`, `runtime-research.ts`), the two commands'
    // descriptors and lazy validator, and the zip's root-file additions: 751.7 kB raw measured. Tried first: the store applies, the
    // runtime writer and the research commands load on use behind dynamic imports; what remains is the entry's command table and
    // store wiring every project carries. The first-load ceiling is untouched at 1,122.6 kB gzip measured. The cap is that measurement
    // plus about 1%, rounded up to the thousand. [bundle-raise rule 2026-12-25]
    // Merging main 6d470bcfb into #836 measures 760,444 bytes raw on 2026-12-26: main's block sources (#1172) add the block reader's
    // command descriptors, address helpers and the block-kind reads beside the record reader and commands in this chunk. Tried first:
    // the record stays in the entry only as the command table and store wiring it needs, and the block reader itself loads on use; what
    // is left is the two features' entry residue. The cap is the measurement plus about 1%, rounded up to the thousand: 769,000.
    // [bundle-raise rule 2026-12-26]
    // Merging main 442f7a332 into #836 measures 779,143 bytes raw on 2026-12-28: main's work since the last merge — confidentiality
    // mode (#438), the stdio MCP transport (#145), section limits (#443), the citation register (#437), defined-term checks (#423)
    // and cross-references (#440) — lands in this chunk beside the record's own reader and commands, and the last review's two small
    // fixes (the record reader's duplicate-id rule and the citation delete's update stamp) add a few hundred bytes. The record's store
    // applies and reader already load on use behind dynamic imports, so what is left here is the command table and store wiring every
    // project load validates; main's new command tables were not moved, because that would change another feature's loading path and
    // belongs in that feature's own change. The cap is that measurement plus about 1%, rounded up to the thousand: 787,000.
    // [bundle-raise rule 2026-12-28]
    // The Word redline's review (#439) adds `review.set`'s apply, the manifest's read and write of the additive `review` key and the
    // entry reader the project validator runs on every load: 792,539 bytes raw measured on this branch over main 2207edc28, where
    // main measures 780,472. Tried first: marking `packages/review` side-effect-free in the build's tree-shaking changed no byte of
    // the build (measured); the validator and the manifest writer run on every project load, so neither can load on use, and a split
    // of the entry's reader from its derivation was not taken, because the reader clamps at character boundaries through `diff.ts`
    // and the store would carry that module all the same. The first-load ceiling is untouched at 1,115.2 kB gzip measured
    // (1,131,000). The cap is that measurement plus about 1%, rounded up to the thousand: 801,000. [bundle-raise rule 2027-01-01]
    'vendor-store': 801_000,
    // H-11c (csl.md §14) adds the citation style a recipe names and the `citation` block a codex `source` entry carries — the recipe
    // option's validation and serializer, five new `codex.upsert` citation fields with their refusals, and the load's tolerant read of
    // the line. Measured at 733.6 kB raw (733,566 bytes) on the rebase onto main after H-3 and H-6, inside H-3's 736.0 kB cap with
    // about 0.3% to spare, so that cap does not move. It is here because a project file's fields are validated and serialized before
    // anything is compiled. Optimisations tried: the citation engine itself is its own on-use `csl` chunk, so none of its 63.9 kB is
    // here; the style id list is six strings rather than an import of `@caotang/csl`'s table; nothing in this chunk is a reader or a
    // renderer. [bundle-raise rule 2026-12-04]
  },
  /** The first load, gzip: the entry chunk and the chunks index.html loads with it. */
  // 1,059,822 bytes gzip measured (1,118,085 before it, on main f421be82): remark-prosemirror's stock raw-HTML handler, which Caotang's
  // own replaces, imported an HTML parser and its entity tables into the first load; the pinned package is patched to leave them out
  // (patches/). All JS went from 11,582,420 to 11,391,243 bytes. The ceiling stays.
  // 772.4 kB measured with Colour emoji, against 769.1 kB before it; 779.3 kB with Colour emoji and Agent rules together (Wave 14); 786.4 kB with the agent run log and resume.
  // 810.0 kB measured with the instructions layer, the agent files and recurring tasks (Wave 17).
  // 831.2 kB measured with the restore planner and rewind menus (#53) and the host-model rows (#81) together; the ceiling is that plus about 1%.
  // 840.2 kB measured with macros (#57); 847.8 kB measured with macros, the injection guards and the export Preview together on top of wave 20's fixes,
  // which left 0.2 kB under the old 848.0 kB ceiling, so it is raised to that plus about 1%.
  // 858.2 kB measured with the result schemas (#58); the ceiling is that plus about 1%.
  // 867.7 kB measured with the planner's cut-reply handling (#97): the loop's cut words and retry, and the plan card's cut-reply note,
  // which put the first load 0.7 kB over the old 867.0 kB ceiling, so it is raised to that plus about 1%.
  // The input-method guard in every Enter handler and the keymap (#188) adds about 0.05 kB on top; the 876.0 kB ceiling covers both.
  // 877.5 kB measured with the picture registry (#152): the asset records, the backfill on open and the use scan, with the import
  // pipeline and metadata strip loaded on first import; the ceiling is that plus about 1%.
  // 887.3 kB measured with the FDX tree reader, its report and the Import script dialog (#264), 2.4 kB over main's 884.9 kB, which put
  // the first load 1.3 kB over the old 886.0 kB ceiling (the FDX importer already sat in the first load through the store's
  // screenplay.import); the ceiling is that plus about 1%.
  // 891.6 kB measured with the codex batch import (#273) on top of that: `codex.importBatch`'s descriptor (its pre-validation of up to
  // 5,000 entries and their Research pages, with a refusal per failing entry) is in the registry the app builds at start and lands in
  // the first-load locale chunk; the ceiling is that plus about 1%.
  // PR side before the merge: 848,000 (PR #147's deep lazy-load pass brought first load to 824.0 kB gzip).
  // 1,005.0 kB measured on the merge of main into #322 (2026-10-31): #322 adds pictures, timelines, comics and i18n (the English
  // catalogue and the Lingui runtime are in the entry) on top of main's 891.6 kB. The agent loop and the run log stay lazy: the
  // Settings prompt preview takes scene.draft's task from the harness's agent/scene-task.ts, not from the loop. Main's macro check
  // (the tool table) and the tool registry stay in the first load, as on main. The ceiling is that plus about 1%, rounded up to the thousand.
  // 1,018.9 kB measured with Import plain text… and Import RTF… on the splitter source (#267, #283, #274), against 1,015.9 kB on main.
  // The readers, the splitter and the preview's sources are lazy chunks (text-source 2.8, rtf-source 11.6, splitter-source 14.0 kB
  // gzip, on use); the first load grows by the compiled English catalogue (+2.5 kB gzip for the preview's 118 new rule, split, check
  // and notice messages, which must be in the entry before the first paint, i18n.md §3.3) and the two binder buttons with their
  // loaders (+0.4 kB). Main left 0.1 kB of room, so localising the preview could not fit; the ceiling is that plus about 1%,
  // rounded up to the thousand.
  
  // 1,016.1 kB (1,016,124 bytes) measured with the editor's footnote words localised (#337): the labels port's footnote names, `setLabels` and the
  // decorations that rename the markers and notes of an open editor on a language switch, which put the first load about 0.1 kB over
  // the old 1,016.0 kB ceiling. The ceiling is that plus about 1%, rounded up to the thousand.
  // 1,030.3 kB (1,030,261 bytes) measured with #488's request-parameter enforcement in the gateway, which loads at start: the deny map that
  // takes a denied thinking field off the wire, the one output settlement the body and `modelLimits` share, and the pinned-preset rows. The
  // ceiling is that plus about 1%, rounded up to the thousand. [owner 2026-11-08]
  // 1,072.9 kB (1,072,868 bytes) measured with queued coherence reviews and the Review Inbox (#50): the task substrate's costed approval and
  // checkpoint accounting, the agent controller's queued path, and the compiled English catalogue's new queue/Inbox messages, which must be in
  // the entry before the first paint (i18n.md §3.3). The Inbox UI itself is lazy. Optimisations checked: the Inbox components and their CSS load
  // on use, pseudo-locales do not ship, and the new helpers are single-use; the growth is the feature and its required catalogue. The ceiling is
  // that plus about 1%, rounded up to the thousand. [owner 2026-11-15]
  // H5i measured 1,084,703 bytes gzip with the goal form and watch remaining on use; the new English catalogue must precede first paint.
  // The ceiling is the measurement plus about 1%, rounded up to the thousand. [owner 2026-11-17]
  // The Highland import (#284) on main at 5b605e6a, which had just taken the captions import (#287): 1,096,058 bytes gzip measured
  // against main's own 1,095,467, so +591, which put it 58 bytes over the old ceiling. Named: the compiled English catalogue's Highland
  // messages (+1,254 raw), which must precede first paint (i18n.md §3.3), and the entry's lazy loader for the command (+892 raw). The
  // reader, its preview source and the Worker stay on use. The ceiling is the measurement plus about 1%, rounded up to the thousand.
  // [delegated 2026-11-18]
  // Codex relations and the project-wide graph (#223) on main at c62c25e1: 1,108,807 bytes gzip measured against main's own 1,107,212,
  // so +1,595 on a ceiling with 788 bytes of room. Measured by removing each part in turn: the relationEdits validation in the codex
  // descriptor is 535 bytes (1,108,272 without it) and the panel's List/Graph switch 55 (1,108,699); what is left is the store's read and
  // write path for the field and the English catalogue, both of which must precede first paint. The entry's Relations section, its editor
  // dialog, the unreadable-record row, the graph and both stylesheets already load on use. The ceiling is the measurement plus under 1 kB,
  // not the old one plus 12, so later work gets no free room. [owner 2026-11-19]
  // The first-load diet, measured on main at 77a1e605 which had taken codex relations (#746) and the export settings fix (#760):
  // 1,096,587 bytes gzip against that main's own 1,108,807, so −12,220. On its own base at 9e33899b it measured 1,095,339 against main's
  // own 1,107,274 (−11,935); #746's relations added 1,243 and #760 added 5. Named, per change, as each landed: the toolbar's four panels (project, Skills, agent
  // instructions, vocabulary) load when their request in dialog-requests.ts opens, −6,640; the Import menu's Final Draft and Twee readers
  // and the Ink planner move to script-import-readers.ts, fetched (and, when the fetch fails, reported on the status line) when a file is
  // chosen, and the corkboard's picture picker loads when a card asks for one, −1,332 together; the Codex rail and the corkboard view load
  // with the switch that shows them, as the timeline and the pictures already do, −3,953; the guarded reader load and the seven catalogue
  // labels (the English catalogue stays in the entry, i18n.md §3.3) account for the last 10 bytes. The entry stylesheet keeps
  // project-dialogs.css, because the toolbar's project name and other chunks' dialog rows are styled by it, so the CSS that followed the
  // panels out of the entry is back; skills-dialog.css now reaches the agent panel, which draws its Skills note. Command validation stays
  // synchronous at dispatch, so what the bus admits is untouched. The ceiling is the measurement plus 2 kB, so the space does not silently
  // refill: 1,098,587. It supersedes #746's 1,109,500, which was measured on a tree without these splits, so a later PR fits under this one
  // by optimising rather than by taking the space back. All JS is 8,804,463 on the merged tree: 8,786,664 of it this branch's own, the
  // chunk-boundary scaffolding for the new on-use chunks with no module in two of them, against main's 8,769,385 at 9e33899b, and 17,393
  // more from #746's relations field, the list beside its graph and their catalogue. [delegated 2026-11-19]
  // The i18n catalogue sweep (#328): about 400 hardcoded interface strings moved into the catalogue. The compiled English
  // catalogue (locale-en, which must precede first paint, i18n.md §3.3) grew 104.8 to 115.1 kB gzip (+10.3 kB) — more than the
  // sweep's whole first-load delta against the pre-diet main, so the about 590 t/Trans call sites in first-load modules net
  // slightly negative against the literals they replaced. Re-measured on the merge of main at 6e271846 (which carries the
  // first-load diet, #746's relations, #740's delegation, #769's codex.read ids, #773's provider key events and #752's
  // folder watch): 1,106,979 bytes. Re-measured on the merge of main at 3b1c6cdc (#782's endpoint origins and #777's
  // role fallbacks, which raised its own pin to 1,099,972 on a tree without the sweep): 1,108,155 bytes. The ceiling is
  // the new measurement plus under 1 kB. [delegated 2026-11-20]
  // #85's per-step routing measured 1,109,200 gzip on the merge of main 6e271846's successors once the catalogue sweep landed, 100 bytes
  // over that. What grew on the first load is the gateway's step resolution and the loader that reads a role's steps, plus the step rows'
  // labels; the step rows themselves, their model list and their level select sit in the on-use Settings chunk. The ceiling is the
  // measurement plus 1 kB, #777's smallest step. [bundle-raise rule 2026-11-20]
  // Re-measured on this branch over main at 7ed8a64b (#596's gateway error texts): 1,112,622 bytes gzip — the
  // catalogued fixed wording grew the compiled catalogues on the first load. Rounded up to the thousand. [bundle-raise rule 2026-11-21]
  // Replay's dialog measured 1,111,000 gzip on the merge with main at 7ed8a64b. What grew is the English catalogue's new messages for the
  // dialog, which i18n.md §3.3 keeps in the entry because every message must be there before first paint; the dialog itself, its model and
  // the engine's wrapper load with the Trace tab, on use. Optimisations tried first and kept: no lazy chunk was available to move (the Trace
  // tab is already one), the engine's draft comparison calls the store's `countBody` instead of pulling the drafting module in for one word
  // count, and the dead exports written before measuring were deleted. [delegated 2026-11-21]
  // Measured again on the merge of main 04f250ae, which carries both of the above: 1,114,869 bytes, and 1,114,863 on a clean rebuild, whose
  // chunk hashes differ by a few bytes. The ceiling is that plus at most 137 bytes, so later work inherits no free room. [delegated 2026-11-21]
  // The HTML import (#299) on the merge of main at 4b470810: 1,115,499 bytes gzip measured, +607 over main's 1,114,892. Named: the
  // compiled English catalogue's twenty HTML messages (+1,392 raw), which must precede first paint (i18n.md §3.3), and the entry's
  // loader for the command; the XHTML walker, the reader, its preview source and the Worker stay on use. The ceiling is the
  // measurement rounded up to the thousand. [delegated 2026-11-22]
  // The EPUB import (#296) on the merge of #299's branch into main: 1,116,362 bytes gzip measured, +863 over the ceiling
  // #299's measurement set. Named: the compiled English catalogue's EPUB messages, which must precede first paint
  // (i18n.md §3.3), and the entry's loader for the command; the reader, the preview source and the Worker stay on use. The
  // ceiling is the measurement rounded up to the thousand. [delegated 2026-11-22]
  // The Kanka import (#293) on the merge of #297's branch: 1,118,072 bytes gzip measured, +1,072 over the
  // ceiling the merged tree sat under; 1,118,949 on the merge of main aec90b9b which also carries the Word
  // import's catalogue messages. Named: the compiled English catalogue's Kanka messages, which must
  // precede first paint (i18n.md §3.3); the reader, the preview source and the Worker stay on use. The
  // ceiling is the measurement rounded up to the thousand. [delegated 2026-11-23]
  // The EPUB import (#296) and one connection holding many models (#824), measured together on the merge of main aec90b9b:
  // 1,117,621 bytes gzip. Named: the compiled English catalogue's new EPUB messages and the models step's and picker's, which
  // must precede first paint (i18n.md §3.3), the entry's loader for the EPUB command, and the role write the picker makes. The
  // picker and the models step themselves are already in lazily loaded views, and the picker's stylesheet was moved out of the
  // entry onto its own chunk, which is what keeps the entry CSS under its cap. The ceiling is the measurement plus under 1 kB.
  // [delegated 2026-11-22]
  // The Kanka import (#293) on the merge of main 7e303a1d (which carries the AO3 import, #297): 1,119,417 bytes gzip
  // measured, +1,796 over the ceiling that tree sat under. Named: the compiled English catalogue's Kanka messages, which must
  // precede first paint (i18n.md §3.3); the reader, the preview source and the Worker stay on use. The ceiling is the
  // measurement rounded up to the thousand. [delegated 2026-11-23]
  // The Word import (#279): 1,120,296 bytes gzip measured on the merge of main 7e303a1d. Named: the compiled English
  // catalogue's Kanka and Word messages, which must precede first paint (i18n.md §3.3); the readers, the preview sources
  // and the Worker stay on use. [delegated 2026-11-23]
  // The OpenDocument import (#298) on the merge of #279's branch: 1,119,286 bytes gzip measured; 1,120,700 on
  // the merge of main 627aafbd, which carries the Kanka review answers. Named: the compiled English catalogue's
  // ODT button and error copy beside the Word import's. The ceiling is the measurement rounded up to the
  // thousand. [delegated 2026-11-23]
  // 1,121,100 at the second review round — the size-refusal copy on the first-load dialog. [delegated 2026-11-23]
  // The desktop app's own provider transport (#405), built and measured on CI: 1,120.7 kB gzip, 1.1 kB over the ceiling this tree
  // The desktop app's own provider transport (#405), built and measured on CI: 1,120.7 kB gzip, 1.1 kB over the ceiling this tree
  // sat under. Named: the transport's rules and the wording of each refusal, the allowlist it reads before every call, and the two
  // Settings and ProviderSetup lines that decide whether a preset a browser cannot read is worth a badge in this app. No chunk was
  // available to move any of it: `openAppServices` reads the transport and the key store while the app boots, before the first
  // paint, so a dynamic import would only trade these bytes for a chunk that must load before the first request. The ceiling is the
  // measurement rounded up to the thousand. [delegated 2026-11-23]
  // 1,122,300 on the merge of main aa653891 (#405's transport, #842's hosted list, #848's index swap). [delegated 2026-11-23]
  // The Word import (#279) on the merge of main 7e303a1d, which carries the AO3 import and the model picker: 1,120,296
  // bytes gzip measured. Named: the compiled English catalogue's Kanka and Word messages, which must precede first paint
  // (i18n.md §3.3); the readers, the preview sources and the Worker stay on use. The ceiling is the measurement
  // rounded up to the thousand. [delegated 2026-11-23]
  // 1,121,600 measured on the merge of main aa653891 (#405's transport, #842's hosted list, #848's index swap). [delegated 2026-11-23]
  // The keychain (#404), built and measured again on the merge of main aa653891, which carries #405: 1,122.2 kB gzip, 1.2 kB over
  // the ceiling that tree set. Named: the vault's
  // rules and the sealed record they write, the six channels the preload answers and the handle a request carries in place of a key,
  // the write-verify-delete migration the app runs as it opens, and the Settings sentence that says which store holds the keys. All
  // of it is read by `openAppServices` before the first paint, so there was no chunk to move it to; the pages that only a form needs
  // were already on use. The ceiling is the measurement rounded up to the thousand. [delegated 2026-11-23]
  // 1,123,700 on the merge of main deb99b57 (#404's keychain, #844's host key, #853's Windows schedule). [delegated 2026-11-23]
  // 1,124,900 on the merge of main 4e21e4f7 (#850's open-project MCP server, #854's native port hardening). [delegated 2026-11-24]
  // 1,126,700 on the merge of main c41a695d (#871's headers-only key edit). [delegated 2026-11-24]
  // 1,127,400 on the merge of main c7fa6727. [delegated 2026-11-24]
  // 1,123,100 on the merge of main deb99b57 (#404's keychain, #844's host key, #853's Windows schedule). [delegated 2026-11-23]
  // 1,124,200 on the merge of main 4e21e4f7 (#850's open-project MCP server, #854's native port hardening). [delegated 2026-11-24]
  // 1,126,100 on the merge of main c41a695d (#871's headers-only key edit). [delegated 2026-11-24]
  // The hosted save target (hosted.md §7.2) never grows the first load: the adapter, the target and the queue, the open and the notice
  // are four chunks fetched when a host hands a project over, so the 1,122.5 kB gzip measured here is 2.7 kB under the 1,125.2 kB the
  // main it branched from measured, and the cap stays at main's. What pays for it is the project store pinned to one chunk
  // (`vendor-store`): shared by the entry and those hosted chunks, the default splitting carves it into a chunk per module, which cost
  // 2.6 kB gzip more than the whole hosted path weighs. Tried and rejected: the open staying in `lifecycle` rather than its own module
  // (1,127.8 kB, because the hosted chunks share the store either way), and the hosted open importing the store dynamically
  // (1,161.8 kB: a dynamic import of a barrel pulls its whole re-export graph into shared chunks). The notice's English text is in the
  // entry catalogue as every screen's is, 0.7 kB of that chunk.
  // Spreadsheet table import (#288/#289) measures 1,103,479 bytes gzip after the shared startup modules were layered; the readers and mapping UI stay lazy.
  // Interface-language loss sentences (#948) measure 1,126,239 bytes gzip on the merge of main 6de650b5 (#921/#927/#928), +391 over that
  // main's 1,125,848. Named: the compiled English catalogue's structured-loss sentences, which must precede first paint (i18n.md §3.3);
  // the readers' added fields are types or data, and the preview composer stays in the lazy splitter source. The ceiling is the measurement
  // rounded up to the thousand. [delegated 2026-12-01]
  // Import activity summaries in the interface language (#951) measure 1,126,150 bytes gzip on main 6de650b5 (#921/#927/#928), +302 over that
  // main's 1,125,848. Named: the compiled English catalogue's four plural import digests, which must precede first paint (i18n.md §3.3);
  // the bus keeps only a reference object, and the panel and export render it through the existing ref path. [delegated 2026-12-01]
  // Merging main e43bf569b into the research record (#836) measures 1,130,367 bytes gzip on 2026-12-26: main's work since the branch's base
  // (#1098 projection sweep, #1169 overnight goals, #424 export templates, #397 IME suite, #447 placeholder sweep, #104 review,
  // #1176 golden checkout) together with the record's own file reader and commands in the entry. Tried first: the record pane is
  // already the lazy view's code and the store's research reader and commands already load on use behind dynamic imports; what is left
  // is the feature's entry share plus main's growth. The ceiling is the measurement rounded up to the thousand. [bundle-raise rule 2026-12-26]
  initialGzip: 1_131_000,
  /** All JS, raw. */
  // 5,168.5 kB measured with upstream fontkit 2.0.4 (browser-module, 356 kB, loaded on use for Devanagari text) and the Indic shaper, which is
  // about 280 kB of it; the ceiling is that plus about 5%. 5,824.3 kB measured with Cousine Regular (396 kB, loaded on use for the screenplay PDF font choice, #19).
  // 5,902.2 kB measured with the instructions layer, the agent files and recurring tasks (Wave 17).
  // 5,975.3 kB measured with the restore planner and the step and conversation rewind menus (#53) and the four host-model rows (#81) together; the
  // app carries the host-model rows' registry metadata, params and preflights and none of their ports, which only the MCP server builds.
  // 6,036.1 kB measured with those and macros (#57), the prompt-injection guards (#54) and the export Preview (#106) together; the ceiling is that plus about 0.6%.
  // 6,076.1 kB measured with the narrow layout (#18): its model, notice and hook, the drawer, sheet and More menu in the workspace, and the row Actions button; the ceiling is that plus about 1%.
  // 6,137.5 kB measured on main at #252, 2.5 kB under that ceiling, with seven feature PRs in flight (#175, #209, #86, #69, #152, #192, #253; #106 is already in the baseline)
  // that each add a few kB of app code; the ceiling is raised once to the measured size plus about 1% so each PR is not trimmed to fit.
  // 6,202.0 kB measured with this batch merged (#254, #255, #257, #258, #259, #261, #262) and the story parts (#175); the ceiling is that plus about 1%.
  // The shared import readers (#268) are lazy chunks and leave the caps as they are: `xml` is 1.7 kB raw, 1.0 kB gzip, measured after #264 merged (the XML decoder
  // the Final Draft import loads on use; the entry grew 0.5 kB raw for its loader and refusal handling). Measured standalone, minified, the whole XML reader is 14.1 kB
  // (4.5 kB gzip) and the archive reader 8.5 kB (3.4 kB gzip) without fflate, which is already its own chunk; each lands in this table as the
  // importers that use it are built (#263).
  // PR side before the merge: the feature/library total measured 6,563.1 kB with no duplicated modules; the owner approved its
  // measurement plus 5% (2026-10-30): 6,892,000. Main's side was 6,265,000.
  // 7,496.5 kB measured on the merge of main into #322 (2026-10-31): #322 adds pictures, timelines, comics and i18n to main's features
  // (the German catalogue, the comic lettering fonts and the pictures pipeline are lazy chunks). The ceiling is that plus about 1%,
  // rounded up to the thousand.
  // 7,578.3 kB measured on the merge of main c69b6ff7 into #322 (2026-11-01), with the same main work as the entry above (the footnote
  // nodes and their editor plugin, the import preview, the FDX and plain-text readers). The ceiling is that plus about 1%, rounded up
  // to the thousand.
  // 7,671.1 kB measured with Import plain text… and Import RTF… (#267, #283, #274), against 7,579.2 kB on main: the splitter source
  // with import-core (38.0 kB), the RTF reader and its source (31.7 kB), the plain-text reader and its source (6.2 kB), all loaded on
  // use, and the English and German catalogues' new messages (6.6 and 7.3 kB). The ceiling is that plus about 1%, rounded up to the
  // thousand.
  // 7,684.2 kB measured with the Modern stage, page and materials (#305): the `modern-shell` chunk (4.5 kB raw, loaded only while
  // Modern is on) and the entry's interface store, Shell frame and Appearance switches. The ceiling rises once, by the Modern chunk's
  // measured size rounded up to the thousand (modern-interface.md §12): 7,748,000 + 5,000.
  // 7,754.4 kB measured on the merge of #351 (focus mode, Show in Findings) into #312 (the narrow layout): narrow layout + focus mode,
  // #312/#351; Classic unchanged. Both are lazy chunks (`narrow-panels`, `focus-mode`) and the slots they touch; Classic's first load
  // did not move. The ceiling is that plus about 0.6 kB.
  // Stageshow polish wave 2 (#360–#364), approved by PawCommit Studio 2026-11-02. #363 alone measured 7,755,027 bytes (+535 on 7,754,492: the
  // Modern folds, Add a provider, and interface.ts moving from the entry into the `shared` chunk).
  // With #364 merged on #363: 7,755,060 bytes measured.
  // #361 (the write surfaces) merged on #363 and #364: 7,756,925 bytes measured; the ceiling stays 7,760,000.
  // #360 (the sidebar) merged on #363, #364, #361 and the rest of wave 2: 7,756,908 bytes measured; the ceiling stays 7,760,000.
  // 7,761.9 kB measured with the EPUB landmarks navigation and the localised boilerplate (#200), against 7,757.7 kB before it: the
  // 20-language table's landmark, begin-reading, cover and untitled words and its chapter pattern, plus `cover.xhtml`, in the
  // lazily loaded exporter chunk. The first load did not move (1,027.0 kB gzip, as before). The ceiling rises once, by the measured
  // amount rounded up to the thousand: 7,760,000 + 6,000.
  // Navigation (#474: the views bar, one + New menu, the sidebar's Binder/Findings/Agent tabs, the phone's Views sheet): 7,768,958
  // bytes measured (+11,218 on main's 7,757,740; +6,752 of it in `modern-shell`, +3,488 in the entry for new-menu.ts and the palette's
  // New group, +1,204 in the en and de catalogues). The ceiling is that plus about 1 kB, as earlier raises of this one took.
  // 7,774,178 bytes measured on the merge of origin/main into mission/01-fixes-security (+5,220 on #474's 7,768,958: this
  // branch's #200 exporter growth and the M01 rules/pack fixes, in lazy chunks). The ceiling is that plus about 1 kB.
  // Effort levels per provider, DeepSeek as a full preset and the request-parameters form (#488): 7,782,495 bytes measured (entry
  // 1,206,897). PawCommit Studio raised both ceilings on 2026-11-07 to leave headroom instead of approving each small raise: all JS 8,000,000,
  // entry 1,250,000. With #489 merged in: 7,790.4 kB measured (entry 1,207.9 kB, first load 1,030.3 kB gzip), under all three.
  // With origin/main merged in (the CPU worker of #669 and the search worker of #646, which regroup the lazy chunks): 8,312,279 bytes
  // measured, the first load 1,068.0 kB gzip. The reader Worker keeps `worker.format: 'es'`, which its dynamic imports need. The
  // ceiling is the measured size plus about 3 kB.
  // 8,341.3 kB (8,341,300 bytes) measured with queued coherence reviews and the Review Inbox (#50): the queue/checkpoint substrate and the agent
  // queued path in the entry, the Inbox UI (BackgroundTasks, FindingsPanel, QueuedReviewDetails) and the German catalogue in lazy chunks.
  // Optimisations checked as for the first load above; no duplicated modules, pseudo-locales do not ship. The ceiling is that plus about 1%,
  // rounded up to the thousand. [owner 2026-11-15]
  // H5i measured 8,458,975 bytes raw with no new dependency, duplicated SDK version or production pseudo-locale; form and watch code load on use.
  // The ceiling is the measurement plus about 1%, rounded up to the thousand. [owner 2026-11-17]
  // The import reader Worker (#283, #274, #390) on main at 907394a7: 8,553,612 bytes measured against main's own 8,524,053, so +29,559.
  // Named: the Worker's shared reader chunk +31,505 and the new lazy `text` (+10,824), `zip` (+7,393) and `reader.worker` (+2,187) chunks,
  // while the main-thread `rtf-source` shrinks 29,266 and `text-source` 3,380 because those readers moved into the Worker; the entry gains
  // 1,184 for the command's lazy loader and the catalogues 980. First load 1,090,061 gzip (+517 on main), under its ceiling, which does not move.
  // No new dependency, no duplicated SDK version, no production pseudo-locale; every reader and the Worker itself load on use. The ceiling is
  // the measurement plus about 1%, rounded up to the thousand. [delegated 2026-11-17]
  // The captions import (#287) on main at 0649cd2a, which had just taken the Inklewriter import (#286): 8,657,639 bytes measured
  // against main's own 8,630,973, so +26,666. Named: the new lazy `captions-source` (+10,001) and the captions reader's `src` chunk
  // (+17,172), the catalogues (+4,639 German, +4,173 English), the entry's lazy loader (+1,156), the reader Worker (+503) and the
  // preview dialog (+74); rolldown also regrouped a shared `word-count` chunk (+30,066) out of `manifest` (-22,995), `exporter`
  // (-12,763) and `state` (-6,189). First load 1,095,371 gzip (+3,333 on main: the English catalogue and the entry), under its
  // ceiling, which does not move. No new dependency, no duplicated SDK version, no production pseudo-locale; the reader, its source
  // and the Worker load on use. The ceiling is the measurement plus about 1%, rounded up to the thousand. [delegated 2026-11-18]
  // Typed codex details add an atomic, lazy browser-storage upgrade. The shared format predicate and existing open/transaction
  // handlers avoid a second storage implementation; the details editor stays lazy. Measured 8,745,967 bytes with no new dependency.
  // The i18n catalogue sweep (#328): 8,842,182 bytes measured against 8,786,688 on main (+55,494) — the compiled English catalogue
  // +27.6 kB raw (first load, required before first paint) and the German catalogue +31.8 kB raw (on use), the fixed cost of
  // cataloguing the about 400 remaining literals; the call sites net negative. Re-measured on the merge of main at 6e271846
  // (which carries #746's relations, #740's agent delegation, #769's codex.read ids, #773's provider key events and #752's
  // folder watch): 8,879,683 bytes — the +5.3 kB over the earlier measurement is main's own landed work, not the sweep's.
  // Re-measured on the merge of main at 3b1c6cdc (#782 and #777): 8,885,946 bytes — the +6.3 kB over the earlier
  // measurement is again main's own landed work. Re-measured on the merge of main at 458d4418 (#784's burst judging and
  // #787's per-device key return): 8,886,687 bytes — main's own landed work again. Re-measured on the merge of main at
  // 558631d6 (#790's shell teardown and #791's turn-sticky fallback): 8,887,734 bytes. The ceiling is the new
  // measurement rounded up to the thousand. [delegated 2026-11-21]
  // #85's per-step routing measured 8,894,086 bytes on that same merge once this branch's routing, its step rows and their labels were in:
  // 6,086 over the ceiling above. Checked first and kept: the role row and each step row share one `TargetFields` component instead of two
  // copies of the model field, the model list and the level select; a step's route rides the gateway's existing single-target send and its
  // window check reuses `modelLimits`; no dependency was added and no module moved to the first load. The ceiling is the measurement rounded
  // up to the thousand, as above. [bundle-raise rule 2026-11-20]
  // Replay (#82) measured 8,895,250 bytes on the merge with main at f96d5fe7, against that tree's own 8,895,064: +186 bytes, and 750
  // under the ceiling this leaves in place. What grew is the trace's new `responseFormatHint`, which is what lets a call replay send the
  // schema the recording asked for instead of a made-up one. Checked first and kept: the replay engine itself is not in the app's bundle
  // (tree-shaken out; none of its names are in `dist`), `projectBytes` moved out of the eval runner into `agent/bytes.ts` so the engine
  // cannot pull the runner in, and the cassette's scripted gateway was rebuilt inside the engine instead of imported from `cassette.ts`,
  // whose `node:crypto` key was the one Node-only import the browser build saw. [bundle-raise rule 2026-11-20]
  // The frame's folder-access answer measured 8,895,064 bytes on main at 38d83bce, which measured 8,894,928 on the same build: the change
  // is +136 bytes, and 72 bytes were left under the old ceiling. Checked first and kept: the check is one predicate beside the existing one,
  // it reads the parent's document once and adds no dependency, it lands in a chunk that is already on the first load, and the picker's own
  // path is unchanged. The ceiling is the measurement rounded up to the thousand. [bundle-raise rule 2026-11-21]
  // Re-measured on #579's merge over main at 7ed8a64b: 8,896,131 bytes — the catalogued
  // recurring-tasks words cost 131 bytes over the shared ceiling. Rounded up to the thousand. [bundle-raise rule 2026-11-21]
  // #596's gateway error texts measured 8,916,618 bytes all-JS over 7ed8a64b, 8,917,832 on the merge that
  // adds #579's catalogue words — the entries spread across chunks. Rounded up. [bundle-raise rule 2026-11-21]
  // Replay's dialog measured 8,922,600 raw on the merge with main at 7ed8a64b, against that tree's own 8,896,000 ceiling. A chunk-by-chunk
  // comparison against the same tree without the change shows the growth is the feature and nothing else: the dialog and its stylesheet,
  // the app model that words the refusals and the comparison, the runner that hands the engine the app's gateway and rules, the engine's
  // `draftDiffs`, and the English catalogue text for all of it. No lazy chunk could take it (the Trace tab, where the dialog lives, is
  // already on use), `countBody` replaced the drafting module the comparison would otherwise have pulled in, and the dead exports written
  // before measuring were removed. Staged, rolled back and rebuilt twice: all JS is the same 8,922,600 on a clean rebuild. [delegated 2026-11-21]
  // Measured again on the merge of main 04f250ae, which carries both of the above: 8,948,607 bytes, and 8,948,610 on a clean rebuild. That
  // measurement left the dialog's new German entries untranslated; translating them, so the Appearance screen still shows 100% complete,
  // put 736 more bytes in the on-use `locale-de` chunk and none in the first load. 8,949,346 on the rebuild with them, and the ceiling is
  // that plus 654 bytes, so later work inherits no free room. [delegated 2026-11-22]
  // The EPUB import (#296) and one connection holding many models (#824), measured together on the merge of main aec90b9b:
  // 8,975,867 bytes. Named: the EPUB reader package, the preview source and the Worker, all on-use chunks, and the walker's
  // anchors, notes and noterefs in the import-html chunk; and for the picker the gateway's picked-model list and its checks,
  // the client's several-model setup, the chat picker with its levels and both catalogues' new messages. Optimisations tried
  // first: the picker sits in the already lazy Agent panel and its stylesheet on its own chunk, its model and level names were
  // measured out of the entry, and no dependency was added. The ceiling is the measurement plus under 1 kB. [delegated
  // 2026-11-22]
  // The Kanka import (#293) on the merge of #297's branch: 9,008,325 bytes measured, +23,543 over the merged #297
  // tree; 9,008,341 on the merge of main aec90b9b. Named: the @caotang/import-kanka reader and its preview source, all on-use chunks, and the German Kanka
  // strings in the de catalogue. The ceiling is the measurement rounded up to the thousand. [delegated 2026-11-23]
  // The Word import (#279) on the merge of #293's branch: 9,035,664 bytes measured, +27,339 over the merged #293
  // tree; 9,035,665 on the merge of main aec90b9b. Named: the @caotang/import-docx reader and its preview source, all on-use chunks, and the German Word
  // strings in the de catalogue. The ceiling is the measurement rounded up to the thousand. [delegated 2026-11-23]
  // The AO3 import (#297) on the merge of #296's branch: 8,984,782 bytes measured, +17,525 over the merged #296
  // tree. Measured again on the merge of main aec90b9b, which carries the merged EPUB import: 8,984,862 bytes.
  // Named: the @caotang/import-ao3 adapter and its preview source, all on-use chunks, and the German AO3
  // strings in the de catalogue. Measured again at 8,985,761 bytes after the review fixes (the shared reader and
  // picture refusal lines). Measured again on the merge of main 1ff564dd, which carries the provider-model
  // picker (#824): 8,994,369 bytes. The ceiling is the measurement rounded up to the thousand. [delegated 2026-11-23]
  // The Kanka import (#293) on the merge of main 7e303a1d: 9,018,273 bytes measured, +23,904 over that tree's ceiling.
  // Named: the @caotang/import-kanka reader and its preview source, all on-use chunks, and the German Kanka strings in the
  // de catalogue. Measured again at 9,019,400 bytes at the review-answers head. [delegated 2026-11-23]
  // The Word import (#279): 9,045,172 bytes measured on the merge of main 7e303a1d; 9,046,800 on the merge of the
  // Kanka review answers. Named: the @caotang/import-docx reader and its preview source, all on-use chunks, and the
  // German Word strings in the de catalogue. [delegated 2026-11-23]
  // The OpenDocument import (#298) on the merge of #279's branch: 9,053,813 bytes measured, +18,149 over the
  // merged #279 tree; 9,064,300 on the merge of main 627aafbd, which carries the Kanka review answers. Named:
  // the @caotang/import-odt reader and its preview source, all on-use chunks, and the German OpenDocument
  // strings in the de catalogue. The ceiling is the measurement rounded up to the thousand. [delegated 2026-11-23]
  // 9,065,200 measured at the review-answers head on the merge of main d51c0735 — the numbered-list styles,
  // multi-picture paragraphs and rejected-insertion skips in the two readers. [delegated 2026-11-23]
  // 9,071,600 at the second review round — the shared Markdown escapers, the deletions channel, the text-box
  // reaches and the report lines, all on-use chunks. [delegated 2026-11-23]
  // 9,072,400 at the third — the zip merge's deletions and the anchor shifts. [delegated 2026-11-23]
  // de catalogue. Measured again at 9,019,400 bytes at the review-answers head. [delegated 2026-11-23]
  // The Word import (#279) on the merge of main 7e303a1d, which carries the merged AO3 import: 9,045,172 bytes
  // measured; 9,046,800 on the merge of the Kanka review answers. Named: the @caotang/import-docx reader and its preview
  // source, all on-use chunks, and the German Word strings in the de catalogue. The ceiling is the measurement rounded up
  // to the thousand. [delegated 2026-11-23]
  // The desktop app's own provider transport (#405): 9,022.5 kB measured on CI, 2.5 kB over that ceiling, all of it the entry chunk
  // (every other chunk is the same size to the tenth of a kilobyte). What is named above applies: the transport, its refusals and
  // the wiring that reaches it from Settings. The ceiling is the measurement rounded up to the thousand. [delegated 2026-11-23]
  // 9,075,500 on the merge of main aa653891. [delegated 2026-11-23]
  // 9,049,800 on the merge of main aa653891. [delegated 2026-11-23]
  // The keychain (#404): 9,027.9 kB measured on the merge of main aa653891, 4.9 kB over that tree's ceiling, again the entry
  // chunk. The vault, the channels' contract and the migration are named above. The ceiling is the measurement rounded up to the
  // thousand.
  // [delegated 2026-11-23]
  // 9,080,900 on the merge of main deb99b57. [delegated 2026-11-23]
  // 9,055,300 on the merge of main deb99b57. [delegated 2026-11-23]
  // The native port's hardening (#854), measured on the merge of main deb99b57, which carries the keychain: 9,028.4 kB, 0.4 kB over the
  // ceiling that tree set, again the entry chunk. Named: the GET rule, the mapped-loopback predicate, the no-body head a page answers
  // without a stream, and the guard that ties a chunk to the call still holding its id. The ceiling is the measurement rounded up to
  // the thousand. [delegated 2026-11-23]
  // 9,090,600 on the merge of main 4e21e4f7. [delegated 2026-11-24]
  // 9,097,700 on the merge of main c41a695d. [delegated 2026-11-24]
  // 9,065,000 on the merge of main 4e21e4f7. [delegated 2026-11-24]
  // 9,072,100 on the merge of main c41a695d. [delegated 2026-11-24]
  // The loopback provider target (#867), measured on CI at 9,045.0 kB: the target list moved into native-egress.ts with the
  // `local` flag a profile on this computer now carries, and the setup form draws one paragraph fewer in the desktop build.
  // Optimisations checked: the list cannot be a lazy chunk, because `openAppServices` publishes it at start-up and reads it again
  // before every call, so a dynamic import would only trade these bytes for a chunk that must load before the first request; the
  // loopback test reuses the gateway's `isLocalBase` rather than a second predicate; nothing is duplicated and no dependency,
  // stylesheet or chunk was added. The ceiling is the measurement plus about 1%, as CONTRIBUTING's rule sets. [bundle-raise rule 2026-11-24]
  // The AV episode view (#210) and the Obsidian import (#281), measured together on this branch at 9,386,151 bytes: the lazy
  // ScriptView chunk, its ui-sdk control, the Obsidian reader, preview source, Worker protocol and catalogue strings, all on-use
  // chunks. No dependency was added. The ceiling is the measurement plus about 1%, as CONTRIBUTING's rule sets.
  // [bundle-raise rule 2026-11-30]
  // The windowed desktop (window-manager.md, #986), measured at 9,481,5xx bytes: the new on-use `window-manager` chunk (59.7 kB raw,
  // 18.7 kB gzip: the frame, the taskbar, the layout model and the ui-sdk menu and toolbar it is the first to use) and its catalogue
  // strings. Optimisations checked: the chunk loads only while Modern's Windows switch is on; its chords moved out of keymap.ts so the
  // first load carries none of them (1,126.9 kB gzip, under its ceiling, which does not move); no dependency was added. The ceiling is
  // the measurement plus about 1%, as CONTRIBUTING's rule sets. [bundle-raise rule 2026-12-02]
  // W-3 (#988, tabbed document windows): all JS measured 9,586.9 kB after main reached 9,57x kB; the tab strip is its own on-use chunk
  // (11.4 kB raw), window-manager fell to 34.2 kB raw, and the first load is unchanged at 1,113.1 kB gzip. The ceiling is the measurement
  // plus about 1%. [bundle-raise rule 2026-12-03]
  // Twine format-aware and published-HTML imports (#285), measured at 9,616,422 bytes on the merge with W-3:
  // the format strippers, archive reader and preview mapping ride in the dialogue/import-preview on-use chunks. That fits inside
  // W-3's ceiling, and the first load stays 1,118,993 bytes gzip under its fixed ceiling. [bundle-raise rule 2026-12-03]
  // H-11c (csl.md §14), measured at 9,760,265 bytes on the merge of main after H-3, H-6 and H-4 (H-4 alone measured 9,691,500
  // with its raise to 9,786,000): the new on-use `csl` chunk is 53.2 kB raw (17.0 kB gzip) of the 68.8 kB this change adds, and
  // the rest is the export seam in `exporter` (+4.0 kB), the dialog's citation picker (+1.2 kB) and the `vendor-store` growth
  // above with the shared `xml` reader, which the engine reads its style and locale files through and which keeps a chunk of its
  // own. Optimisations checked: the engine is a chunk of its own that the exporter imports dynamically rather than statically, so a
  // compile whose recipe names no citation style never fetches it (and it is never in the entry; the style files are fetched assets,
  // not JavaScript); the fixture corpus is not bundled; the style assets touch no cap. One
  // ceiling: H-4's 9,786,000 already covers the merged tree, which measures 9,779,100 bytes of all JS (6,900 under it), so H-11c
  // moves no ceiling here. [bundle-raise rule 2026-12-04]
  // The hall chooser (halls.md §5.3, #418) measured at 9,691,500 bytes with its review fixes: the `hall-chooser-lazy` chunk (6,773 B raw)
  // holds the chips, its own catalogue and the one `hall.apply` its create commits, and it reads a definition through `app/hall-model.ts`,
  // the reader the shells' live order already uses, so there is one definition reader and not two (that reader's parser is in the shared
  // `src` chunk). Optimisations tried first: the chooser and its apply are one chunk behind one lazy import (two chunks cost 4.5 kB more
  // and each needed the parser); the definition reader is shared with the shells rather than copied; the stylesheet travels with the chunk,
  // so the entry stylesheet does not move; and hall definitions are fetched assets, so no definition is in any chunk. The first load is
  // 1,124,904 B gzip on main and 1,125,079 B with the chooser, under its fixed ceiling of 1,127,000. `totalJs`'s ceiling is the measurement plus about 1%. [bundle-raise rule 2026-12-04]
  // The citation engine becomes its own chunk (H-11c, csl.md §14): all JS measures 9,786,802 bytes on main e86ecc24, 802 over the
  // 9,786,000 H-4 set, so this change crosses a ceiling and moves it to the measurement plus about 1% (9,884,670) rounded up to the
  // thousand: 9,885,000. What crossed it is the engine's own import seam. The exporter used to import the engine statically, so the
  // chunk rode along with every compile and the engine's code was shared with the `exporter` chunk; importing it inside the render
  // (`renderCompileCitations`) puts the whole engine in its own chunk (+1,332 B there, +447 in `exporter`), which is what the spec
  // claims and what the review found it did not do. Optimisations checked before the raise: the barrel's dynamic import pulls no
  // re-export graph (the chunk holds the engine and no fixture corpus, no `node:fs`, no test data), and the seam's own code is
  // smaller than the slack every change inherits. [bundle-raise rule 2026-12-04]
  // pdf.js extraction for sources (#833): 11,475,025 B measured with `pdf` and `pdf.worker.min` lazy and out of the first load; the ceiling is that plus about 1%, rounded up to the thousand. [bundle-raise rule 2026-12-06]
  // The review view's word diff (#75): 11,593,615 B measured on the merge over main at 80c581d2a, whose own tree measures 11,579,932 — the branch costs 13,683 bytes. What grew, by where it ships: the review dialog, its model and its stylesheet, the prose-diff module, and their catalogue text, all inside the lazy agent chunk, with the prompt preview extracted to the entry unchanged; diff-match-patch was already a dependency in its own lazy chunk. The first load is unchanged (the chunk loads on use). The ceiling is the measurement plus about 1%, rounded up to the thousand. [bundle-raise rule 2026-12-08]
  // `source.retext` (#833): 11,591,736 B measured on main 80c581d2 (which measures 11,579,932): the re-extraction's lazy section,
  // plan and catalogue text, and one registry row. Tried first: the apply rides the import commit's lazy chunk, the inspector section,
  // its plan and its hashing path are separate `React.lazy` chunks, and the vendor-store catch-all exclusion keeps the module out of
  // the startup layers; what remains is the feature's own lazy weight. The ceiling is the measurement plus about 1% (11,707,653),
  // rounded up to the thousand. The first-load ceiling does not move (1,118.8 kB gzip measured). [bundle-raise rule 2026-12-08]
  // Merged over the word-diff raise: both features are lazy and disjoint, so their costs add — 11,608,814 B measured on the merged tree.
  // The ceiling is the measurement plus about 1% (11,724,902), rounded up to the thousand. The first-load ceiling does not move. [bundle-raise rule 2026-12-08]
  // `source.reanchor` (#835): 11,726,888 B measured on the branch rebased over main c431241d; the picker tree beneath it measures
  // 11,724,436, so the re-pointing costs 2,452 bytes — the settle-on-annotation path, the reanchor command's wiring and their catalogue
  // text, all inside the lazy agent chunks, the first load unchanged and its ceiling unmoved. The ceiling is the measurement plus
  // about 1% (11,844,157), rounded up to the thousand. [bundle-raise rule 2026-12-10]
  totalJs: 11_845_000,
  /**
   * Named lazy chunks with a raw cap each, that must exist and must not be in the first load (modern-interface.md §12). `modern-shell`
   * is Modern's JS (ModernShell, the stage, the page, later the ornaments, sidebar, popovers, palette and companion): target 60 kB, cap
   * 70 kB. 4.5 kB raw, 1.8 kB gzip measured at #305.
   */
  // `window-manager` is the windowed desktop (window-manager.md §11): 59.7 kB raw measured at #986, capped at that plus about 10%.
  // W-2 (#987) adds the saved layout and the chunk now carries its own English catalogue (i18n.md §3.3): 66.7 kB raw, capped at that plus about 1%.
  // `csl` is the citation engine (csl.md §14, halls.md §8.1): the style reader, the processor, the item model and the `[@key]` seam,
  // 54,574 bytes raw measured at H-11c on main e86ecc24 (17.4 kB gzip), fetched only by a compile whose recipe names a citation style.
  // It reads a style through the shared `xml` chunk rather than carrying the reader, which is 11,251 bytes of its own. The six style
  // files and the two locale files are fetched assets rather than JavaScript, so they touch no cap. Its first measurement was 53,242
  // with the engine shared into the `exporter` chunk; importing it dynamically to honour the spec moved the whole engine here. The cap
  // is that measurement plus about 1% (55,120), rounded up to the thousand. [bundle-raise rule 2026-12-04]
  // `hall-chooser-lazy` is the hall chooser (halls.md §5.3): the chips, its catalogue and the one `hall.apply` its create commits, 6,773 B
  // raw measured with the review's fixes (the retry a failed index read gets, and the writer's own sentence for a refused plan, in English
  // and German). It reads its definition through `app/hall-model.ts`, the reader the shells already use, so the parser is in the shared
  // `src` chunk rather than in a second copy here; the cap is the measurement plus about 1%.
  // `SourceShelf` is the sources centre view (sources-and-evidence.md §5): measured 15,084 bytes raw on the merged six-slice chain (#838)
  // over main 31971fc2 — the file-kind acceptance and import routing for plain text, saved web pages, ebooks and rich-text files, the
  // matching wording, and their English catalogue text, which i18n.md §3.3 lays statically into the feature chunk's own catalogue; the
  // block reader itself is a separate lazy chunk (8,420 bytes measured). Before the kinds, 14,162 bytes raw measured with the plain-text
  // kind alone; before that, 13,010 bytes raw measured with the passage span a citation chip's activation carries into the reader (§5.2).
  // The research record pane (#836) adds the record list, body and citation strip, gap status and supersede controls and
  // *Continue from here* to the same lazy view: the pane, its own catalogue texts, and the cited-answer component now shared by the
  // agent and sources chunks. Merging main 6d470bcfb (#1172's block sources) into #836 measures 23,968 bytes raw on 2026-12-26:
  // the block-kind UI text and its controls join the record pane in this chunk. The pane's CSS is its own on-use file.
  // The cap is the measurement plus about 1%, rounded up to the thousand: 25,000. [bundle-raise rule 2026-12-26]
  lazy: { 'modern-shell': 70_000, 'window-manager': 67_400, 'hall-chooser-lazy': 6_840, csl: 55_200, SourceShelf: 25_000 },
  css: {
    /**
     * The entry stylesheet (index.html's stylesheet links), raw, as measured: 106,648 bytes with queued coherence reviews and the Review Inbox
     * (#50), which added the Inbox group-title rule (the rest of the Inbox styles are in the lazy queued-review.css). Before that, 105,500 bytes
     * at #305, which added nothing to it (Modern's styles are in its own chunk). It may grow by `entryMargin` (1%) before the number here has to
     * move with a reason. [owner 2026-11-15]
     */
    entry: 106_648,
    entryMargin: 0.01,
    // Current: 98,300 B raw for `modern-shell`'s stylesheet: 97,280 B measured with the storage banner's own row (#735), plus about 1%
    // (owner's standing 2026-11-08 rule; #580/#578). That rule generalises #647's narrow-only reservation to every view and every width:
    // six `:has(.storage-banner)` rules (the stage's grid, the notices' row, the page's row inside it, the binder out of the rows, the toast
    // fix, and where a field is the only content) plus the narrow layout's offsets. Optimisations tried first: the selector was shortened
    // from `:has(> .modern-notices .storage-banner)` to `:has(.storage-banner)` (80 bytes), the notices' width is the one 720 px line the base
    // rule cannot supply once the element is in flow, and moving the rules to the entry stylesheet would have left that cap (191 bytes of
    // headroom) short by more. 96,600 B was measured at #580/#578, after sharing save-recovery row/truncation/control rules.
    /** Lazy stylesheets by chunk name, raw. Modern's (tokens/modern.css and shell-modern.css): 12.3 kB raw, 2.7 kB gzip at #305. */
    // Stageshow polish #357: the Modern control kit (controls-modern.css: buttons, fields, selects, checks, radios, switches, segmented,
    // disclosures, badges, help text, empty states) took the sheet from 47.6 kB to 60,375 bytes raw (9.6 kB gzip); the cap is 59,089 (its first cut) plus
    // about 5%. Raised from 30 kB at #311: every Modern surface (ornaments, sidebar, Scene info, companion, palette, dialogs) is in this
    // one on-use sheet; it never loads for Classic.
    // Stageshow polish #358: dense materials, overlay band, menu columns. 67,121 bytes raw (10.9 kB gzip) measured on top of #357's
    // control kit (+6,746 bytes); the cap is that plus about 2%.
    // Stageshow polish #363: the agent window, Import and Export (header row, folded Recurring tasks and plan actions, the Export recipe
    // fold, Import's rule grid, opaque reading dialogs). 72,615 bytes raw measured (+5,367 on 67,248).
    // Stageshow polish #364: 44 px targets on coarse pointers at every width, the tablet sidebar's room, the agent sheet kept in the
    // overlay band and the touch picture checkbox. 73,752 bytes raw measured with #363 and #364 merged (68,508 for #364 alone on #358's).
    // Stageshow polish #361: the write surfaces (ghost and review bars, Codex, board, timeline, pictures, comic page, Scene info, the
    // More disclosure). 83,185 bytes raw measured with #363, #364 and #361 merged (+9.4 kB on 73,752).
    // Stageshow polish #360: the sidebar's segmented tab head, the panels' disclosures, rows and the Import… menu. 90,565 bytes raw
    // measured merged on #363, #364 and #361 (all CSS; no JS cap moves).
    // Stageshow polish wave 2 (#360–#364): plus calm dialogs, Settings, Home and the palette (one menu style, Compile's rows, Home at
    // 390 px, k-tonal and k-quiet). 93,531 bytes raw measured on the merge; the cap is that plus about 1%.
    // Navigation (#474): the + New capsule and its two-line menu, the Findings count, the views' words hidden at 960–1179 px.
    // 94,550 bytes raw measured (+1,019 on main's 93,531); the cap is that plus about 1%. Raising an owner-recorded cap: see the PR.
    caps: { 'modern-shell': 98_300 },
  },
  // Current: 36,500 B gzip over Classic's first load: 36,144 B measured after save-recovery CSS deduplication and Scene info reuse, plus about 1% (owner's standing 2026-11-08 rule; #580/#578).
  /**
   * "Modern first load" (Classic's plus Modern's chunk and stylesheet, gzip) may exceed Classic's first load by this much. Raised from
   * 25,000 for narrow layout + focus mode, #312/#351; Classic unchanged: 25.4 kB measured on their merge, which is that plus 0.5 kB.
   * Their panels are lazy chunks already; what is left is the slots' wiring in `modern-shell` (§12).
   * Stageshow polish #357: 28.0 kB measured with the control kit, all of it CSS (Modern's stylesheet grew 2.4 kB gzip; no JS moved);
   * the allowance is its first cut (27.7 kB) plus about 0.6 kB.
   * Stageshow polish #358: dense materials, overlay band, menu columns. 29,164 bytes measured, nearly all of it Modern's stylesheet
   * (the JS caps do not move); the allowance is that plus about 1%.
   * Stageshow polish #363: the agent window, Import and Export. 29,950 bytes measured (+0.8 kB on 29,164 at the base, nearly all of it
   * Modern's stylesheet); the allowance was that plus about 0.5%.
   * Stageshow polish #364: phones and tablets (coarse 44 px targets, the tablet sidebar, the kept agent and Scene info sheets), merged on
   * #363. 30,079 bytes measured, nearly all of it Modern's stylesheet (the JS caps do not move).
   * Stageshow polish #361: the write surfaces, merged on #363 and #364. 31,546 bytes measured, nearly all of it Modern's stylesheet; the
   * allowance was that plus about 1%.
   * Stageshow polish #360: the sidebar's tab head, disclosures and rows, merged on #363, #364 and #361. 32,448 bytes measured, nearly
   * all of it Modern's stylesheet (the JS caps do not move).
   * Stageshow polish wave 2 (#360–#364): plus calm dialogs, Settings, Home and the palette. 32,898 bytes measured on the merge,
   * nearly all of it Modern's stylesheet; the allowance is that plus about 1%.
   */
  // Navigation (#474): 34,502 bytes measured (+1,600 on main's 32,902: Modern's chunk +6.8 kB raw and its stylesheet +1.0 kB raw; Classic's
  // first load itself grew 1,309 bytes gzip for new-menu.ts in the entry). The allowance is that plus about 1%. Raising an owner-recorded
  // allowance: see the PR.
  // The storage banner's own row (#735) and the merges since (#580/#578's rule, then #865/#866/#877 and #867's loopback target):
  // 36,144 bytes measured, and the ornament rule (#644) takes it to 36,502 on the merge with main 24a3878c, with 274 bytes of
  // stylesheet (the media query that puts a centred capsule's inline start on the pixel grid; no JS moves, and the narrow layout keeps
  // its own placement). Optimisations tried and kept: the rule is one media query over the existing selector for the existing element,
  // its four declarations are each load-bearing (the rounded start, the released end, the zeroed margin and the rounded half width), and
  // the narrow scoping is what keeps it out of the narrow sheet, so nothing could be dropped or moved to an on-use chunk. The allowance
  // is the measurement rounded up to the thousand, because a ceiling 2 bytes above its measurement fails on the next machine.
  modernFirstLoadDelta: 37_000,
};

/**
 * The mobile build's budget (`apps/desktop/dist-mobile`, docs/architecture/mobile.md §3.1): the web budget with two numbers of its
 * own, because the build has three entries — the app, the account document and the studio frame. Every module an entry reaches is
 * tagged `$initial`, so the two startup layers (`package-shared` for the workspace packages, `app-shared` and its stylesheet for the
 * app's own modules) now also capture what only the account document needs: the sealed-store and key-hierarchy modules and the
 * account document's own modules and styles. Measured on the first mobile build, 2026-12-31, over main 2207edc28: `package-shared`
 * 568,444 bytes raw against the web build's 541.8 kB, the entry stylesheet 108,357 bytes against the web build's 106.1 kB, and
 * `app-shared` 796,794 bytes against 781.6 kB, which stays under its cap.
 *
 * Tried first. A separate build for the account document leaves the app's chunks byte-identical to the web build, at the price of a
 * second copy of the whole app inside the APK (about 1.1 MB gzip), and every asset of the mobile build ships inside the app, so a
 * first load 14.5 kB gzip larger costs no download. A code-splitting group for the account document's own modules would move them
 * out of the app's first load, but the package modules they share with the app's on-use hosted path would still be captured, so it
 * would buy part of 14.5 kB gzip for a second set of chunk rules to keep true.
 *
 * So the two numbers carry their own measurement, each plus about 1% as the bundle rule sets, and everything else is the web
 * budget: the first load measures 1,122.7 kB gzip against the web's 1,131.0 kB ceiling, all JS 11,709.8 kB against 11,845.0 kB and
 * Modern's first load 33.8 kB over Classic's against the 37.0 kB allowed, so none of them moves and the first-load allowance the
 * spec held open was not needed. [bundle-raise rule 2026-12-31]
 */
export const MOBILE_BUDGET = {
  ...BUDGET,
  allow: { ...BUDGET.allow, 'package-shared': 575_000 },
  css: { ...BUDGET.css, entry: 108_357 },
};

/** The budget a build directory is measured against: the mobile mode (`dist-mobile`) has its own, every other build the web one. */
export function budgetFor(dist) {
  return basename(resolve(dist)) === 'dist-mobile' ? MOBILE_BUDGET : BUDGET;
}

/** The lazy chunk whose JS and CSS make "Modern first load". */
export const MODERN_CHUNK = 'modern-shell';

const KB = 1000;

/** A size in kB, one decimal. */
function kb(bytes) {
  return (bytes / KB).toFixed(1);
}

/** A chunk's name: its file name without the extension and the 8-character hash Vite appends (`fontkit.es-B1-xruQ9.js` is `fontkit.es`). */
export function chunkName(file) {
  const base = file.endsWith('.js') ? file.slice(0, -3) : file.endsWith('.mjs') || file.endsWith('.css') ? file.slice(0, -4) : file;
  return base.length > 9 && base[base.length - 9] === '-' ? base.slice(0, -9) : base;
}

/** The value of an attribute in a tag's text, or undefined. */
function attribute(tag, name) {
  for (const quote of ['"', "'"]) {
    const needle = ` ${name}=${quote}`;
    const start = tag.indexOf(needle);
    if (start === -1) continue;
    const from = start + needle.length;
    const end = tag.indexOf(quote, from);
    if (end !== -1) return tag.slice(from, end);
  }
  return undefined;
}

/** The stylesheets index.html links, by file name, in the order the page lists them. */
export function initialStylesOf(html) {
  return tagsOf(html).flatMap((tag) => {
    const spaced = ` ${tag}`;
    const url = tag.startsWith('link ') && attribute(spaced, 'rel') === 'stylesheet' ? attribute(spaced, 'href') : undefined;
    return url === undefined ? [] : [url.slice(url.lastIndexOf('/') + 1)];
  });
}

/** Every tag's text in an HTML page, comments left out, whitespace inside a tag made spaces. */
function tagsOf(html) {
  const tags = [];
  let at = 0;
  while ((at = html.indexOf('<', at)) !== -1) {
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4);
      if (end === -1) break;
      at = end + 3;
      continue;
    }
    const close = html.indexOf('>', at);
    if (close === -1) break;
    tags.push(html.slice(at + 1, close).replaceAll('\n', ' ').replaceAll('\r', ' ').replaceAll('\t', ' '));
    at = close + 1;
  }
  return tags;
}

/** The JS files index.html loads at start: the module script and the modulepreload links, by file name, in the order the page lists them. */
export function initialFilesOf(html) {
  return tagsOf(html).flatMap((tag) => {
    const spaced = ` ${tag}`;
    const isScript = tag.startsWith('script ') && attribute(spaced, 'type') === 'module';
    const isPreload = tag.startsWith('link ') && attribute(spaced, 'rel') === 'modulepreload';
    const url = isScript ? attribute(spaced, 'src') : isPreload ? attribute(spaced, 'href') : undefined;
    return url === undefined ? [] : [url.slice(url.lastIndexOf('/') + 1)];
  });
}

/**
 * Measures the chunks against the budget. `chunks` are `{ file, bytes, gzip }`; `initial` are the file names the first load fetches;
 * `styles`, when given, are the stylesheets `{ files, initial }` in the same shape. Returns the rows (largest first), the first load's
 * gzip size, the total JS, the stylesheet rows, Modern's first load, and the problems.
 */
export function analyse(chunks, initial, budget = BUDGET, styles = undefined) {
  const problems = [];
  const first = new Set(initial);
  const rows = [...chunks]
    .sort((a, b) => b.bytes - a.bytes || (a.file < b.file ? -1 : 1))
    .map((chunk) => {
      const name = chunkName(chunk.file);
      return { chunk, name, initial: first.has(chunk.file), cap: budget.allow[name] };
    });

  for (const { chunk, cap } of rows) {
    if (cap === undefined) {
      if (chunk.bytes > budget.chunkLimit) {
        problems.push(
          `${chunk.file} is ${kb(chunk.bytes)} kB, over the ${kb(budget.chunkLimit)} kB chunk limit and not on the allow-list: load it on use, split it, or add it to BUDGET.allow with the reason`,
        );
      }
    } else if (chunk.bytes > cap) {
      problems.push(`${chunk.file} is ${kb(chunk.bytes)} kB, over its allow-list cap of ${kb(cap)} kB`);
    }
  }

  for (const name of Object.keys(budget.allow)) {
    const named = rows.filter((row) => row.name === name);
    if (named.length === 0) {
      problems.push(`"${name}" is on the allow-list but no chunk has that name: remove the entry, or rename it to the chunk's new name`);
    } else if (named.every((row) => row.chunk.bytes <= budget.chunkLimit)) {
      const size = Math.max(...named.map((row) => row.chunk.bytes));
      problems.push(`"${name}" is on the allow-list but its chunk is ${kb(size)} kB, under the ${kb(budget.chunkLimit)} kB limit: remove the entry`);
    }
  }

  const known = new Set(chunks.map((chunk) => chunk.file));
  for (const file of initial) {
    if (!known.has(file)) problems.push(`index.html loads ${file}, which is not in the build`);
  }

  const initialGzip = rows.filter((row) => row.initial).reduce((sum, row) => sum + row.chunk.gzip, 0);
  if (initialGzip > budget.initialGzip) {
    problems.push(`the first load is ${kb(initialGzip)} kB gzip, over the ${kb(budget.initialGzip)} kB budget`);
  }
  const totalJs = rows.reduce((sum, row) => sum + row.chunk.bytes, 0);
  if (totalJs > budget.totalJs) {
    problems.push(`all JS is ${kb(totalJs)} kB, over the ${kb(budget.totalJs)} kB ceiling`);
  }

  for (const [name, cap] of Object.entries(budget.lazy ?? {})) {
    const named = rows.filter((row) => row.name === name);
    if (named.length === 0) problems.push(`the lazy chunk "${name}" is not in the build: it was renamed or merged into another chunk`);
    for (const row of named) {
      if (row.initial) problems.push(`${row.chunk.file} is in the first load, and "${name}" must load only on use`);
      if (row.chunk.bytes > cap) problems.push(`${row.chunk.file} is ${kb(row.chunk.bytes)} kB, over its lazy cap of ${kb(cap)} kB`);
    }
  }

  const styleRows = styles === undefined ? [] : stylesReport(styles, budget, problems);
  const report = { rows, initialGzip, totalJs, problems, styles: styleRows };
  const modern = modernFirstLoad(report);
  if (modern !== undefined && budget.modernFirstLoadDelta !== undefined && modern - initialGzip > budget.modernFirstLoadDelta) {
    problems.push(
      `Modern's first load is ${kb(modern)} kB gzip, ${kb(modern - initialGzip)} kB over Classic's, more than the ${kb(budget.modernFirstLoadDelta)} kB allowed`,
    );
  }
  return { ...report, modernFirstLoad: modern };
}

/** The stylesheets with what each is, checking the entry's and the lazy caps. */
function stylesReport(styles, budget, problems) {
  const first = new Set(styles.initial);
  const rows = [...styles.files]
    .sort((a, b) => b.bytes - a.bytes || (a.file < b.file ? -1 : 1))
    .map((chunk) => ({ chunk, name: chunkName(chunk.file), initial: first.has(chunk.file) }));
  const css = budget.css;
  if (css !== undefined) {
    const entry = rows.filter((row) => row.initial).reduce((sum, row) => sum + row.chunk.bytes, 0);
    const ceiling = Math.floor(css.entry * (1 + css.entryMargin));
    if (entry > ceiling) {
      problems.push(`the entry stylesheet is ${kb(entry)} kB, over ${kb(css.entry)} kB measured plus ${css.entryMargin * 100}% (${kb(ceiling)} kB)`);
    }
    for (const [name, cap] of Object.entries(css.caps)) {
      const named = rows.filter((row) => row.name === name);
      if (named.length === 0) problems.push(`the stylesheet "${name}" is not in the build`);
      for (const row of named) {
        if (row.initial) problems.push(`${row.chunk.file} is linked from index.html, and "${name}" must load only on use`);
        if (row.chunk.bytes > cap) problems.push(`${row.chunk.file} is ${kb(row.chunk.bytes)} kB, over its cap of ${kb(cap)} kB`);
      }
    }
  }
  return rows;
}

/** Classic's first load plus Modern's chunk and stylesheet, gzip, or undefined when the build has no Modern chunk. */
function modernFirstLoad(report) {
  const js = report.rows.filter((row) => row.name === MODERN_CHUNK && !row.initial);
  if (js.length === 0) return undefined;
  const css = report.styles.filter((row) => row.name === MODERN_CHUNK && !row.initial);
  return report.initialGzip + [...js, ...css].reduce((sum, row) => sum + row.chunk.gzip, 0);
}

/** The report as a table, then the totals and the problems, if any. */
export function renderReport(report) {
  const lines = [['chunk', 'raw kB', 'gzip kB', 'loads']];
  for (const { chunk, initial, cap } of report.rows) {
    const when = initial ? 'first load' : 'on use';
    lines.push([chunk.file, kb(chunk.bytes), kb(chunk.gzip), cap === undefined ? when : `${when} (cap ${kb(cap)})`]);
  }
  const widths = [0, 1, 2].map((column) => Math.max(...lines.map((line) => line[column].length)));
  const table = lines.map((line) =>
    [line[0].padEnd(widths[0]), line[1].padStart(widths[1]), line[2].padStart(widths[2]), line[3]].join('  ').trimEnd(),
  );
  const firstLoad = report.rows.filter((row) => row.initial);
  const firstRaw = firstLoad.reduce((sum, row) => sum + row.chunk.bytes, 0);
  const out = [
    ...table,
    '',
    `first load: ${firstLoad.length} files, ${kb(firstRaw)} kB raw, ${kb(report.initialGzip)} kB gzip`,
    `all JS: ${report.rows.length} files, ${kb(report.totalJs)} kB raw`,
  ];
  for (const { chunk, initial } of report.styles ?? []) {
    out.push(`css ${chunk.file}: ${kb(chunk.bytes)} kB raw, ${kb(chunk.gzip)} kB gzip, ${initial ? 'first load' : 'on use'}`);
  }
  if (report.modernFirstLoad !== undefined) {
    out.push(`Modern first load: ${kb(report.modernFirstLoad)} kB gzip (${kb(report.modernFirstLoad - report.initialGzip)} kB over Classic's)`);
  }
  if (report.problems.length === 0) {
    out.push('bundle size: ok');
  } else {
    out.push('', ...report.problems.map((problem) => `- ${problem}`), '', 'bundle size: FAILED');
  }
  return out.join('\n');
}

/** Reads `<dist>/index.html`, `<dist>/assets/*.js` and `.mjs`, and `<dist>/assets/*.css`. */
export function readBuild(dist) {
  const html = join(dist, 'index.html');
  const assets = join(dist, 'assets');
  if (!existsSync(html) || !existsSync(assets)) {
    throw new Error(`no build in ${dist}: run pnpm build first`);
  }
  const measure = (file) => {
    const bytes = readFileSync(join(assets, file));
    return { file, bytes: bytes.length, gzip: gzipSync(bytes).length };
  };
  const files = readdirSync(assets);
  const page = readFileSync(html, 'utf8');
  return {
    chunks: files.filter((file) => file.endsWith('.js') || file.endsWith('.mjs')).map(measure),
    initial: initialFilesOf(page),
    styles: { files: files.filter((file) => file.endsWith('.css')).map(measure), initial: initialStylesOf(page) },
  };
}

// Run directly: `node tools/check-bundle-size.mjs [dist]`.
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const dist = resolve(process.argv[2] ?? join(fileURLToPath(new URL('..', import.meta.url)), 'apps', 'desktop', 'dist'));
  const build = readBuild(dist);
  const report = analyse(build.chunks, build.initial, budgetFor(dist), build.styles);
  process.stdout.write(`${renderReport(report)}\n`);
  if (report.problems.length > 0) process.exitCode = 1;
}
