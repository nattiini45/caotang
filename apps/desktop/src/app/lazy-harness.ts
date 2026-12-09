/**
 * The agent's harness for one open project, and the agent loop's own factories, in a module of its own so the tool registry, the
 * provider gateway's agent loop and the context assembler are downloaded when the writer first uses the agent, and not with the
 * page. `ProjectSession` and `AgentController` import this file only through `import()`; nothing that loads at start may import it
 * statically (the first-load budget in `tools/check-bundle-size.mjs` is what notices).
 */
import type { SkillState } from '@caotang/skills';

import type { ActivityLog, CommandRegistry, UndoStore } from '@caotang/bus';
import { createCitationStore, createObservationTable, createPictureOutbox, createProductHarness, createSourceCitePort, createSourceReadPorts, createSourceSearchPort, picturePorts, withReviewLanguages, type Harness, type HarnessOptions, type McpReadHook, type ModelHook, type PictureOutbox, type SourcedRule } from '@caotang/harness';
import { createImageStager, type ImageStager, type McpClient } from '@caotang/mcp-client';
import type { ProjectState, RetryableAssetStaging } from '@caotang/store';

import { uiLocale } from '../i18n/format-locale.js';
import type { ProjectAssets } from './project-assets.js';
import type { SessionCoherence } from './session.js';
import type { MacroReviews } from './macro-reviews.js';
import type { SkillReviews } from './skill-reviews.js';
import type { TranscriptionReviewBroker } from './transcription-review.js';
import { resizePictureInBrowser } from './picture-transcoder.js';
import { activeCoherenceModel } from './coherence-review.js';
import { createTextSearchWorker } from './text-search-worker.js';
import { joined as joinedProjectionText, sourceProjectionArtifactPath, validProjection } from '@caotang/sources';

export { createAgentSession, createBudgetMeter, createContextPort, createGoalRunner, createGoalVerifierPort, GoalVerifierPersistenceError, recoverGoalVerifierCheckpoint, goalRules, preloadFor, summaryPrefix } from '@caotang/harness';

/** What a session lends its harness: the project, the registry and history it already runs, and the stores the picture tools reach. */
export interface HarnessHost {
  readonly state: ProjectState;
  readonly registry: CommandRegistry;
  readonly history: { readonly undo: UndoStore; readonly log: ActivityLog };
  readonly assets: ProjectAssets;
  /** One source artifact's bytes from the runtime store (`sources/…` paths), or `undefined` when no row holds them (sources-and-evidence.md §5). The picture asset store is not the sources store. */
  readonly readSourceBytes: (path: string) => Promise<Uint8Array | undefined>;
  readonly assetStaging: RetryableAssetStaging;
  readonly skillReviews: SkillReviews;
  /** The skills of the writer's enabled extensions, as harness states (extensions.md §5). Absent, no extension skill is offered. */
  readonly extensionStates?: () => readonly SkillState[];
  /** The writer's macro reviews. Absent (the no-project home session), no macro is offered — a home session has no project macros anyway. */
  readonly macroReviews?: MacroReviews;
  readonly transcriptionReviews: TranscriptionReviewBroker;
  readonly pictureVision: () => boolean;
  readonly notify: () => void;
  /** The agent's rules: the project file's, then the writer's own in the app's settings (agent-harness §4). Read at each call. */
  readonly rules: () => { readonly rules: readonly SourcedRule[] };
  readonly mcp?: { readonly client: McpClient };
  readonly mcpHooks?: () => readonly McpReadHook[];
  readonly modelHooks?: () => readonly ModelHook[];
  readonly presentAssets?: () => ReadonlySet<string>;
  readonly coherence?: SessionCoherence;
  /** The project's hall, named in the interface language for `hall.describe` and `project.overview` (halls.md §7.4). */
  readonly hallName?: HarnessOptions['hallName'];
  /** Host-only rows and a narrower surface, for the no-project home session. */
  readonly additionalEntries?: HarnessOptions['additionalEntries'];
  readonly onlyTools?: HarnessOptions['onlyTools'];
  readonly extraAsyncPorts?: HarnessOptions['asyncPorts'];
}

/** A project's harness with the pieces made beside it that the session and the agent loop reach. */
export interface HarnessRuntime {
  readonly harness: Harness;
  dispose(): void;
  /** The transient hand-off between the picture view host and this project's agent session. */
  readonly pictureOutbox: PictureOutbox;
  /** The pictures an external tool returned, held in the session's staging area for ten minutes and dropped when the project closes (pictures.md §8.3). */
  readonly imageStager: ImageStager;
}

