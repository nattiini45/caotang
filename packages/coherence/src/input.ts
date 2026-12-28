/**
 * Assembles what the deterministic checks read from a project — the one place a
 * snapshot, the codex and the mention counts meet. Runs and status re-checks
 * both start here, so they cannot disagree about what the manuscript says.
 */

import type { ProjectState, ReadingProjection } from '@caotang/store';

import { avScriptsOf } from './av.js';
import { labelsOfBody } from './crossref.js';
import type { CheckInput, DialogueFacts } from './checks/common.js';
import { resolveMentions, type MentionCacheSource, type MentionDetector } from './mentions.js';
import { entriesOf, snapshotManuscript, type ManuscriptSnapshot, type SnapshotOptions } from './scope.js';
import type { CoherenceFile } from './model.js';
import type { VerifiedDefinitionSites } from './term-sources.js';

export interface AssembleOptions extends SnapshotOptions {
  readonly mentions?: MentionCacheSource;
  readonly detector?: MentionDetector;
  /** The dialogue module's validation for the containers a run reads, when the app has one (dialogue-narrative.md §5). */
  readonly dialogue?: DialogueFacts;
  /** The shelf's reading projections, by source id, when the caller read them (a file-backed scan, sources-and-evidence.md §3.1). */
  readonly sourceProjections?: ReadonlyMap<string, ReadingProjection>;
  /** Definition sites the worker scan verified before projection, passed through to the term checks (§5.1). */
  readonly termDefinitionSites?: VerifiedDefinitionSites;
  /** True when a read rule withheld project content, so absence of a manuscript-wide finding proves nothing. */
  readonly policyRestricted?: boolean;
}

export interface AssembledInput {
  readonly snapshot: ManuscriptSnapshot;
  readonly input: CheckInput;
  /** Scanned documents whose counts could not be used. Their presence and coverage checks are skipped. */
  readonly unavailable: readonly string[];
  /** Scanned documents whose stale cache was recomputed. */
  readonly rebuilt: readonly string[];
}

/** Every label any document body of the project declares: the names a reference may resolve to. */
function crossrefLabelsOf(state: ProjectState): ReadonlySet<string> {
  const names = new Set<string>();
  for (const doc of state.documents.values()) {
    for (const label of labelsOfBody(doc.body)) names.add(label.name);
  }
  return names;
}

export function assembleInput(state: ProjectState, file: CoherenceFile, options: AssembleOptions = {}): AssembledInput {
  const snapshot = snapshotManuscript(state, file, options);
  const entries = entriesOf(state);
  const resolved = resolveMentions(snapshot.scanned, entries, options.mentions, options.detector);
  return {
    snapshot,
    input: {
      scenes: snapshot.scanned,
      folders: snapshot.folders,
      entries,
      // A screenplay's cues are counted by the detector with its body (mentions.ts), so the counts are used as they come.
      hits: resolved.hits,
      shots: snapshot.shots,
      comics: snapshot.comics,
      avScripts: avScriptsOf(state, entries, new Set(snapshot.scanned.map((scene) => scene.docId))),
      // Every label the project declares, whichever scope a run names: a reference may point at a label outside the scope.
      crossrefLabels: crossrefLabelsOf(state),
      ...(state.manifest.project.language !== undefined ? { language: state.manifest.project.language } : {}),
      knowledge: file.knowledge,
      ...(state.sources !== undefined || options.sourceProjections !== undefined
        ? {
            shelf: {
              sources: state.sources?.sources ?? [],
              annotations: state.sources?.annotations ?? [],
              ...(options.sourceProjections !== undefined ? { projections: options.sourceProjections } : {}),
            },
          }
        : {}),
      treeDocuments: new Map(state.manifest.tree.filter((node) => node.type === 'document').map((node) => [node.id, node.title || node.id])),
      ...(options.dialogue !== undefined ? { dialogue: options.dialogue } : {}),
      ...(options.termDefinitionSites !== undefined ? { termDefinitionSites: options.termDefinitionSites } : {}),
    },
    unavailable: resolved.unavailable,
    rebuilt: resolved.rebuilt,
  };
}
