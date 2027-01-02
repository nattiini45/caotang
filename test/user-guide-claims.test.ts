/**
 * The user guide names controls and stops by the words the app shows, so a guide sentence can drift from the code without anything
 * failing. These tests pin the claims that are easiest to get wrong: what a reopened folder can save to, the
 * shot board's card sizes and derive offer, and the stop a tab shows when Caotang was updated in another tab. Each reads the source
 * the claim describes too, so a renamed control fails here rather than leaving the guide naming a button that is gone.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readFolded } from '../tools/fragments.mjs';

import { COMMAND_REGISTRY, HOOKS_MAX, codexImportCommands, HOOK_EVENTS_RUN, HOOK_PATTERNS_MAX, HOOK_TEXT_MAX, MACROS_MAX, MACRO_DESCRIPTION_MAX, MACRO_STEPS_MAX, readHook } from '../packages/bus/src/index.js';
import { BUILTIN_COMMAND_NAMES } from '../packages/harness/src/commands/slash.js';
import { macroCommandName } from '../packages/harness/src/macro.js';

const repoRoot = resolve(__dirname, '..');

function read(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8');
}

const guide = read('docs/USER-GUIDE.md');
const changelog = readFolded('changelog');

describe('provider request-limit guidance', () => {
  it('says the limit is settled automatically, covers only calls that generate a response, and is not a setting', () => {
    const guidance = guide.split('\n').find((line) => line.startsWith('In **Providers**, Caotang settles how many calls'));
    expect(guidance).toContain('calls that generate a response');
    expect(guidance).toContain('Model lists and the checks run when saving a profile are outside this limit');
    expect(guidance).toContain('This is not a setting');
    const overview = read('README.md').split('\n').find((line) => line.startsWith('Adding a provider is a key and one press'));
    expect(overview).toContain('settled automatically');
    expect(overview).toContain('Model lists and save-time provider checks are not part of the request limit');
    const translated = read('docs/i18n/de/USER-GUIDE.md').split('\n').find((line) => line.startsWith('Unter **Anbieter** legt Caotang selbst fest'));
    expect(translated).toContain('Aufrufe, die eine Modellantwort erzeugen');
    expect(translated).toContain('Modelllisten und die Prüfungen beim Speichern eines Profils liegen außerhalb dieser Grenze');
    expect(translated).toContain('Das ist keine Einstellung');
    const gateway = read('packages/gateway/src/gateway.ts');
    const listing = gateway.slice(gateway.indexOf('async function listModels('), gateway.indexOf('function modelLimits('));
    const probe = gateway.slice(gateway.indexOf('async function probeResponseFormat('), gateway.indexOf('function modelCaps('));
    expect(listing).toContain('await requestJson(');
    expect(probe).toContain('await probeJsonObject(');
    expect(listing).not.toContain('limiter.acquire(');
    expect(probe).not.toContain('limiter.acquire(');
  });

  it('names no Requests at once or Prompt caching setting any more', () => {
    for (const path of ['docs/USER-GUIDE.md', 'README.md', 'docs/i18n/de/USER-GUIDE.md']) {
      const text = read(path);
      expect(text, path).not.toContain('**Requests at once**');
      expect(text, path).not.toContain('**Gleichzeitige Anfragen**');
      expect(text, path).not.toContain('**Prompt caching**, on by default');
    }
  });
});

describe('the user guide matches what the app does', () => {
  it('says a folder this browser does not keep saves back to the folder, and only a different version is an unsaveable copy', () => {
    // The project lifecycle: adopt() keeps the folder's id unless this browser already holds it, and saveFolder refuses only a copy in the
    // folder of the book it was copied from (integrity-model `folderProjectRoute` 'original'); any other project is asked about.
    const lifecycle = ['project-bundle', 'folder-save/save', 'folder-open'].map((name) => read(`apps/desktop/src/app/${name}.ts`)).join('\n');
    expect(lifecycle).toMatch(/if \(taken\.has\(originalId\) \|\| \(await hasScopedRules\(originalId\)\)\)/);
    // The second disjunct is #520: an id that already has folder-scoped allow rules on this machine is re-keyed on open, so an
    // imported or copied project never inherits another instance's approvals — the guide says the same in Settings › Agent.
    expect(guide).toMatch(/a project you import never inherits approvals someone else wrote/);
    expect(lifecycle).toMatch(/if \(route === 'original'\) throw new Error\(copyCannotSaveIntoFolder\(\)\)/);
    expect(read('apps/desktop/src/app/integrity-model.ts')).toMatch(/facts\.copiedFrom !== null && facts\.folderId === facts\.copiedFrom \? 'original' : 'other'/);
    expect(guide).toMatch(/A second copy of a book, opened from that book's folder, still cannot be saved into it\./);
    expect(guide).toMatch(/A folder whose project this browser does not keep opens as its project, and saving writes back to the folder\./);
    // docs/decisions.md: a different version asks which to keep, and the separate copy is one of the three answers (answerFolderDiffers).
    expect(lifecycle).toMatch(/if \(route === 'ask' && stored !== null\)/);
    expect(read('apps/desktop/src/components/Home.tsx')).toContain('Open as a separate copy');
    expect(guide).toMatch(/If it holds a different version, Caotang asks which to keep/);
    expect(guide).toMatch(/\*\*Open as a separate copy\*\* opens the folder as a second copy with its own id, which cannot be saved into the folder\./);
    expect(guide).not.toMatch(/Otherwise the folder opens as a copy/);
    expect(guide).not.toMatch(/The project opens as a copy in your browser/);
    expect(changelog).not.toMatch(/any other folder opens as a copy/);
  });

  it('names the shot board’s card sizes and the empty board’s derive offer in the words the board shows', () => {
    const view = read('apps/desktop/src/media/shot-board/ShotBoard.tsx');
    expect(view).toMatch(/ariaLabel="Shot card size"/);
    expect(view).toMatch(/Derive shots from “/);
    const storyboard = guide.slice(guide.indexOf('## Planning a storyboard'), guide.indexOf('## The codex'));
    expect(storyboard).toMatch(/\*\*Shot card size\*\*/);
    expect(storyboard).toMatch(/\*\*S\*\* shows the shot number and the picture/);
    expect(storyboard).toMatch(/\*\*Derive shots from “Scene”\*\*/);
  });

  it('names the offer before a big plan and the Background tasks controls in the words the panel shows, and lists what background tasks do not do yet', () => {
    // PlanOfferCard.tsx and BackgroundTasks.tsx are the words the guide names; the threshold is the harness's constant.
    const offer = read('apps/desktop/src/components/PlanOfferCard.tsx');
    for (const label of ['Run now', 'Run in background', 'Cancel']) expect(offer).toContain(label);
    expect(read('packages/harness/src/agent/background.ts')).toMatch(/BACKGROUND_OFFER_MIN_CALLS = 5;/);
    const tasks = read('apps/desktop/src/components/BackgroundTasks.tsx');
    for (const label of ['Background tasks', 'Review', 'Resume', 'Cancel', 'Dismiss']) expect(tasks).toContain(label);
    const agent = guide.slice(guide.indexOf('## The agent'), guide.indexOf('## Skills'));
    expect(agent).toContain('**Run now**, **Run in background** or **Cancel**');
    expect(agent).toContain('A task runs only while the project is open in this tab.');
    expect(agent).toContain('**Review Inbox** holds ready drafts and published review reports');
    expect(agent).toContain('**Approve** applies them as one change that the checkpoint can restore');
    const missing = guide.slice(guide.indexOf('## What is not in this build yet'));
    expect(missing).toContain('**Background tasks.** Work runs only while the project is open in this tab');
    expect(missing).toContain('A changed review needs a new costed preview, not an automatic reroute or extra calls');
    expect(changelog).toContain('there is no Web Worker (no typing jank has been measured)');
  });

  it('names Review changes in the plan-card guidance, in the words the card and the dialog show', () => {
    // The review view (#75): the guide's plan-card and draft bullets name the button, the leave-out and the
    // preview rule, and the words are the ones PlanCard and the review dialog render.
    expect(read('apps/desktop/src/components/agent/plan/plan-actions.tsx')).toContain('Review changes');
    const dialog = read('apps/desktop/src/components/ReviewDialog.tsx');
    for (const label of ['Leave out', 'Done reviewing', 'Reviewed']) expect(dialog).toContain(label);
    const agent = guide.slice(guide.indexOf('## The agent'), guide.indexOf('## Skills'));
    expect(agent).toContain('**Review changes**');
    expect(agent).toContain('**Leave out**');
    expect(agent).toContain("difference in **Review changes**");
  });

  it('lists the stop a tab shows when Caotang was updated in another tab, with what to do', () => {
    expect(read('apps/desktop/src/components/StaleTabNotice.tsx')).toMatch(/<Trans>Caotang was updated in another tab<\/Trans>/);
    const wrong = guide.slice(guide.indexOf('## When something seems wrong'));
    expect(wrong).toMatch(/\*\*Caotang was updated in another tab\.\*\*[^\n]*Export a backup[^\n]*then reload this tab/);
  });
});

/**
 * The review's claims: each sentence the guide gained names a control, a refusal or a count, and the source that says it.
 * A claim checks the guide sentence and the code line it describes, so a change to either side fails here, not in the writer's hands.
 */