export function createHarnessRuntime(host: HarnessHost): HarnessRuntime {
  const pictureOutbox = createPictureOutbox();
  const imageStager = createImageStager({ staging: host.assetStaging });
  const search = createTextSearchWorker();
  const { coherence } = host;
  // The citation row's per-turn state (sources-and-evidence.md §5.1): one instance shared by the reads that fill it,
  // the cite port that checks it, and the harness that drops it at turn end and rebuilds it on a resume.
  const sourceObservations = createObservationTable();
  const sourceCitations = createCitationStore();
  // The one projection byte path the pinned-source rows share (reads, search and cite alike): after a re-extraction
  // the current projection lives in its content-named artifact, not the canonical path (§5.4).
  const readSourceProjection = async (sourceId: string) => {
    const record = host.state.sources?.sources.find((source) => source.id === sourceId);
    if (record === undefined) return undefined;
    const bytes = await host.readSourceBytes(sourceProjectionArtifactPath(record));
    if (bytes === undefined) return undefined;
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
      return validProjection(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  };
  const harness = createProductHarness({
    state: host.state,
    registry: host.registry,
    history: host.history,
    clock: () => Date.now(),
    ports: 'agent',
    // The agent is told only of the skills the writer has read and approved, and the harness checks that on every call.
    skills: {
      reviewedPin: (name) => host.skillReviews.pinOf(name),
      // The precedence merge is the harness's (extensions.md §5): project first, then these, with the clashes reported never silently resolved.
      ...(host.extensionStates === undefined ? {} : { extensions: host.extensionStates }),
    },
    sourceObservations,
    sourceCitations,
    // The same discipline for macros, on the same read-at-each-call rule (extensibility.md §10).
    ...(host.macroReviews === undefined ? {} : { macros: { reviewedPin: (slug: string) => host.macroReviews?.pinOf(slug) } }),
    asyncPorts: {
      'text.search': search.port,
      ...picturePorts({
        vision: () => host.pictureVision(),
        readBytes: async (path) => (await host.assets.readBytes(path)) ?? undefined,
        ...(typeof createImageBitmap === 'function' ? { resize: resizePictureInBrowser } : {}),
        deliver: pictureOutbox.deliver,
      }),
      // The pinned-source reads (sources-and-evidence.md §4.2): the projection is the extraction's own
      // artifact beside the PDF, read through the same byte-exact asset port the picture tools use.
      ...createSourceReadPorts({ readProjection: readSourceProjection }, sourceObservations),
      // The pinned-source search (sources-and-evidence.md §7): the retrieval Worker's index, one more text
      // source. The record's projection hash is the freshness token, so a re-extraction re-indexes and nothing stale answers.
      'source.search': createSourceSearchPort({
        searchSources: async (sourceIds, query) => {
          const hits = await search.searchSources(sourceIds, query, {
            revisionOf: (sourceId) => host.state.sources?.sources.find((source) => source.id === sourceId)?.text?.sha256,
            unitsOf: async (sourceId) => {
              const record = host.state.sources?.sources.find((source) => source.id === sourceId);
              if (record === undefined) return undefined;
              const bytes = await host.readSourceBytes(sourceProjectionArtifactPath(record));
              if (bytes === undefined) return undefined;
              try {
                const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
                if (!validProjection(parsed)) return undefined;
                if (parsed.pages !== undefined && parsed.pages.length > 0) {
                  return parsed.pages.map((page, index) => ({ address: { page: index + 1 } as const, text: joinedProjectionText(page.lines) }));
                }
                if (parsed.blocks === undefined) return undefined;
                return parsed.blocks.map((block) => ({ address: { block: block.id } as const, text: joinedProjectionText(block.lines) }));
              } catch {
                return undefined;
              }
            },
          });
          return hits ?? undefined;
        },
      }, sourceObservations),
      // The citation row (sources-and-evidence.md §5.1): it checks the quote against the same projection the
      // reads returned, so it shares their byte path — and their observation table, so a passage never read
      // in the turn is refused with the read named.
      'source.cite': createSourceCitePort({ readProjection: readSourceProjection }, sourceObservations, sourceCitations),
      ...(host.extraAsyncPorts ?? {}),
    },
    transcription: {
      vision: () => host.pictureVision(),
      review: (draft, signal) => host.transcriptionReviews.review(draft, signal),
    },
    notify: host.notify,
    rules: host.rules,
    ...(host.mcp === undefined ? {} : { mcp: { ...host.mcp, images: imageStager } }),
    ...(host.mcpHooks === undefined ? {} : { mcpHooks: host.mcpHooks }),
    ...(host.modelHooks === undefined ? {} : { modelHooks: host.modelHooks }),
    ...(host.presentAssets === undefined ? {} : { presentAssets: host.presentAssets }),
    ...(host.additionalEntries === undefined ? {} : { additionalEntries: host.additionalEntries }),
    ...(host.onlyTools === undefined ? {} : { onlyTools: host.onlyTools }),
    ...(host.hallName === undefined ? {} : { hallName: host.hallName }),
    // The agent's coherence scans read the writer's Coherence settings, and its review runs through the app's model
    // (coherence.md §5.3). The settings and the model are read at each call. The factory adds the dialogue facts and the review context.
    ...(coherence === undefined
      ? {}
      : {
          coherence: {
            checks: coherence.checks,
            model: () => {
              const model = activeCoherenceModel(coherence.providers);
              return model === undefined ? undefined : withReviewLanguages(model, () => ({ ui: uiLocale(), project: host.state.manifest.project.language ?? 'en' }));
            },
          },
        }),
  });
  return { harness, pictureOutbox, imageStager, dispose: search.dispose };
}
