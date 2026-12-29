/**
 * Shared shapes for the deterministic checks — [coherence.md §5.1](../../../../docs/architecture/coherence.md).
 *
 * A check is a pure function from a {@link CheckInput} to draft findings. It
 * never writes, never mutates the manuscript, and never reads the clock. The
 * lifecycle (upsert, dedupe, dismissal) is the caller's business, which keeps a
 * check testable with a fixture and nothing else.
 */

import type { MessageRef } from '@caotang/i18n';
import type { ParsedEpisode } from '@caotang/script';
import type { CodexEntry, ReadingProjection, Source, SourceAnnotation } from '@caotang/store';

import type { CueFacts } from '../cues.js';
import { effectiveMode } from '../scene-meta.js';
import type { DeterministicCheckId, Evidence, FindingSeverity, KnowledgeFact, TimelineMode } from '../model.js';
import type { VerifiedDefinitionSites } from '../term-sources.js';
import type { ManuscriptFolder, ScannedScene, ShotFact, ComicBookFact } from '../scope.js';

/** One finding as a check produced it, before the lifecycle has placed it. */
export interface DraftFinding {
  readonly checkId: DeterministicCheckId;
  readonly type: string;
  readonly severity: FindingSeverity;
  /** §4.2's grouping key, already lowercased. */
  readonly factGroup: string;
  /** Scene passages, in the order the message reads. Codex-level checks quote none. */
  readonly evidence: readonly Evidence[];
  readonly message: string;
  /** I7: the stable id, values and English template the app may render in another interface language. */
  readonly messageRef?: MessageRef;
  /** §5.1: the declaration side, rendered as the "expected" line. */
  readonly expected?: string;
}

/**
 * The dialogue module's findings for the containers a run reads (dialogue-narrative.md §5). The coherence module
 * cannot compute them itself: the dialogue package depends on this one, so the app runs the dialogue validation and
 * passes the result in. Each finding is already in the shape of a {@link DraftFinding}.
 */
export interface DialogueFacts {
  /** Findings from `validateContainer` for each container read. Only the three branch check ids are taken. */
  readonly findings: readonly DraftFinding[];
  /** The dialogue containers the findings were computed for. A finding is in scope when its container is. */
  readonly containerIds: readonly string[];
  /**
   * The speakers each container's lines name, by container id (`speakersOf`, dialogue-narrative.md §2.2), for `medium.speaker-parity`.
   * Absent means the app did not read them, and that check is not evaluated.
   */
  readonly speakersByContainer?: ReadonlyMap<string, readonly DialogueSpeaker[]>;
}

/** One speaker of a container: the spelling its lines use, and the codex character it resolves to when it does. */
export interface DialogueSpeaker {
  readonly name: string;
  readonly entryId?: string;
}

/** An AV episode as the AV checks read it: its document identity, show target, and current parse (av-script.md §7). */
export interface AvScriptFact {
  readonly docId: string;
  readonly title: string;
  readonly body: string;
  /** The show's declared target runtime. Absent means `av.runtime-overrun` has nothing to compare against. */
  readonly targetRuntimeSec?: number;
  readonly episode: ParsedEpisode;
}

/**
 * The source shelf's records, annotations and reading projections, as the citation checks read them (sources-and-evidence.md §2.2, §5.6;
 * #437). `sources` and `annotations` are `sources.json` as loaded; `projections` is absent when the run did not read the shelf's
 * reading projections (a synchronous scan with no artifact port), and the quote checks then say so rather than guess.
 */
export interface ShelfFacts {
  readonly sources: readonly Source[];
  readonly annotations: readonly SourceAnnotation[];
  readonly projections?: ReadonlyMap<string, ReadingProjection>;
}