describe('the user guide’s reviewed claims match the code', () => {
  it('says a new document needs a chapter, and the empty editor offers New chapter', () => {
    expect(guide).toContain('With nothing selected, or only the manuscript, it makes no document and says that a document goes inside a chapter. The empty editor then offers **New chapter**.');
    // The sentence is the bus's, and the binder says it.
    expect(read('packages/bus/src/descriptors.ts')).toContain("CHAPTERLESS_DOCUMENT_REFUSAL = 'A document goes inside a chapter, not directly under the manuscript.'");
    expect(read('apps/desktop/src/app/binder-model/refusals.ts')).toContain('return CHAPTERLESS_DOCUMENT_REFUSAL;');
    expect(read('apps/desktop/src/components/EditorPane.tsx')).toContain('New chapter');
  });

  it('says folders nest into parts, where New folder goes, and how a part compiles, as the code does (#269)', () => {
    expect(guide).toContain('A book in parts has a folder for each part, holding its chapters: Part → Chapter → Scene. A part\'s row says **Part**.');
    expect(guide).toContain('With a part selected, it adds a chapter inside that part.');
    expect(guide).toContain('Chapter numbers run on across parts: if Part One has three chapters, Part Two starts at chapter 4.');
    const model = read('apps/desktop/src/app/binder-model/refusals.ts');
    // The binder no longer refuses a folder inside a folder, and New folder goes inside a selected part.
    expect(model).not.toContain("'folder-in-folder'");
    expect(model).toContain('if (isPart(state, cursor.id)) return cursor.id;');
    expect(read('apps/desktop/src/components/binder/row-view.tsx')).toContain('<span className="row-role"><Trans>Part</Trans></span>');
    // The compile counts parts apart from chapters, and the default part label is the part's title.
    expect(read('packages/exporter/src/flatten.ts')).toContain('partCount += 1;');
    expect(read('packages/exporter/src/template.ts')).toContain("partLabel: '{partTitle}',");
    // The decision that superseded the three-tier line is recorded, and the line it replaced is gone from every doc.
    const decisions = readFolded('decisions');
    expect(decisions).toContain('Supersedes the earlier [delegated] three-tier line');
    for (const path of ['docs/decisions.md', 'docs/ARCHITECTURE.md', 'docs/architecture/ui-modules.md', 'docs/architecture/exporter.md', 'docs/USER-GUIDE.md']) {
      expect(read(path), path).not.toMatch(/never creates? folder-in-folder|binder is three tiers|three-tier (?:model|structure|invariant)/);
    }
    expect(read('docs/architecture/project-format.md')).toContain('Nesting depth is **not capped**, by decision');
  });

  it('says the window is at least 960 px wide and the toolbar wraps below 1100 px', () => {
    expect(guide).toContain('At 960 px and wider the layout is the desktop one: under 1100 px the toolbar wraps onto a second row');
    const css = read('apps/desktop/src/styles.css');
    expect(css).toContain('min-width: 960px');
    expect(css).toContain('@media (max-width: 1100px)');
  });

  it('names the narrow layout’s controls and the views it leaves to a desktop in the words the app shows', () => {
    const section = guide.slice(guide.indexOf('## Using Caotang on a phone or tablet'), guide.indexOf('## Settings'));
    expect(section.length).toBeGreaterThan(0);
    // The narrow layout is the stylesheet's block below 960 px, and the guide says so.
    expect(read('apps/desktop/src/styles.css')).toContain('@media (max-width: 959px)');
    expect(section).toContain('under 960 px wide');
    // The narrow toolbar's buttons are drawn by the Classic shell (modern-interface.md §4.1).
    const shell = read('apps/desktop/src/components/shell/ClassicShell.tsx');
    for (const label of ['Binder', 'Inspector', 'More']) {
      expect(section).toContain(`**${label}**`);
      // The label is a catalogue message (i18n.md): the shell renders it as `<Trans>…</Trans>`, or as plain text before it was localised.
      expect(shell.split('\n').some((row) => [label, `<Trans>${label}</Trans>`].includes(row.trim()))).toBe(true);
    }
    // The More menu's entries, each a label in the shell actions the menu renders from (modern-interface.md §4.2).
    const actions = read('apps/desktop/src/app/shell-actions.ts');
    expect(shell).toContain('items={classicMenu(actions)}');
    for (const label of ['Projects', 'Project details', 'Undo', 'Focus mode', 'Skills', 'Instructions', 'Compile…', 'Export bundle', 'Save to folder', 'Settings']) {
      expect(section).toContain(`**${label}**`);
      // Each label is a catalogue message (t`…`) in the shell actions, or a plain string literal.
      expect(actions.includes(`t\`${label}\``) || actions.includes(`'${label}'`)).toBe(true);
    }
    expect(read('apps/desktop/src/components/binder/row-view.tsx')).toContain('aria-label={t`Actions for ${title}`}');
    expect(section).toContain('**Actions for …**');
    // The views left to a desktop say "Open on desktop" and name themselves; the guide lists the same six.
    const model = read('apps/desktop/src/app/narrow-model.ts');
    expect(read('apps/desktop/src/components/narrow.tsx')).toContain('Open on desktop: ${{ name: note.name }}');
    for (const name of ['the corkboard', 'the storyboard', 'the dialogue branch graph', 'the screenplay Pages view', 'MCP & tools', 'the other export formats']) {
      expect(model.includes(`name: t\`${name}\``) || model.includes(`name: '${name}'`)).toBe(true);
    }
    expect(section).toContain('**Open on desktop**');
    for (const view of ['the corkboard', 'a storyboard', 'a dialogue container', '**Pages** view', '**Settings › MCP & tools**', '**Compile…** as anything but Markdown or plain text']) {
      expect(section).toContain(view);
    }
    expect(model).toContain("export const NARROW_EXPORT_FORMATS: readonly ExportFormat[] = ['md', 'txt'];");
  });

  it('says focus mode’s status line tells the writer when the panels stay', () => {
    expect(guide).toContain('The status line says so when you turn focus on, and its **Settings › Writing** opens that setting.');
    // The wording, with "Settings › Writing" a link to the section.
    const workspace = read('apps/desktop/src/components/Workspace.tsx');
    // The words are still in the source, inside the message macro that extracts them.
    expect(workspace).toContain('text: t`Focus mode is on. The binder and inspector stay open, as set in `');
    expect(workspace).toContain("link: { label: t`Settings › Writing`, after: '.', onClick: () => setSettingsSection('writing') }");
  });

  it('says History’s Today includes the open sitting, as the status line does', () => {
    expect(guide).toContain('**Today** includes the sitting that is open, so it matches the status line.');
    expect(read('apps/desktop/src/components/WritingHistory.tsx')).toContain('historyReading(sessions, new Date(), target.target, target.words)');
  });

  it('says a folder of a project another tab has open is refused, and a removed caotang.json is asked about', () => {
    expect(guide).toContain('A folder of a project another tab has open is refused, as opening that project from the projects list is.');
    expect(guide).toContain('If another program removed `caotang.json`, the question says so, and saving writes it back from this tab.');
    expect(read('apps/desktop/src/components/workspace-folder-questions.tsx')).toContain('This folder’s caotang.json was removed');
  });

  it('says a project file that names another app, or a newer format, is refused with nothing written and no rebuild', () => {
    expect(guide).toContain('A project file that names another app, or a format newer than this version of Caotang reads, is refused instead');
    expect(read('packages/store/src/read.ts')).toContain('so it will not open the project');
  });

  it('says in troubleshooting that a newer format opens in a newer Caotang and a file naming another app is not a Caotang project', () => {
    expect(guide).toContain('A file in a newer format opens in a newer Caotang. A file that names another app is not a Caotang project.');
    const reader = read('packages/store/src/read.ts');
    expect(reader).toContain('so it will not open the project. Open it in a newer Caotang.');
    expect(reader).toContain('so it is not a Caotang project, and Caotang will not open it.');
  });

  it('says what an open notes is said in whole sentences, with the smaller things counted', () => {
    expect(guide).toContain('When a project or folder opens, Caotang says what it noted, in whole sentences.');
    expect(read('apps/desktop/src/app/integrity-model.ts')).toContain('Caotang also noted');
  });

  it('says the shot prompt keeps the text typed for each vendor, and says when a stored prompt replaced it', () => {
    expect(guide).toContain('The text you type for one vendor stays when you switch to another vendor and back.');
    expect(read('apps/desktop/src/media/ShotPromptEditor.tsx')).toContain('the text you had typed for it was replaced by the saved prompt');
  });

  it('says the demo says so in words and changes nothing when it cannot draft or fill synopses', () => {
    expect(guide).toContain('When it cannot make its draft or fill its synopses, it says so in words, and nothing changes.');
    const scripts = read('packages/gateway/src/mock/agent-scripts.ts');
    expect(scripts).toContain('No draft was made, so nothing changed.');
    expect(scripts).toContain('No synopses were written, so nothing changed.');
  });

  it('says a compile Caotang refuses is said inside the Export dialog, beside Compile, and no file is saved', () => {
    expect(guide).toContain('A compile that Caotang refuses is said inside the dialog, beside **Compile**, and no file is saved.');
    expect(read('apps/desktop/src/components/ExportDialog.tsx')).toContain('the reason is said here, next to Compile');
  });

  it('says the title page date is the writer’s own day, not the UTC day', () => {
    expect(guide).toContain("The title page's date is the day you compile, in your own time zone, not the UTC day.");
    expect(read('packages/exporter/src/exporter.ts')).toContain('const date = localDayOf(at);');
  });

  it('says the model review sends each scene only the codex entries its include policies select', () => {
    expect(guide).toContain('The review sends each scene only the codex entries its include policies select for that scene');
    const context = read('packages/harness/src/coherence-review-context.ts');
    expect(context).toContain('const { candidates } = selectCandidates({');
    expect(context).toContain('tree: state.manifest.tree,');
    expect(context).toContain('focusDocId: docId,');
  });

  it('says a queued review is approved with its scope, route and bounds before it runs', () => {
    expect(guide).toContain('Before **Queue this review**, read the documents and exclusions');
    expect(read('apps/desktop/src/components/FindingsPanel.tsx')).toContain('Queue a review');
    expect(read('apps/desktop/src/app/task-store/model.ts')).toContain("'completed'");
  });

  it('says a large scope asks on the status line at more than 20 documents, and Scan it anyway runs the scope that asked', () => {
    expect(guide).toContain('A scope of more than 20 documents asks first: the status line asks, and the panel shows **Scan it anyway**. **Scan it anyway** runs the scope that asked');
    const panel = read('apps/desktop/src/components/FindingsPanel.tsx');
    expect(panel).toContain("report({ text: t`This scope covers more than ${{ limit: SCAN_DOC_GUARD }} documents. Split it, or press “Scan it anyway” to scan all of it.`, tone: 'info' });");
    expect(panel).toContain('const scope = approved && pendingScope !== null ? pendingScope : scopeFor(scopeChoice, currentDocId);');
    expect(read('packages/coherence/src/model.ts')).toContain('export const SCAN_DOC_GUARD = 20;');
  });

  it('says the dismissal picker takes focus when it opens', () => {
    expect(guide).toContain('its picker takes focus');
    expect(read('apps/desktop/src/components/findings/dismiss-picker.tsx')).toContain('firstReason.current?.focus();');
  });

  it('says a visual reference card names a picture no longer in the project', () => {
    expect(guide).toContain('says so when a picture is no longer in the project');
    expect(read('apps/desktop/src/app/plan-preview/words.ts')).toContain('msg`a picture that is no longer in the project`');
  });

  it('says a manual codex entry is sent in the documents under the folder it is attached to', () => {
    expect(guide).toContain('**Manual**: only in the documents it is attached to, and in the documents inside a folder it is attached to.');
    const candidates = read('packages/codex/src/candidates.ts');
    // The focus scope is the document and every folder above it, and a manual entry is sent when it is attached to any of them.
    expect(candidates).toContain('cursor = parentOf.get(cursor);');
    expect(candidates).toContain('const via = attachedVia(entry, scope);');
  });

  it('says focus moves to the item that takes a deleted one’s place', () => {
    expect(guide).toContain("After a delete, focus goes to the item that takes the deleted one's place.");
    expect(guide).toContain('After a delete, focus goes to the card that takes its place.');
    expect(read('apps/desktop/src/components/workspace-delete.ts')).toContain('return siblings[at + 1]?.id ?? siblings[at - 1]?.id ?? node.parentId;');
    expect(read('apps/desktop/src/components/Workspace.tsx')).toContain('if (place !== null) focusAfterDelete(place);');
  });

  it('says the screenplay PDF prints Arabic, Persian, Urdu and Hebrew in their own fonts, ordered by UAX #9, loaded only when needed, with the page not mirrored', () => {
    const pdfSection = guide.slice(guide.indexOf('### The screenplay PDF'), guide.indexOf('## Writing dialogue'));
    expect(pdfSection).toContain('Arabic, Persian, Urdu and Hebrew print in Noto Sans Arabic and Noto Sans Hebrew, which are loaded only for a script that has them');
    expect(pdfSection).toContain('the margins, the page numbers, the transitions and the order of dual dialogue are not mirrored');
    expect(pdfSection).toContain('a character name in them needs a `@` in front');
    expect(pdfSection).toContain('are left out of the print');
    expect(pdfSection).toContain('Nastaliq');
    const render = read('packages/screenplay/src/render-pdf.ts');
    expect(render).toContain('if (layout.shapedScripts.length === 0 || support === undefined) return undefined;');
    expect(render).toContain("await import('./rtl-font.js')");
    expect(read('packages/pdf-fonts/src/bidi.ts')).toContain("const RTL_LANGUAGES: ReadonlySet<string> = new Set(['ar', 'fa', 'ur', 'he', 'yi']);");
    expect(read('packages/screenplay/src/paginate/measure.ts')).toContain('\\u061f\\u06d4\\u061b');
    expect(changelog).toContain('machine-verified, not reader-verified');
  });

  it('says the screenplay PDF prints the Indic scripts in their Noto Sans fonts, shaped, broken between syllables, split after the danda, with a @ for a cue', () => {
    const pdfSection = guide.slice(guide.indexOf('### The screenplay PDF'), guide.indexOf('## Writing dialogue'));
    expect(pdfSection).toContain('Hindi, Marathi, Nepali and Sanskrit print in Noto Sans Devanagari');
    expect(pdfSection).toContain('Bengali and Assamese in Noto Sans Bengali');
    expect(pdfSection).toContain('Sinhala in Noto Sans Sinhala');
    expect(pdfSection).toContain('Each font is loaded only for a file that has its script');
    expect(pdfSection).toContain('a word wider than the column breaks only between syllables, never inside a conjunct');
    expect(pdfSection).toContain('needs a `@` in front, as in `@राम`');
    const render = read('packages/screenplay/src/render-pdf.ts');
    expect(render).toContain('rtlFontPrints(base) ?? indicFontPrints(base)');
    expect(read('packages/screenplay/src/paginate/measure.ts')).toContain('\\u0964\\u0965');
    expect(read('packages/pdf-fonts/package.json')).toContain('"fontkit": "2.0.4"');
    expect(read('packages/pdf-fonts/package.json')).toContain('"harfbuzzjs": "1.6.3"');
    expect(guide).toContain('Characters that none of its fonts has, such as Glagolitic, print as `?`');
  });

  it('says the screenplay PDF prints CJK in its fallback font, two columns a character, loaded only when needed', () => {
    const pdfSection = guide.slice(guide.indexOf('### The screenplay PDF'), guide.indexOf('## Writing dialogue'));
    expect(pdfSection).toContain('Other characters, such as Chinese, Japanese and Korean, print in Noto Sans Mono CJK SC.');
    expect(pdfSection).toContain('A script with no such character does not load this font.');
    expect(pdfSection).toContain('A Chinese, Japanese or Korean character takes the width of two Courier letters.');
    expect(pdfSection).toContain('Korean breaks at spaces.');
    expect(pdfSection).not.toMatch(/such as Chinese or emoji, prints as a question mark/);
    const render = read('packages/screenplay/src/render-pdf.ts');
    expect(render).toContain('if (layout.fallbackCharacters.length === 0 || load === undefined) return undefined;');
    expect(render).toContain("await import('./cjk-font.js')");
    expect(read('packages/screenplay/src/width.ts')).toContain("return inRanges(ch.codePointAt(0) ?? 0, WIDE) ? 2 : 1;");
    expect(read('packages/screenplay/src/cjk-font.ts')).toContain("NOTO_CJK_POSTSCRIPT_NAME = 'NotoSansMonoCJKsc-Regular'");
    expect(changelog).not.toMatch(/A character the font does not cover, such as Chinese, prints as a question mark/);
  });

  it('says the contact sheet prints bold CJK in a bold font fetched on use, with the stroke as its fallback (#253)', () => {
    expect(guide).toContain('Chinese, Japanese and Korean text there prints in a bold font, which Caotang fetches only for such a sheet');
    expect(guide).toContain('if it cannot be fetched, that text and black-and-white emoji there are bold by thickening their strokes.');
    expect(guide).not.toMatch(/Chinese, Japanese and Korean text and black-and-white emoji there are bold by thickening their strokes/);
    const render = read('packages/exporter/src/render-contact-sheet.ts');
    expect(render).toContain('const load = cjkLoaderFor(input.loadBoldFallbackFont, boldFontNeeds());');
    expect(render).toContain("boldFallbackError = 'this compile has no bold fallback font';");
    expect(render).toContain("boldFallback = new CjkEmbedding(lib, pdf, face, 'bold');");
    // The app fetches the Bold through a dynamic `?url` import inside its loader, so the first load is unchanged.
    const fonts = read('apps/desktop/src/app/fallback-fonts.ts');
    expect(fonts).toContain("fontAt(() => import('@caotang/font-noto-cjk/NotoSansMonoCJKsc-Bold.woff?url'))");
    expect(fonts).toContain("fontAt(() => import('@caotang/font-noto-cjk/NotoSansMonoCJKsc-Bold-common.woff?url'))");
    expect(read('apps/desktop/src/app/lazy-exporter.ts')).toContain('loadBoldFallbackFont: loadCjkBoldFontOverHttp,');
    // The docs no longer say the Bold is not built.
    expect(read('docs/architecture/storyboard.md')).not.toMatch(/real Bold weight of Noto Sans Mono CJK SC is not built/);
    expect(read('packages/pdf-fonts/src/embolden.ts')).not.toMatch(/it is not built/);
    expect(readFolded('decisions')).not.toContain('the 16 MB CJK font');
  });

  it('states the screenplay PDF’s margins, page numbering and recipe controls as the layout and the dialog have them', () => {
    const pdfSection = guide.slice(guide.indexOf('### The screenplay PDF'), guide.indexOf('## Writing dialogue'));
    const paginate = read('packages/screenplay/src/paginate.ts');
    const layout = read('packages/screenplay/src/paginate/model.ts');
    const titlePage = read('packages/screenplay/src/paginate/title-page.ts');
    // US Letter at 72 points an inch: 1.5 inches is 108 points, 1 inch is 72. A4 is 210 by 297 mm.
    expect(pdfSection).toContain('sets the script on US Letter or A4 pages');
    expect(layout).toContain('pageWidth: 612,');
    expect(layout).toContain('pageHeight: 792,');
    expect(layout).toContain('A4: Object.freeze({ pageWidth: 595.28, pageHeight: 841.89, marginRight: 55.28, marginBottom: 121.89 })');
    expect(pdfSection).toContain('The margins are 1.5 inches on the left and 1 inch on the other three sides on Letter.');
    for (const margin of ['marginLeft: 108,', 'marginRight: 72,', 'marginTop: 72,', 'marginBottom: 72,']) expect(layout).toContain(margin);
    // The paper and the face are controls of the dialog, in the words the guide uses, and Letter and Courier Prime are what it preselects.
    expect(pdfSection).toContain('**Paper size** is US Letter unless you choose A4 in the recipe.');
    expect(pdfSection).toContain('A4 is taller, and the extra height is white space at the foot of the page.');
    expect(pdfSection).toContain('**Font** is Courier Prime at 12 point unless you choose another in the recipe: **Cousine (like Courier New)**, or **Courier (the reader\u2019s own)**.');
    const dialogSource = read('apps/desktop/src/components/export/recipe-settings.tsx');
    const dialogOptions = read('apps/desktop/src/components/export/recipe-options.ts');
    expect(dialogSource).toContain('<span className="export-option-label"><Trans>Paper size</Trans></span>');
    expect(dialogSource).toContain('<span className="export-option-label"><Trans>Font</Trans></span>');
    expect(dialogSource).toContain("value={shown.pageSize ?? 'Letter'}");
    expect(dialogSource).toContain("value={shown.scriptFont ?? 'courier-prime'}");
    expect(dialogOptions).toContain("get 'courier-prime'() {");
    expect(dialogOptions).toContain('get courier() {');
    expect(dialogOptions).toContain('get cousine() {');
    expect(read('packages/exporter/src/media/screenplay.ts')).toContain('...(request.scriptFont === undefined ? {} : { scriptFont: request.scriptFont }),');
    expect(pdfSection).toContain('Script pages count from 1. The number is printed at the top right from page 2.');
    expect(paginate).toContain('const all = number >= 2 ? [...lines, pageNumberLine(number)] : [...lines];');
    expect(titlePage).toContain('x: LAYOUT.textRight - text.length * LAYOUT.charWidth,');
    expect(titlePage).toContain('y: LAYOUT.pageNumberY,');
    expect(layout).toContain('pageNumberY: 46,');
    // The recipe controls, in the words the export dialog shows.
    const dialog = read('apps/desktop/src/components/export/recipe-settings.tsx');
    expect(pdfSection).toContain('**Scene numbers** can be printed in the left margin, the right margin or both. They are off unless you choose them.');
    expect(dialog).toContain('<span className="export-option-label"><Trans>Scene numbers</Trans></span>');
    expect(read('packages/screenplay/src/paginate.ts')).toContain("opts.sceneNumbers ?? 'off'");
    expect(dialogOptions).toContain("sceneNumbers: recipe?.options?.sceneNumbers ?? 'off',");
    expect(read('packages/exporter/src/media/screenplay.ts')).toContain("sceneNumbers: request.sceneNumbers ?? 'off',");
    expect(dialogOptions).toContain('return t`Left margin`;');
    expect(dialogOptions).toContain('return t`Right margin`;');
    expect(dialogOptions).toContain('return t`Both margins`;');
    expect(dialogOptions).toContain("...(shown.sceneNumbers === 'off' ? {} : { sceneNumbers: shown.sceneNumbers }),");
    expect(pdfSection).toContain('You can turn this off in the recipe: clear **(MORE) and (CONT’D) where a speech crosses a page**.');
    expect(dialog).toContain('<span className="export-option-label"><Trans>(MORE) and (CONT’D) where a speech crosses a page</Trans></span>');
  });

  it('says the screenplay PDF prints emoji in Noto Emoji, two columns each, whole, loaded only when needed', () => {
    const pdfSection = guide.slice(guide.indexOf('### The screenplay PDF'), guide.indexOf('## Writing dialogue'));
    expect(pdfSection).toContain('Emoji print in Noto Emoji, a black-and-white emoji font.');
    expect(pdfSection).toContain('An emoji takes the width of two Courier letters, however it is built');
    expect(pdfSection).toContain('it is never split across lines');
    expect(pdfSection).toContain('so 👍🏽 prints as 👍, but text you copy out of the PDF keeps the emoji you typed');
    expect(pdfSection).toContain('turn on **Colour emoji** in the recipe');
    expect(pdfSection).toContain('It is off unless you turn it on, because scripts are usually printed and photocopied in black and white, and colour is the only way to get a skin tone.');
    expect(pdfSection).not.toContain('The font has no colours and no skin tones');
    expect(pdfSection).toContain('A script with no emoji does not load this font.');
    expect(pdfSection).toContain('A character no font has prints as a question mark, and the compile log names it.');
    expect(pdfSection).not.toMatch(/such as an emoji, prints as a question mark/);
    const render = read('packages/screenplay/src/render-pdf.ts');
    expect(render).toContain('if (layout.emojiCharacters.length === 0 || load === undefined) return undefined;');
    expect(render).toContain("await import('./emoji-font.js')");
    expect(read('packages/screenplay/src/width.ts')).toContain('if ((unit.length > 1 || unit.charCodeAt(0) >= 0x231a) && isEmojiCluster(unit)) return 2;');
    expect(read('packages/screenplay/src/emoji-font.ts')).toContain("NOTO_EMOJI_POSTSCRIPT_NAME = 'NotoEmoji-Regular'");
    expect(read('packages/screenplay/src/emoji-font.ts')).toContain('font.layout(text)');
    expect(changelog).not.toMatch(/A character neither font covers, such as an emoji, prints as a question mark/);
  });

  it('says how the engine target and the locale change the dialogue exports, in the names the compile writes', () => {
    expect(guide).toContain("A container set to **Yarn string table (CSV)** goes into a Yarn Spinner strings file, `<name> (dialogue, Yarn).csv`, with Yarn's columns and `line:` ids.");
    expect(guide).toContain('A container with no locale uses the project\'s language. A container with its own locale puts it in the Ink story\'s file name, such as `Tavern.de.ink.json`.');
    expect(read('apps/desktop/src/components/InspectorDialogue.tsx')).toMatch(/get 'yarn-csv'\(\) \{\s*return t`Yarn string table \(CSV\)`;/);
    const media = read('packages/exporter/src/media/dialogue.ts');
    expect(media).toContain('textFile(request, `${request.base} (dialogue, Yarn).csv`');
    expect(media).toContain('`${fileStem(title)}.${locale}.ink.json`');
    expect(media).toContain('{ includeLocale: true }');
    expect(read('packages/dialogue/src/table.ts')).toContain("export const YARN_COLUMNS = ['language', 'id', 'text', 'file', 'node', 'lineNumber', 'lock', 'comment'] as const;");
  });

  it('says the Yarn strings file fills lock with the first 8 hex characters of the SHA-256 of the text, and what the file is for', () => {
    expect(guide).toContain("Its `lock` column holds the first 8 hex characters of the SHA-256 of the line's `text` cell, the hash Yarn Spinner for Unity writes");
    expect(guide).toContain("It is a localisation file for a Yarn project whose lines carry Caotang's `#line:` ids, not the base-language strings Yarn generates from its own scripts.");
    expect(guide).not.toContain('Its `lock` column is empty.');
    expect(changelog).toContain("The `lock` column is filled. It holds the first 8 hex characters of the SHA-256 of the row's `text` cell as written before the spreadsheet guard");
    expect(changelog).not.toContain('leaves its `lock` column empty');
    const table = read('packages/dialogue/src/table.ts');
    expect(table).toContain('sha256Hex(text).slice(0, 8),');
    expect(table).not.toContain('leaves it empty');
    expect(read('docs/architecture/dialogue-narrative.md')).not.toContain('`lock` = empty');
  });

  it('says which leading characters get the Yarn guard apostrophe, that it is written into the cell, and that Yarn Spinner was not checked', () => {
    const claim =
      "In the Yarn strings file, a line or choice whose text cell starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets an apostrophe in front, as in every CSV export, so a spreadsheet does not run it as a formula.";
    expect(guide).toContain(claim);
    expect(guide).toContain("A spoken line's cell starts with the speaker's name when it has one.");
    expect(guide).toContain('The language, file and comment cells get the same guard.');
    expect(changelog).toContain("A spoken line's `text` cell starts with the speaker's name when it has one.");
    expect(guide).toContain("The apostrophe is written into the cell itself, so a tool that reads the file gets it with the line; Caotang has not checked how Yarn Spinner shows it.");
    expect(changelog).toContain('how Yarn Spinner shows it has not been checked.');
    // The trigger list in the guide is the guard's own list, and the Yarn writer applies that guard to its cells.
    expect(read('packages/storyboard/src/render-csv.ts')).toContain("const FORMULA_TRIGGERS: readonly string[] = ['=', '+', '-', '@', '\\t', '\\r'];");
    expect(read('packages/exporter/src/media/dialogue.ts')).toContain('return toYarnCsv(rows, { fileOf: titleOf, cell: guardFormula });');
    const table = read('packages/dialogue/src/table.ts');
    expect(table).toContain('cell(row.locale),');
    expect(table).toContain('cell(text),');
    expect(table).toContain('cell(fileOf(row.container)),');
    expect(table).toContain('cell(row.context),');
  });

  it('names the Source tab’s element menu, its key and its entries in the words the view shows', () => {
    const view = read('apps/desktop/src/media/ScreenplayView.tsx');
    const menu = read('apps/desktop/src/media/element-menu.ts');
    // The button's visible word, and the chord the view opens the menu on.
    expect(view).toMatch(/<Trans>Element<\/Trans>\s*<\/button>/);
    // The key is read as the app's chords read it: the printed letter, or the physical key on a non-Latin layout.
    expect(menu).toMatch(/chordKey\(event\.key, event\.code \?\? ''\) === 'e'/);
    // The chord the menu accepts: Ctrl+E, or Cmd+E on a Mac — both modifiers are read from the event.
    expect(menu).toMatch(/event\.ctrlKey\s*\|\|\s*event\.metaKey/);
    const screenplay = guide.slice(guide.indexOf('## Writing a screenplay'), guide.indexOf('## Writing dialogue'));
    expect(screenplay).toContain('**Element**, above the text, or Ctrl+E (Cmd+E on a Mac), opens the element menu for the line the caret is on.');
    // Each entry the guide names is a label of the menu, and the guide names every one, in the menu's order.
    const labels = [...menu.matchAll(/^ {2}get [a-z_]+\(\) \{\n {4}return t`([^`]+)`;/gm)].map((match) => match[1] ?? '');
    expect(labels).toHaveLength(9);
    expect(screenplay).toContain(`It lists ${labels.slice(0, -1).map((label) => `**${label}**`).join(', ')} and **${labels.at(-1)}**,`);
    // The keyboard table's one Mac note covers every Ctrl row, because the keymap's command() reads Ctrl or Cmd
    // for all of them; no row may single itself out as the only shortcut with a Mac equivalent.
    const keyboard = guide.slice(guide.indexOf('## Keyboard'));
    expect(keyboard).toContain('On a Mac, Cmd takes the place of Ctrl.');
    expect(read('apps/desktop/src/app/keymap/resolve.ts')).toMatch(/return facts\.ctrl \|\| facts\.meta;/);
    expect(keyboard).toMatch(/\| Ctrl\+E \| On a screenplay's Source tab, open the element menu for the caret's line\. \|/);
    expect(keyboard).not.toContain('Cmd+E');
    // The screenplay chords are the rows that name their Mac spelling, because Cmd+Shift+digit is not free on a Mac.
    expect(keyboard).toContain('The screenplay chords are the one exception: the element, section and synopsis chords use Cmd+Alt');
    expect(keyboard).toContain('| Ctrl+Shift+1 to 9 (Cmd+Alt+1 to 9 on a Mac) |');
    expect(screenplay).toContain('**Ctrl+Shift+1** to **9** (**Cmd+Alt+1** to **9** on a Mac)');
    // The route chords: the guide's letters are the ones element-menu.ts binds, in the same family.
    expect(keyboard).toContain('| Ctrl+Shift+S (Cmd+Alt+S on a Mac) |');
    expect(keyboard).toContain('| Ctrl+Shift+Y (Cmd+Alt+Y on a Mac) |');
    expect(screenplay).toContain('**Ctrl+Shift+S** (**Cmd+Alt+S** on a Mac)');
    expect(screenplay).toContain('**Ctrl+Shift+Y** (**Cmd+Alt+Y** on a Mac)');
    expect(menu).toContain("const ROUTE_KEY: Readonly<Record<SourceRoute, string>> = { section: 's', synopsis: 'y' };");
    expect(menu).toContain("other: { ctrl: true, meta: false, alt: false, shift: true, label: 'Ctrl+Shift'");
    expect(menu).toContain("mac: { ctrl: false, meta: true, alt: true, shift: false, label: 'Cmd+Alt'");
  });

  it('says shortcuts follow the printed letter, the physical key on a non-Latin layout, and never take AltGr, as the keymap reads them', () => {
    const keymap = read('apps/desktop/src/app/keymap/resolve.ts');
    // key first; only one character outside ASCII falls back to the physical KeyX or DigitN.
    expect(keymap).toMatch(/if \(key\.charCodeAt\(0\) < 0x80\) return key\.toLowerCase\(\);/);
    expect(keymap).toMatch(/\/\^\(\?:Key\(\[A-Z\]\)\|Digit\(\[0-9\]\)\)\$\/\.exec\(code\)/);
    // AltGr never makes a chord: any key pressed with AltGraph is the character it types.
    expect(keymap).toMatch(/if \(facts\.altGraph\) return null;/);
    const keyboard = guide.slice(guide.indexOf('## Keyboard'));
    expect(keyboard).toContain('The letter in a shortcut is the letter printed on the key, so on a German or French keyboard Ctrl+Z is the key labelled Z.');
    expect(keyboard).toContain('a shortcut uses the key where that letter sits on an English keyboard');
    expect(keyboard).toContain('AltGr is never taken for Ctrl+Alt, so it always types its character');
  });

  it('names the agent panel’s Stop, queue and note controls, and their keys, as the panel and the keymap have them', () => {
    const keymap = read('apps/desktop/src/app/keymap/labels.ts');
    expect(keymap).toContain("'agent-send': [[], { named: 'enter' }]");
    expect(keymap).toContain("'agent-steer': [['ctrl'], { named: 'enter' }]");
    expect(keymap).toContain("'agent-stop': [[], { named: 'escape' }]");
    expect(guide).toContain('**Enter** queues what you type as the next turn, and **Ctrl+Enter** (Cmd+Enter on a Mac) sends it to the turn that is running as a note');
    expect(guide).toContain('**Stop**, in the header while a turn runs, ends the turn; so does **Esc** with the Intent box empty. With text in the box, Esc leaves the turn alone.');
    expect(guide).toContain('| Esc | Close a menu or a dialog. A menu returns focus to the control that opened it. In the agent panel, with the Intent box empty, stop the running turn. |');
    expect(guide).toContain("| Enter, in the agent's Intent box | Send the message, or queue it as the next turn while the agent works. |");
    expect(guide).toContain("| Ctrl+Enter, in the agent's Intent box | Send the message to the running turn as a note. |");
    // The controls the guide names are the buttons and headings the panel shows.
    const panel = read('apps/desktop/src/components/agent/panel-header.tsx');
    const queue = read('apps/desktop/src/components/AgentQueue.tsx');
    expect(panel).toContain('{snapshot.stopping ? t`Stopping…` : t`Stop`}');
    for (const label of ['Send with Cancel', 'Queue as next turn', 'Run the queue', 'Steer now', 'Queued messages']) {
      expect(queue).toContain(label);
      expect(guide).toContain(`**${label}**`);
    }
    // The queue's pause sentence is the controller's, and the guide names the choice it offers.
    expect(read('apps/desktop/src/app/agent-turns.ts')).toContain('t`The last turn stopped on a question. Answer it or choose Run the queue.`');
    expect(guide).toContain('answer the question or choose **Run the queue**');
    expect(changelog).toContain('**Stop** (or **Esc**, with the Intent box empty) ends a running turn');
  });

  it('says in the guide what the panel says when an interrupted run’s log cannot be read', () => {
    const controller = read('apps/desktop/src/app/agent-run-history.ts');
    expect(controller).toContain('Interrupted agent runs could not be checked: ');
    expect(controller).toContain('The run was not resumed. Try again, or discard the log.');
    expect(controller).toContain('so the run was not resumed. You can discard the log.');
    expect(guide).toContain('the panel says once that interrupted runs could not be checked and shows no card');
    expect(guide).toContain('the run is not resumed and the panel says so: try again, or choose **Discard log**');
  });

  it('names the Agent setting in the words the section shows, and says it is off by default', () => {
    const section = read('apps/desktop/src/components/settings/sections.ts');
    // The English name is still in the source, as the message the section's button renders.
    expect(section).toContain("{ id: 'agent', label: msg`Agent` }");
    expect(read('apps/desktop/src/components/settings/agent-section.tsx')).toContain('<span>Load every tool on every request</span>');
    expect(read('apps/desktop/src/app/settings/model.ts')).toContain("DEFAULT_AGENT_SETTINGS: AgentSettings = Object.freeze({ loadEveryTool: false, defaultMode: 'ask'");
    expect(guide).toContain('**Settings › Agent** has **Load every tool on every request** for a model that searches poorly. It is off by default, and it makes every request longer.');
    expect(guide).toContain('- **Agent.** **Load every tool on every request**, off by default.');
    expect(guide).toContain('It has ten sections: Providers, Context, Agent, Macros, Hooks, Writing, Coherence, MCP & tools, Appearance and Data.');
    expect(changelog).toContain('**Settings › Agent** has **Load every tool on every request**, off by default');
  });

  it('names the Interface setting and its default in the words Settings shows', () => {
    const section = read('apps/desktop/src/components/settings/appearance-section.tsx');
    expect(section).toContain('<legend>{t`Interface`}</legend>');
    expect(section).toContain("onChange={() => chooseShell('classic')} /> <Trans>Classic</Trans>");
    expect(section).toContain("onChange={() => chooseShell('modern')} />{' '}\n          {t`Modern`}");
    expect(section).not.toContain('Modern (Preview)');
    expect(section).toContain('New writers start in Modern; if you used Caotang before, it stays Classic until you choose.');
    // The parity gate is gone (#313): a fresh profile resolves to Modern, and any sign of earlier use to Classic.
    const resolver = read('apps/desktop/src/app/interface.ts');
    expect(resolver).not.toContain('MODERN_DEFAULT_FOR_NEW_USERS');
    expect(resolver).toContain("return facts.projects || facts.settingsRecord ? 'classic' : 'modern';");
    expect(guide).toContain('**Interface**: **Classic** or **Modern** (see [The Modern interface](#the-modern-interface)).');
    expect(guide).toContain('A new writer starts in Modern, and anyone who used Caotang in this browser before stays on Classic until they choose.');
    expect(guide).toContain('## The Modern interface');
    expect(guide).not.toContain('Modern (Preview)');
    expect(changelog).toContain('**The Modern interface, and it is where new writers start.** **Settings › Appearance › Interface**');
    expect(changelog).toContain('A new writer starts in Modern; anyone who used Caotang in this browser before');
    expect(changelog).not.toContain('Modern (Preview)');
  });

  it('describes Modern in the words its controls show', () => {
    const start = guide.indexOf('## The Modern interface');
    const modern = guide.slice(start, guide.indexOf('\n## ', start + 1));
    for (const words of ['**⋯**', '**Write**', '**Board**', '**Codex**', '**Ask**', '**Search**', '**Timeline**', '**Pictures**', '**+ New**', '**Binder**', '**Findings**', '**Agent**', '**Views**', '**Keep open**', '**Goals and sprint**', '**Show in Findings**', '**Leave focus mode**', '**Use the Classic interface**', '**Switch to the Classic interface**', 'Ctrl+K', 'Ctrl+J', 'Ctrl+Shift+N', 'Ctrl+Shift+F', 'Ctrl+Alt+F', '960 px']) {
      expect(modern, words).toContain(words);
    }
    const shell = read('apps/desktop/src/components/shell/modern/top-ornament.tsx') + read('apps/desktop/src/app/palette-model.ts') + read('apps/desktop/src/app/palette-model/items.ts');
    for (const label of ['Use the Classic interface', 'Switch to the Classic interface']) expect(shell, label).toContain(label);
    expect(read('apps/desktop/src/components/shell/modern/scene-findings.tsx')).toContain('Show in Findings');
    expect(read('apps/desktop/src/components/shell/modern/focus-mode.tsx')).toContain('Leave focus mode');
  });

  it('names the permission modes and their controls in the words the panel and Settings show', () => {
    const panel = read('apps/desktop/src/components/agent/panel-header.tsx');
    const summary = read('apps/desktop/src/components/agent/turn-summary.tsx');
    const settings = read('apps/desktop/src/components/AgentModeSettings.tsx');
    const modes = read('packages/harness/src/agent/mode.ts');
    expect(panel).toContain('<legend><Trans>Mode</Trans></legend>');
    expect(summary).toContain('Switch to Ask and run this plan');
    expect(summary).toContain('t`Plan, not run`');
    expect(read('apps/desktop/src/components/agent/turn-block.tsx')).toContain('Auto-approved');
    expect(settings).toContain('<span>Turn Auto mode off</span>');
    for (const label of ["'plan-only': 'Plan only'", "ask: 'Ask'", "'accept-edits': 'Accept edits'", "auto: 'Auto'"]) expect(modes).toContain(label);
    for (const text of ['**Mode**', '**Plan only**', '**Ask**', '**Accept edits**', '**Auto**', '**Switch to Ask and run this plan**', '**Auto-approved**', '**Turn Auto mode off**', '**Permission mode**']) {
      expect(guide).toContain(text);
    }
    expect(guide).toContain('it is never saved in a project');
    expect(changelog).toContain('**Permission modes.** The agent panel has a **Mode** control');
    // The decision that superseded "no auto-approve mode" is recorded, and the sentence it replaced is gone.
    const decisions = readFolded('decisions');
    expect(decisions).toContain('The agent has four permission modes: Plan only, Ask (the default), Accept edits and Auto');
    expect(decisions).not.toContain('No classifier or auto-approve mode');
    expect(read('docs/architecture/agent-harness.md')).not.toContain('Explicitly **rejected for v0.1**: a classifier/auto-approve mode');
  });

  it('says both PDFs print a Han character in the forms of the project language, from the language tags han-locale.ts maps', () => {
    const pdfSection = guide.slice(guide.indexOf('### The screenplay PDF'), guide.indexOf('## Writing dialogue'));
    expect(pdfSection).toContain("A Han character takes the form of the project's language");
    expect(pdfSection).toContain('Japanese for `ja`, Korean for `ko`, Traditional Chinese for `zh-Hant`, `zh-TW` and `zh-MO`, Hong Kong for `zh-HK`');
    expect(guide).toContain("A Han character takes the form of the project's language, as it does in the screenplay PDF");
    expect(guide).not.toContain('Han characters take their Simplified Chinese forms');
    const tags = read('packages/pdf-fonts/src/han-locale.ts');
    for (const tag of ["'JAN '", "'KOR '", "'ZHT '", "'ZHH '"]) expect(tags).toContain(tag);
    expect(read('packages/screenplay/src/render-pdf.ts')).toContain('hanLocaleTag(language)');
    expect(read('packages/exporter/src/cjk-font.ts')).toContain('hanLocaleTag(language)');
  });

  it('lists exactly the slash commands the harness has, in its order, in the guide’s Commands table, the spec and the changelog', () => {
    // The names come from the closed set the composer resolves (commands/slash.ts), so a renamed or added command fails here until the guide says so.
    const agentSection = guide.slice(guide.indexOf('## The agent'), guide.indexOf('## Skills'));
    const rows = agentSection.split('\n').filter((line) => line.startsWith('| `/'));
    const named = rows.map((line) => (/^\| `\/([a-z]+)/.exec(line) ?? [])[1]);
    expect(named).toEqual([...BUILTIN_COMMAND_NAMES]);
    expect(agentSection).toContain('**Commands.** Type `/` at the start of the Intent box');
    expect(agentSection).toContain('**no command skips a card, a rule or the mode.**');
    const spec = read('docs/architecture/agent-harness.md');
    const quoted = BUILTIN_COMMAND_NAMES.map((name) => `\`/${name}\``);
    expect(spec).toContain(`${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)} (\`BUILTIN_COMMAND_NAMES\`)`);
    for (const name of BUILTIN_COMMAND_NAMES) {
      expect(spec).toContain(`\`/${name}\``);
      expect(changelog.slice(changelog.indexOf('**Slash commands in the agent panel.**'), changelog.indexOf('**Agent instructions and memory.**'))).toContain(`\`/${name}\``);
    }
    // The words the guide names are the words the panel shows.
    expect(read('apps/desktop/src/components/CommandComposer.tsx')).toContain('aria-label={t`Commands`}');
    expect(read('apps/desktop/src/components/AgentPanel.tsx')).toContain('Dismiss');
    expect(readFolded('decisions')).toContain('Slash commands in the agent panel are a closed set of built-ins');
  });

  it('names the Macros panel and Save as macro in the words the app shows, with the limits the bus enforces', () => {
    // MacrosPanel.tsx and SaveAsMacro.tsx are the words the guide names; the limits are the bus's own constants, and the agent's part is the registry's.
    const panel = read('apps/desktop/src/components/MacrosPanel.tsx');
    for (const label of ['Run…', 'Show the card', 'Edit', 'Delete', 'This project has no macros yet.']) expect(panel).toContain(label);
    expect(read('apps/desktop/src/components/SaveAsMacro.tsx')).toContain('Save as macro…');
    expect(read('apps/desktop/src/components/settings/sections.ts')).toContain('{ id: \'macros\', label: msg`Macros` }');
    const section = guide.slice(guide.indexOf('## Macros'), guide.indexOf('## Export'));
    for (const label of ['**Save as macro…**', '**Run…**', '**Show the card**', '**Edit**', '**Delete**']) expect(section).toContain(label);
    expect(section).toContain(`A macro can hold at most ${MACRO_STEPS_MAX} steps, a project at most ${MACROS_MAX} macros, and a description at most ${MACRO_DESCRIPTION_MAX} characters`);
    expect(section).toContain(`the turn is named \`/macro-\` and the macro's short name`);
    expect(macroCommandName('revise')).toBe('macro-revise');
    // Only the writer saves or deletes one, and the agent has no command for it.
    expect(COMMAND_REGISTRY['macro.save'].descriptor.agentRisk).toBe('never');
    expect(COMMAND_REGISTRY['macro.delete'].descriptor.agentRisk).toBe('never');
    expect(section).toContain('The agent cannot save, edit or delete a macro, and it never sees one you have not approved.');
    // The review gesture and its button are the panel's own words.
    expect(section).toContain('**Review macro…**');
    expect(section).toContain('**Approve for the agent**');
    expect(panel).toContain('Review macro…');
    expect(panel).toContain('Approve for the agent');
    expect(panel).toContain('The agent cannot see this macro yet.');
    expect(section).toContain('sharing the project shares no trust');
    // A mode never approves a card it would not approve for any plan, and the run is one turn.
    expect(section).toContain('a mode approves only the cards it approves for any plan');
    expect(read('apps/desktop/src/app/agent-commands.ts')).toContain('forcePlan: checked.value.risk !== \'read\'');
    expect(changelog).toContain('**Macros.** Under a plan you approved, **Save as macro…**');
    expect(readFolded('decisions')).toContain('Macros are writer-authored, parameterised plan templates');
  });

  it('describes hooks as the app and the bus treat them: the file shape, the events, the limits and who may change one', () => {
    const section = guide.slice(guide.indexOf('## Hooks'), guide.indexOf('## Export'));
    // The example in the guide is a hook the bus and the loader accept, with the id a stored hook must have.
    const json = /```json\n([\s\S]*?)\n```/.exec(section)?.[1];
    expect(json).toBeDefined();
    const parsed = JSON.parse(`{${json}}`) as { agent: { hooks: unknown[] } };
    expect(parsed.agent.hooks).toHaveLength(1);
    expect(readHook(parsed.agent.hooks[0], true).ok).toBe(true);
    // Each check the guide shows is one the bus reads.
    const base = { id: 'h_7K2QX9M4A1', name: 'A hook', event: 'tool.before', enabled: true };
    const checks = [
      { kind: 'pattern', patterns: [{ match: 'suddenly', message: 'Show it.' }] },
      { kind: 'status', allowed: ['Final'] },
      { kind: 'words', min: 200, max: 900 },
      { kind: 'coherence', checks: ['codex.alias-collisions'] },
    ];
    for (const check of checks) expect(readHook({ ...base, handler: { kind: 'check', check } }, true).ok).toBe(true);
    for (const shape of ['{ "kind": "status", "allowed": ["Final"] }', '{ "kind": "words", "min": 200, "max": 900 }', '{ "kind": "coherence", "checks": ["codex.alias-collisions"] }']) {
      expect(section).toContain(shape);
    }
    // A program or a model handler is not a project-file hook, as the guide says.
    expect(readHook({ ...base, handler: { kind: 'command', command: 'x' } }, true).ok).toBe(false);
    // The events the guide names are the ones this build runs, and the limits are the bus's own.
    expect([...HOOK_EVENTS_RUN]).toEqual(['tool.before', 'tool.after', 'export.before', 'export.after', 'project.save', 'turn.submit', 'turn.end', 'provider.before']);
    for (const event of HOOK_EVENTS_RUN) expect(section).toContain(`\`${event}\``);
    expect(section).toContain(`A project holds at most ${HOOKS_MAX} hooks, a check at most ${HOOK_PATTERNS_MAX} patterns, and a pattern or a message at most ${HOOK_TEXT_MAX} characters.`);
    // Only the writer changes a hook: the agent has no command for it.
    expect(COMMAND_REGISTRY['hook.save'].descriptor.agentRisk).toBe('never');
    expect(COMMAND_REGISTRY['hook.delete'].descriptor.agentRisk).toBe('never');
    expect(section).toContain('The agent cannot add, change, turn off or remove a hook');
    // The refusal the card shows, and the three places the guide and the README point a writer to.
    expect(read('packages/harness/src/hooks.ts')).toContain('stopped ${tool}: ${run.decision.reason}');
    expect(guide).toContain('- **Hooks.** A hook is a check you write for the agent');
    expect(section).toContain('Settings › Hooks lists the open project');
    expect(section).toContain('never stops a save');
    expect(section).toContain('Compile anyway');
    expect(read('README.md')).toContain('- **Hooks.** Write a check the agent is held to');
    expect(readFolded('decisions')).toMatch(/hooks/i);
  });

  it('says the AI tool’s codex import is capped at 20 and the app’s own is one step without that cap, whose table window is built', () => {
    // The agent's tool keeps its cap (codex-batch.ts, which codex-import.ts reads), and the writer's batch command is the app's alone (codex.md §7.1).
    expect(read('packages/harness/src/tools/codex-batch.ts')).toContain('export const CODEX_ENTRIES_MAX = 20;');
    expect(read('packages/harness/src/tools/codex-import.ts')).toContain('{ minItems: 1, maxItems: CODEX_ENTRIES_MAX }');
    expect(COMMAND_REGISTRY['codex.importBatch'].descriptor.agentRisk).toBe('never');
    expect(COMMAND_REGISTRY['codex.importBatch'].descriptor.undo).toBe('compensable');
    expect(codexImportCommands.CODEX_IMPORT_BATCH_MAX).toBe(5000);
    expect(guide).toContain('The limit of 20 is this tool\'s: an import you run in Caotang itself is one step with no such limit');
    const notYet = guide.slice(guide.indexOf('## What is not in this build yet'));
    expect(notYet).toContain('- **Importing codex entries in the app.**');
    expect(notYet).toContain('A wiki export or another writing app is not built yet');
    expect(changelog).toContain(`adds up to ${codexImportCommands.CODEX_IMPORT_BATCH_MAX.toLocaleString('en-GB')} codex entries`);
    expect(read('docs/architecture/codex.md')).toContain('### 7.1 The writer\'s batch import (`codex.importBatch`)');
  });
});

describe('the import preview (#267)', () => {
  it('says one Undo takes the whole import back, that the Twee, plain-text, RTF, RTFD and captions imports open it, and that its commit is the writer’s alone', () => {
    // The commit is one writer-only, compensable command (import-preview.md §5); the Twee import and the manuscript imports open the shared dialog.
    expect(COMMAND_REGISTRY['binder.importTree'].descriptor.agentRisk).toBe('never');
    expect(COMMAND_REGISTRY['binder.importTree'].descriptor.undo).toBe('compensable');
    expect(read('apps/desktop/src/components/ScriptImport.tsx')).toContain('tweePreviewSource(');
    expect(guide).toContain('- **The import preview.** An import that brings in a whole book shows it first as a proposed binder beside its text');
    expect(guide).toContain('one **Undo** takes all of it back, pictures and codex entries included');
    expect(guide).toContain('**Import Twee**, **Import Inklewriter**, **Import Highland**, **Import plain text…**, **Import RTF…**, **Import RTFD…**, **Import captions…**, **Import spreadsheet…**, **Import Plottr…**, **Import yWriter…**, **Import novelWriter zip…**, **Import Scapple…**, **Import novelWriter folder…**, **Import NovelCrafter zip…**, **Import NovelCrafter folder…**, **Import Word…**, **Import OpenDocument…**, **Import HTML…**, **Import EPUB…**, **Import AO3…**, **Import Kanka…**, **Import Obsidian vault…**, **Import Obsidian zip…** and **Import Scrivener project…** open it.');
    expect(guide).toContain('- **Import Obsidian vault…** reads an Obsidian vault folder');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('- **Obsidian-Vault importieren…** liest einen Obsidian-Vault-Ordner');
    expect(guide).toContain('- **Import yWriter…** reads a yWriter 7 `.yw7` project');
    expect(guide).toContain('Caotang does not have a compile exclusion');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('- **yWriter importieren…** liest ein yWriter-7-`.yw7`-Projekt');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('Caotang kennt keinen Ausschluss aus der Kompilierung');
    expect(guide).toContain('- **Import NovelCrafter zip…** reads a NovelCrafter export zip');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('- **NovelCrafter-Zip importieren…** liest eine NovelCrafter-Export-Zip');
    expect(guide).toContain('- **Import Scapple…** reads a Scapple `.scap` board');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('- **Scapple importieren…** liest eine Scapple-`.scap`-Tafel');
    expect(guide).toContain('**Import Inklewriter** reads an Inklewriter story export');
    expect(read('apps/desktop/src/components/ScriptImport.tsx')).toContain('inklewriterPreviewSource');
    expect(guide).toContain('**Import RTFD…** an `.rtfd` package');
    expect(guide).toContain('- **Import Highland** reads a Highland 2 / Pro script (`.highland`)');
    expect(guide).toContain('any other file the package carries (your own notes, a style sheet, a second script file), and an empty file in its assets folder');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('jede weitere Datei im Paket (Ihre eigenen Notizen, ein Stylesheet, eine zweite Skriptdatei) und eine leere Datei im Asset-Ordner');
    expect(read('docs/architecture/screenplay.md')).toContain('named by path, twenty at a time with a count of the rest');
    expect(guide).toContain('a picture the script names but the file does not carry keeps the words beside it and is listed');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('behält die Wörter daneben und wird aufgelistet');
    expect(read('docs/architecture/screenplay.md')).toContain('an `import:` ref that resolves to nothing is never written into a screenplay');
    expect(guide).toContain('an option leaves them out, and then their references leave the text too, keeping the words beside them');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('und dann verschwinden auch ihre Verweise aus dem Text');
    expect(read('docs/architecture/screenplay.md')).toContain('never its archive path');
    expect(read('apps/desktop/src/components/ScriptImport.tsx')).toContain("await import('../import-preview/highland-source.js')");
    expect(guide).toContain('**Import HTML…** reads a saved HTML page');
    // One bullet per import, in both guides and the changelog: a merge that keeps both sides leaves three of them behind.
    const bullets = (text: string, prefix: string): number => text.split('\n').filter((line) => line.startsWith(prefix)).length;
    expect(bullets(guide, '- **Import HTML')).toBe(1);
    expect(bullets(read('docs/i18n/de/USER-GUIDE.md'), '- **HTML importieren')).toBe(1);
    expect(bullets(readFolded('changelog'), '- **Import HTML.**')).toBe(1);
    expect(guide).toContain('No import fetches anything from the internet today.');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('Kein Import holt heute etwas aus dem Internet.');
    expect(guide).toContain('this import has no download switch and makes no request at all');
    expect(guide).toContain('a picture the file names but does not carry keeps the words beside it and is listed');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('dieser Import hat keinen Download-Schalter');
    expect(read('docs/architecture/import-html.md')).toContain('A ref with no bytes behind it is never written into');
    expect(guide).toContain('in the background, so a long file does not hold the page while it is read');
    const manuscript = read('apps/desktop/src/components/manuscript-import-open.ts');
    expect(manuscript).toContain("await import('../import-preview/text-source.js')");
    expect(manuscript).toContain("await import('../import-preview/rtf-source.js')");
    expect(manuscript).toContain('rtfdPreviewSource');
    expect(manuscript).toContain("await import('../import-preview/html-source.js')");
    expect(manuscript).toContain("await import('../import-preview/table-source.js')");
    expect(manuscript).toContain("await import('../import-preview/yw7-source.js')");
    expect(manuscript).toContain("await import('../import-preview/scapple-source.js')");
    expect(guide).toContain('- **Import spreadsheet…** reads a spreadsheet-style `.csv`, `.tsv` or delimited `.txt` file, or one worksheet of an Excel `.xlsx` workbook,');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('- **Tabelle importieren…** liest eine tabellarische `.csv`-, `.tsv`- oder begrenzte `.txt`-Datei oder ein Arbeitsblatt einer Excel-`.xlsx`-Arbeitsmappe');
    expect(read('docs/architecture/import-table.md')).toContain('the writer chooses what the rows become and what each column means');
    expect(manuscript).toContain('htmlZipPreviewSource');
    expect(manuscript).toContain("await import('../import-preview/obsidian-source.js')");
    expect(manuscript).toContain('obsidianZipPreviewSource');
    expect(read('apps/desktop/src/components/Binder.tsx')).toContain('<ManuscriptImportActions />');
    const notYet = guide.slice(guide.indexOf('## What is not in this build yet'));
    expect(notYet).toContain('the Twee, plain-text, RTF, RTFD, Markdown, TextBundle, Obsidian, captions, spreadsheet, Plottr, yWriter, novelWriter, Scrivener, Scapple, NovelCrafter, Word, OpenDocument, HTML, EPUB, AO3 and Kanka imports open the preview')
    expect(notYet).not.toContain('There is no **Import RTF** command yet');
    expect(changelog).toContain('**One import preview for every structured import.**');
    expect(read('docs/architecture/import-preview.md')).toContain('## 5. The commit: `binder.importTree`');
  });

  it('the EPUB import: the guide’s claims match the reader, the button and the spec', () => {
    expect(guide).toContain('- **Import EPUB…** reads an EPUB book (`.epub`)');
    expect(guide).toContain('its own contents give their titles');
    expect(guide).toContain("setting it as the project's cover is not part of this import");
    expect(guide).toContain('A book protected by DRM is refused with a plain message.');
    const manuscript = read('apps/desktop/src/components/manuscript-import-open.ts');
    expect(manuscript).toContain("await import('../import-preview/epub-source.js')");
    expect(manuscript).toContain('epubPreviewSource(file.name, bytes)');
    const reader = read('packages/import-epub/src/reader.ts');
    expect(reader).toContain("kind: 'drm'");
    expect(reader).toContain('META-INF/rights.xml');
    expect(reader).toContain('parseNcx');
    expect(reader).toContain('matter.push(');
    const source = read('apps/desktop/src/import-preview/epub-source.ts');
    expect(source).toContain("place: 'research' as const");
    expect(read('docs/architecture/import-epub.md')).toContain('## ');
  });
});

describe('the captions import (#287)', () => {
  it('says what a captions file becomes, that the durations are the file’s own, and what each choice costs', () => {
    expect(guide).toContain('- **Import captions…** reads an SRT (`.srt`) or WebVTT (`.vtt`) file');
    expect(guide).toContain('**one AV script episode in a show folder**');
    expect(guide).toContain("duration comes from the file's own timings, so nothing is estimated");
    expect(guide).toContain('a gap of at least three seconds starts a new segment');
    expect(guide).toContain('**Leave it out**');
    expect(guide).toContain('A WebVTT `NOTE` becomes a quoted text line, never a speaker, and stays where the file put it');
    expect(guide).toContain('one that is also a cue word (music, sfx, ambience, ad, pause, sting) or the word Narration gets an underscore so it stays speech with its own name');
    expect(guide).toContain('A cue whose start and end are the same gets no duration');
    expect(guide).toContain('a choice it cannot read says why, and you can pick a different one');
    expect(guide).toContain('a script line holds a duration and not a start time');
    expect(guide).toContain('Untick **Put the episode in a show folder**');
  });

  it('says the same in German, in the app’s own words for a cue, a speech line and a show', () => {
    const german = read('docs/i18n/de/USER-GUIDE.md');
    expect(german).toContain('- **Untertitel importieren…** liest eine SRT- (`.srt`) oder WebVTT-Datei (`.vtt`)');
    expect(german).toContain('**eine Episode als AV-Skript in einem Sendungsordner**');
    expect(german).toContain('Jeder Cue mit Wörtern wird eine Sprechzeile');
    expect(german).toContain('ein Cue ohne Wörter wird ausgelassen und gezählt');
    expect(german).toContain('sie landet also in einem Kapitel mit ihrem eigenen Namen');
    expect(german).toContain('eine Pause von mindestens drei Sekunden beginnt ein neues Segment');
    expect(german).toContain('**Außen vor lassen**');
    expect(german).toContain('**Die Episode in einen Sendungsordner legen**');
    expect(german).toContain('bleibt dort, wo die Datei es gesetzt hat');
    expect(german).toContain('oder das Wort Narration, bekommt einen Unterstrich');
    expect(german).toContain('eine Auswahl, die sie nicht lesen kann, sagt warum');
  });

  it('is one writer-only undo step whose nodes carry binder.create’s own kinds, and the reader declares every duration', () => {
    const source = read('apps/desktop/src/import-preview/captions-source.ts');
    expect(source).toContain("kind: 'av-script'");
    expect(source).toContain("kind: 'show'");
    expect(source).toContain('importLabel');
    expect(read('apps/desktop/src/components/manuscript-import-open.ts')).toContain("await import('../import-preview/captions-source.js')");
    const descriptor = read('packages/bus/src/descriptors-import.ts');
    expect(descriptor).toContain("const IMPORT_TREE_FOLDER_KINDS = ['show', 'storyboard'] as const;");
    expect(read('packages/store/src/commands-import.ts')).toContain("type: 'folder', now: at, ...(node.kind === undefined ? {} : { kind: node.kind })");
    // Declared, never estimated: the builder writes a duration bracket from the cue's own span.
    expect(read('packages/import-captions/src/episode.ts')).toContain('durationBracket(declared)');
    expect(read('docs/architecture/import-captions.md')).toContain('## 5. The import command');
    expect(read('docs/architecture/command-bus.md')).toContain('a folder `show` or `storyboard` (#287)');
    expect(changelog).toContain('**Captions import (#287).**');
  });

  it('the AO3 import: the guide’s claims match the adapter, the button and the spec', () => {
    expect(guide).toContain('- **Import AO3…** reads a work downloaded from Archive of Our Own');
    expect(guide).toContain('past 32 the rest are listed in the report rather than dropped');
    expect(guide).toContain('Caotang never fetches a work from its address');
    const manuscript = read('apps/desktop/src/components/manuscript-import-open.ts');
    expect(manuscript).toContain("await import('../import-preview/ao3-source.js')");
    expect(manuscript).toContain('ao3PreviewSource(file.name, bytes)');
    const source = read('apps/desktop/src/import-preview/ao3-source.ts');
    expect(source).toContain('const KEYWORD_LIMIT = 32;');
    expect(source).toContain("type: 'character'");
    expect(source).toContain('scanExtra:');
    const adapter = read('packages/import-ao3/src/reader.ts');
    expect(adapter).toContain("kind: 'not-ao3'");
    expect(adapter).toContain('readAo3Epub');
    expect(read('docs/architecture/import-ao3.md')).toContain('## 2. The preface');
    expect(changelog).toContain('**Import AO3.**');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('- **AO3 importieren…** liest ein von Archive of Our Own heruntergeladenes Werk');
  });

  it('the Kanka import: the guide’s claims match the reader, the button and the spec', () => {
    expect(guide).toContain('- **Import Kanka…** reads a **JSON** campaign export from Kanka');
    expect(guide).toContain('A private entity is kept **manual**');
    expect(guide).toContain('An export from Kanka older than 2.1 is refused');
    expect(guide).toContain("Caotang never calls Kanka's API");
    const manuscript = read('apps/desktop/src/components/manuscript-import-open.ts');
    expect(manuscript).toContain("await import('../import-preview/kanka-source.js')");
    expect(manuscript).toContain('kankaPreviewSource(file.name, bytes)');
    const source = read('apps/desktop/src/import-preview/kanka-source.ts');
    expect(source).toContain("includePolicy: 'manual'");
    expect(source).toContain('preferPage: true');
    expect(source).toContain('scanExtra:');
    const reader = read('packages/import-kanka/src/reader.ts');
    expect(reader).toContain("versionAtLeast(info.kankaVersion, 2, 1)");
    expect(reader).toContain("kind: 'not-kanka'");
    expect(read('packages/import-kanka/src/entity.ts')).toContain("quests: 'subplot'");
    expect(read('docs/architecture/import-kanka.md')).toContain('## 2. Entities to codex entries');
    expect(changelog).toContain('**Import Kanka.**');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('- **Kanka importieren…** liest einen **JSON**-Kampagnen-Export');
  });
  it('the Word import: the guide’s claims match the reader, the button and the spec', () => {
    expect(guide).toContain('- **Import Word…** reads a Word `.docx` manuscript');
    expect(guide).toContain('accept them (the default), reject them, accept and list what was deleted');
    expect(guide).toContain('keep them as suggestions you review in place');
    expect(guide).toContain('**Suggestions from a redline.**');
    expect(guide).toContain('**Tracked changes and comments in Word.**');
    expect(guide).toContain('A generated table of contents never becomes chapters');
    expect(guide).toContain('An old `.doc` file cannot be read');
    const manuscript = read('apps/desktop/src/components/manuscript-import-open.ts');
    expect(manuscript).toContain("await import('../import-preview/docx-source.js')");
    expect(manuscript).toContain('docxPreviewSource(file.name, bytes)');
    const source = read('apps/desktop/src/import-preview/docx-source.ts');
    expect(source).toContain("tracked: 'docx-tracked'");
    expect(source).toContain("{ value: 'reject', label: t`Reject them` }");
    expect(source).toContain("value: 'review'");
    const reader = read('packages/import-docx/src/reader.ts');
    expect(reader).toContain("options.tracked ?? 'accept'");
    expect(reader).toContain("tracked === 'review'");
    expect(reader).toContain('readDocxZip');
    expect(read('docs/architecture/import-docx.md')).toContain('## 4. Tracked changes, notes and comments');
    expect(read('docs/architecture/import-docx.md')).toContain('| **review** (#439) |');
    expect(read('docs/architecture/review.md')).toContain('## 2. The entry');
    expect(changelog).toContain('**Import Word.**');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('- **Word importieren…** liest ein Word-`.docx`-Manuskript');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('**Nachverfolgte Änderungen und Kommentare in Word.**');
  });


  it('the OpenDocument import: the guide’s claims match the reader, the button and the spec', () => {
    expect(guide).toContain('- **Import OpenDocument…** reads a LibreOffice or OpenOffice `.odt` text file, or a flat `.fodt`');
    expect(guide).toContain('The outline levels the document itself carries become chapters');
    const manuscript = read('apps/desktop/src/components/manuscript-import-open.ts');
    expect(manuscript).toContain("await import('../import-preview/odt-source.js')");
    expect(manuscript).toContain('odtPreviewSource(file.name, bytes)');
    const source = read('apps/desktop/src/import-preview/odt-source.ts');
    expect(source).toContain("tracked: 'odt-tracked'");
    const reader = read('packages/import-odt/src/reader.ts');
    expect(read('packages/import-odt/src/state.ts')).toContain("tracked: options.tracked ?? 'accept'");
    expect(reader).toContain("root.local !== 'document'");
    expect(read('docs/architecture/import-odt.md')).toContain('## 4. Tracked changes');
    expect(changelog).toContain('**Import OpenDocument.**');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('- **OpenDocument importieren…** liest eine LibreOffice-');
  });

  it('the Markdown import: the guide’s claims match the reader, the button and the spec', () => {
    expect(guide).toContain('- **Import Markdown…** reads a `.md` file or a zip holding Markdown files');
    expect(guide).toContain('**Import TextPack…** reads a `.textpack`');
    expect(guide).toContain('internet pictures are listed and never downloaded');
    expect(guide).toContain('files that are neither Markdown nor pictures are named');
    const manuscript = read('apps/desktop/src/components/manuscript-import-open.ts');
    expect(manuscript).toContain("await import('../import-preview/markdown-source.js')");
    expect(manuscript).toContain('markdownPreviewSource(file.name, bytes)');
    expect(manuscript).toContain('markdownZipPreviewSource(file.name, bytes)');
    expect(manuscript).toContain('markdownFolderPreviewSource(top, read)');
    expect(manuscript).toContain("await import('../import-preview/textbundle-source.js')");
    expect(manuscript).toContain('openTextBundleImport(top, { kind: \'open\', reader: \'textbundle-folder\', files: read })');
    expect(manuscript).toContain('openTextBundleImport(file.name, { kind: \'open\', reader: \'textbundle-zip\', bytes })');
    expect(manuscript).toContain('scriptBridge?.importFountain(file.name, opened.text)');
    const source = read('apps/desktop/src/import-preview/markdown-source.ts');
    expect(source).toContain('scanExtra');
    expect(source).toContain("suggested: 'status'");
    expect(source).toContain("suggested: 'label'");
    expect(read('packages/import-markdown/src/index.ts')).toContain('readMarkdownArchive');
    expect(read('docs/architecture/import-markdown.md')).toContain('listed and never fetched');
    expect(changelog).toContain('**Markdown import (#280).**');
    expect(read('docs/i18n/de/USER-GUIDE.md')).toContain('- **Markdown importieren…** liest eine `.md`-Datei');
  });

});