export interface CheckInput {
  /** Scanned scenes in binder order. */
  readonly scenes: readonly ScannedScene[];
  /** Manuscript folders. Only folders with a declared span take part in `timeline.window`. */
  readonly folders: readonly ManuscriptFolder[];
  readonly entries: readonly CodexEntry[];
  /** Mention hits for scanned scenes with a usable count. A scene absent here is unavailable. */
  readonly hits: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** Every storyboard shot in the project (storyboard.md §5). Absent is the same as none. */
  readonly shots?: readonly ShotFact[];
  /**
   * Every comic book in the project, read from the tree (comics.md §2). Absent is the same as none. The comic lint
   * checks (`comic.*`) read these on any scope, because a book is structure, not a scanned document.
   */
  readonly comics?: readonly ComicBookFact[];
  /** The project's language, a BCP 47 tag (the manifest project identity's `language`), for rules that take one. */
  readonly language?: string;
  /** The dialogue module's validation, when the app supplied it. Absent means the branch checks are not evaluated. */
  readonly dialogue?: DialogueFacts;
  /** Every AV episode in the project, parsed with its show's settings (av-script.md §7). Absent is the same as none. */
  readonly avScripts?: readonly AvScriptFact[];
  /** Every label the project's documents declare (`labelsOfBody`, crossref.ts), for `reference.unresolved`. Absent is the same as none. */
  readonly crossrefLabels?: ReadonlySet<string>;
  /**
   * The screenplay read of each scene body, keyed by `scene.docId`, when the run computed it: the three script checks
   * share one parse per scene. The map is trusted as it stands — a check quotes these facts as finding evidence
   * without re-reading the body, so the caller must build it from the very bodies this input carries; facts parsed
   * from older bodies would be quoted as stale evidence with nothing to detect it. A scene missing from a partial map
   * is not an error: that scene's checks fall back to a fresh parse of its own body, which costs a parse, nothing else.
   */
  readonly cueFacts?: ReadonlyMap<string, CueFacts>;
  /**
   * Every document in the binder, scanned or not, by id and title (§5.5). `plot.unresolved-thread` needs it to tell a payoff
   * that names nothing from one that is in the project and was not read. Absent means that check cannot run and says so.
   */
  readonly treeDocuments?: ReadonlyMap<string, string>;
  /** The knowledge facts of the file (§4.4). `knowledge.leak` resolves each `knows` pair against them. Absent is the same as none. */
  readonly knowledge?: readonly KnowledgeFact[];
  /** The source shelf's records and annotations, with its reading projections when the run read them (#437). Absent is the same as none. */
  readonly shelf?: ShelfFacts;
  /**
   * True when a read rule withheld codex entries, so the register this run sees is only part of the whole: a missing key then proves
   * nothing and the negative registration check must not run (#437). Carried as a flag, never as the withheld keys themselves.
   */
  readonly registerIncomplete?: boolean;
  /**
   * The documents the run's scope resolved to (§6.2), when the caller narrowed it. Absent means every scanned scene. The
   * capitalisation check picks its example among these scenes so a document-scoped scan reports what is wrong in its scope.
   */
  readonly scopeDocIds?: ReadonlySet<string>;
  /**
   * Definition sites the worker scan verified against the current bodies before projection, keyed by term entry id. Absent
   * in direct scans, where the checks resolve the persisted sources themselves.
   */
  readonly termDefinitionSites?: VerifiedDefinitionSites;
}

export interface CheckOutput {
  readonly drafts: DraftFinding[];
  /** Plain lines for the run report: what was skipped and why. */
  readonly notes: string[];
  /**
   * Entry ids a check could not conclusively evaluate (a term's ordering comparison with an unread source). An open finding
   * naming one is not cleared by its absence.
   */
  readonly inconclusiveEntryIds?: readonly string[];
  /**
   * Terms whose ordering is unresolved inside one document only. Every possible definition site is in that document, so only
   * an open finding quoting it is kept.
   */
  readonly unresolvedPositions?: readonly UnresolvedPosition[];
}

export interface UnresolvedPosition {
  readonly entryId: string;
  readonly docId: string;
}

/** A draft's English `message` and its `messageRef` from one ref: the message is the template with each `{value}` put in. */
export function stated(ref: MessageRef): Pick<DraftFinding, 'message' | 'messageRef'> {
  const values = ref.values ?? {};
  return { message: ref.message.replace(/\{(\w+)\}/g, (slot, key: string) => String(values[key] ?? slot)), messageRef: ref };
}

/**
 * §4.2: `factGroup = lower(entity + '|' + attribute)`. The formula is applied to
 * the whole key, so an entry id comes out lowercase. The spec's own example
 * shows the id in capitals, which the formula does not produce; the formula wins.
 */
export function groupKey(entity: string, attribute: string): string {
  return `${entity}|${attribute}`.toLowerCase();
}

/** The two ids of a pair, sorted, joined. The same pair names the same key in either order. */
export function pairKey(a: string, b: string): string {
  return [a, b].sort().join('+');
}

/** A codex entry's terms: its name and its aliases, trimmed and de-duplicated, name first (codex.md §2). */
export function termsOf(entry: CodexEntry): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [entry.name, ...entry.aliases]) {
    const term = raw.trim();
    if (term === '' || seen.has(term.toLowerCase())) continue;
    seen.add(term.toLowerCase());
    out.push(term);
  }
  return out;
}

export function modeOf(scene: ScannedScene): TimelineMode {
  return effectiveMode(scene.meta);
}

/** An entry by id, or by a name that is unique among the codex's names and aliases. */
export function resolveEntry(entries: readonly CodexEntry[], value: string): CodexEntry | undefined {
  const byId = entries.find((entry) => entry.id === value);
  if (byId !== undefined) return byId;
  const wanted = value.trim().toLowerCase();
  const matches = entries.filter((entry) => termsOf(entry).some((term) => term.toLowerCase() === wanted));
  return matches.length === 1 ? matches[0] : undefined;
}

/** The first name of an entry, or its id when the name is blank. Used in messages, which must name something. */
export function labelOf(entry: CodexEntry): string {
  return entry.name.trim() === '' ? entry.id : entry.name;
}
