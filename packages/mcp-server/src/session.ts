/**
 * One open project, held by this server for its lifetime.
 *
 * The folder underneath (the single-writer lock, the folder-drift checks, the write queue, the exporter that writes `exports/`) is
 * the SDK's `openFolder`, shared with `@caotang/sdk`. What this file adds is the server's side of it: the harness every tool call goes
 * through, built with the ports that need no model (`createProductHarness`, `ports: 'external'`), the posture that decides whether an
 * external caller may write, and the two ways a call reaches the project: a read or auto-applied write (`callDirect`) and a write
 * the user confirmed in the host's dialog (`callConfirmed`).
 *
 * A write that changed the project is on disk when its call resolves. The folder is shared with whatever else opens it, and a
 * change another program made to it stops the writes until the server restarts (`FolderChangedError`, in the SDK's folder module).
 */

import { resolve } from 'node:path';

import type { CommandError } from '@caotang/bus';
import type { ExportDispatch, ExporterService } from '@caotang/exporter';
import { withheldState } from '@caotang/context';
import { briefRefusal, createBriefLedger, createBriefPorts, createProductHarness, metadataFor, type Harness, type TimelineProposal, type ToolOutcome } from '@caotang/harness';
import { createSynopsisBriefPorts, synopsisBriefRefusal, synopsisMetadataFor, synopsisToolEntries } from '@caotang/harness/synopsis-external';
import { createPromptBriefPorts, promptBriefRefusal, promptMetadataFor, promptToolEntries } from '@caotang/harness/prompt-external';
import { continuityBriefRefusal, continuityMetadataFor, continuityToolEntries, createContinuityBriefPorts } from '@caotang/harness/continuity-external';
import { coherenceBriefRefusal, coherenceMetadataFor, coherenceToolEntries, createCoherenceBriefPorts } from '@caotang/harness/coherence-external';
import {
  MCP_VOICE,
  isCodexFileName,
  isDocumentFileName,
  manifestTextAt,
  openFolder,
  pictureListOf,
  projectRules,
  type FolderChangedError,
  type NodeArtifactFs,
  type StopReason,
  type TimelineApplied,
  type TimelineReadOptions,
  type TimelineWriteResult,
} from '@caotang/sdk/folder';
import type { TimelineModel } from '@caotang/timeline';
import {
  CODEX_DIR,
  createEmptyManifest,
  createProjectState,
  DOCS_DIR,
  MANIFEST_FILE,
  writeProject,
  type LoadNotice,
  type ProjectState,
} from '@caotang/store';

import { createAgentSessionTable, type AgentSessionTable } from './agent-sessions.js';
import { sourceWindow, type SourceWindow } from './attribution.js';
import { createChangeFeed, type ChangeFeed } from './changes.js';
import { ROUND_TTL_SECONDS } from './confirm.js';
import { createTtlMap } from './ttl-map.js';
import { changeOf } from './uris.js';

/**
 * One confirmation round, as `check` sees it: the call id its sealed state carries (the same in the question and in the accept, and
 * different for every request), and whether this is the accept round. A proposal staged for a question is held under that id.
 */
export interface ConfirmationRound {
  readonly callId: string;
  readonly accepted: boolean;
}

/**
 * The folder holds a project's files without its `caotang.json`, and `--create` was asked for.
 * A new manifest owns none of those files, and a save deletes a document or codex file that
 * the manifest does not own (the store's `writeProject`). So the folder is refused, unchanged.
 * `found` names the first such file.
 */
export class ProjectContentError extends Error {
  constructor(
    readonly root: string,
    readonly found: string,
  ) {
    super(
      `the folder ${root} holds ${found}, but no caotang.json, so --create did not make a project there: ` +
        'a new manifest would delete those files on its first save. Open this folder in Caotang, which recovers ' +
        'a project whose manifest is lost (project-format §5), or put caotang.json back, and start caotang-mcp again without --create.',
    );
    this.name = 'ProjectContentError';
  }
}

/**
 * The refusal a write gets when the folder's change stopped it before it began. It is the same whether the refusal is found before the
 * writer is asked (`check`) or after the accept (`callConfirmed`, through tools/round.ts), so the words a caller reads do not depend on the path.
 */

/**
 * The picture registry as a read under the read rules sees it (agent-harness §4): `withheldState` leaves out the withheld nodes and
 * their documents; this leaves out the placements pinned to one, and the pictures placed or used only there.
 */
function readablePictures(state: ProjectState, view: ProjectState, hidden: ReadonlySet<string>): ProjectState {
  if (hidden.size === 0 || (state.manifest.assets ?? []).length === 0) return view;
  const links = (state.manifest.assetLinks ?? []).filter((link) => {
    const nodeId = (link.target as { readonly nodeId?: string }).nodeId;
    return nodeId === undefined || !hidden.has(nodeId);
  });
  const linked: ProjectState = { ...view, manifest: { ...view.manifest, assetLinks: links } };
  const placed = (entry: { readonly links: readonly unknown[]; readonly uses: readonly unknown[] }): boolean => entry.links.length + entry.uses.length > 0;
  const seen = new Map(pictureListOf(linked).map((entry) => [entry.picture.id, placed(entry)] as const));
  const held = new Set(pictureListOf(state).filter((entry) => placed(entry) && seen.get(entry.picture.id) !== true).map((entry) => entry.picture.id));
  if (held.size === 0) return linked;
  return { ...linked, manifest: { ...linked.manifest, assets: (linked.manifest.assets ?? []).filter((record) => !held.has(record.id)) } };
}

/** The state a tool reads under the project's read rules, whether it is the live state or an overlay. */
export function readableState(state: ProjectState, harness: Harness, use: 'resource' | 'prompt' | 'tool', mirrors: readonly string[] = []): ProjectState {
  const hidden = new Set<string>();
  const base = use === 'resource' ? ['mcp.resource'] : use === 'prompt' ? ['mcp.prompt'] : [];
  for (const tool of [...base, ...mirrors]) for (const id of harness.withheld(tool)) hidden.add(id);
  return readablePictures(state, withheldState(state, hidden), hidden);
}

export function notMadeError(name: string, error: FolderChangedError): CommandError {
  return {
    code: 'io-error',
    message: `"${name}" was not made: ${error.message}`,
    correctiveHint: 'restart caotang-mcp and read the project again before making another change',
    target: name,
  };
}

/**
 * The export a preflight step would run, from the preview the export tool gives its step (export-compile.ts), or `undefined` for any other
 * step. The preview is typed `unknown` by the harness, so this narrows it to a bus export command and nothing else.
 */
function exportDispatchOf(preview: unknown): ExportDispatch | undefined {
  if (typeof preview !== 'object' || preview === null || !('dispatch' in preview)) return undefined;
  const dispatch = preview.dispatch;
  if (typeof dispatch !== 'object' || dispatch === null || !('name' in dispatch) || !('params' in dispatch)) return undefined;
  const { name, params } = dispatch;
  if (name !== 'export.compile' && name !== 'export.compileSelection') return undefined;
  if (typeof params !== 'object' || params === null) return undefined;
  return { name, params: params as Record<string, unknown> };
}

export interface OpenProjectOptions {
  /** The project folder. */
  readonly root: string;
  /** The name of a new project, made when the folder holds none. Ignored for a folder that does. */
  readonly create?: string;
  /** Whether external callers may change the project (`--allow-writes`). Off means read-only. */
  readonly allowWrites: boolean;
  /** Whether a write without a session may run directly. Off unless the host explicitly opts in; session.commit is the default write path. */
  readonly allowDirectWrites?: boolean;
  readonly now?: () => Date;
  /** Where a notice raised after the open is said (a refused write to coherence.json). Defaults to stderr, one line each. */
  readonly report?: (line: string) => void;
}

export interface ProjectSession {
  readonly root: string;
  readonly fs: NodeArtifactFs;
  readonly state: ProjectState;
  readonly harness: Harness;
  /** External agent sessions: staged copies of this project, in memory only. */
  readonly agentSessions: AgentSessionTable;
  /**
   * The project as a host may read it outside a tool call: a resource or a prompt (agent-harness §4, Rules). The nodes a read rule
   * withholds from the agent are not in it, so a resource does not list or serve them and a prompt does not assemble them. `mirrors`
   * names the read tools the resource or prompt stands for: a read-deny aimed at `doc.read` alone keeps its nodes from `caotang://doc`
   * and from every prompt too. `tool` is a read tool registered beside the mapping (`pictures.list`, `pictures.view`): only the rules
   * aimed at the tools in `mirrors` hold, as they would at the gate. A placement pinned to a withheld node is left out, and so is a
   * picture placed or used only in withheld parts (its caption and transcription describe them).
   */
  readable(use: 'resource' | 'prompt' | 'tool', mirrors?: readonly string[]): ProjectState;
  readonly exporter: ExporterService;
  readonly allowWrites: boolean;
  readonly allowDirectWrites: boolean;
  /** Whether this open made the project, rather than finding one. */
  readonly created: boolean;
  /** Load notices the store raised while reading the folder: migrations, dropped fields, recovered files. */
  readonly notices: readonly LoadNotice[];
  /** The source window over the harness log, for approved writes. */
  readonly window: SourceWindow;
  /**
   * What the writes made here changed, announced once each is on disk (changes.ts). Nothing is announced for a read, and nothing for a
   * change another program made, except that it stopped the writes: that is announced once, as a drift.
   */
  readonly changes: ChangeFeed;
  /**
   * Runs a read, or an auto-applied write, as an external caller. The harness binds
   * the source to `mcp` and refuses a write the project has not opened. A write that
   * changed the project is on disk when this resolves, and a read saves nothing.
   */
  callDirect(name: string, callId: string, params: unknown, turnId: string): Promise<ToolOutcome>;
  /**
   * Runs a write the user confirmed through the host's dialog. The turn is native to
   * the harness (it carries the confirmation), and its rows are stamped `mcp` by the
   * window, so the log says who asked.
   */
  callConfirmed(name: string, callId: string, params: unknown, turnId: string): Promise<ToolOutcome>;
  /**
   * Runs one confirmed `timeline.edit` on the folder's two-file path (timeline.md §9.2): the folder's checks, this host's own
   * before-image against the `coherence.json` on disk, the harness call, the per-scene merge, both writes, and a read-back of what
   * the disk holds. The answer is typed — `persisted`, `conflict`, `partial` or `refused` — and never a bare success, because the
   * manifest and the coherence file are two saves and the second may fail after the first.
   */
  callConfirmedTimeline(name: string, callId: string, params: unknown, turnId: string): Promise<TimelineWriteResult<ToolOutcome>>;
  /**
   * Why this session writes nothing more, in full, when a timeline batch was only partly saved: the folder may not hold what the
   * session's copy has, and a later save would write that copy over it. Undefined until that happens, and undefined again only by a
   * restart; a read is not stopped.
   */
  readonly writtenPartway: string | undefined;
  /**
   * The checks of one call, with no effect: the refusal the call would get if it ran now, or `undefined` when it would be accepted. The
   * harness checks the call's params, and the exporter checks an export's selection (the gates its compile applies). A folder that
   * changed refuses a write here too. A confirmation asks only for a call that passes, so the dialog never asks for a change that cannot happen.
   */
  check(name: string, params: unknown, round?: ConfirmationRound): CommandError | undefined;
  /**
   * Drops what a confirmation round held for its accept (the staged values of a `timeline.edit`), when the round ends with no accept:
   * the writer declined or cancelled, the host cannot be asked, or the call was refused. An accept drops it by running.
   */
  releaseConfirmation(callId: string): void;
  /**
   * Lists the stored images again, for the exporter. `check` is synchronous and reads the listing held, so a confirmed call lists the
   * images first: a listing that failed once (a folder busy at open, say) is not held against every later compile, and a folder that
   * has since become unreadable refuses the compile before the writer is asked, not after.
   */
  refreshAssets(): Promise<void>;
  /**
   * The story timeline of the open project (timeline.md §3), built from the state and the `coherence.json` this session
   * holds in memory — the same model the app's view builds, so the MCP resources and tool and the browser answer with
   * identical data. Read-only: writes nothing, logs no row.
   */
  timeline(options?: TimelineReadOptions): TimelineModel;
  /** The timeline as CSV rows in the canonical order of timeline.md §8. Read-only, like {@link timeline}. */
  timelineCsv(options?: TimelineReadOptions): string;
  /** Writes the project folder from the current state, after any write queued before it. */
  persist(): Promise<void>;
  /**
   * Reads the folder again and takes it as this session's copy: what the app that shares this folder saved while the server ran
   * (desktop.md §The project's own MCP server, "Two writers, one pause"). A host subscribed to the project's changes is told to read it
   * again when the folder held anything this copy did not. Returns whether it did.
   */
  reload(): Promise<boolean>;
  /**
   * Checks the folder against what this session holds, before a confirmed write is asked for. A change the save would refuse stops the writes
   * here, as the save would stop them, so `check` refuses the call and the host is not asked about it. Queued behind any write in flight.
   */
  verifyFolder(): Promise<void>;
  /** Waits for the exporter, flushes pending writes, and releases the lock. */
  close(): Promise<void>;
  /** The lock release, for an `exit` handler, which cannot await. */
  releaseLockSync(): void;
}

/** The turn id an external turn is held under, as the harness's own facade names it. */
export function externalTurn(turnId: string): string {
  return `mcp:${turnId}`;
}

/** The tools whose effect is on coherence.json: the scan appends a run, a continuity apply appends one, and the status change marks a finding fixed. */
const COHERENCE_TOOLS: ReadonlySet<string> = new Set(['coherence.scan', 'coherence.setFindingStatus', 'continuity.apply', 'coherence.apply']);

/** Whether a tool changes the project when it runs. A read never does, so a folder that changed does not stop one. */
function changesProject(name: string): boolean {
  const risk = (metadataFor(name) ?? synopsisMetadataFor(name) ?? promptMetadataFor(name) ?? continuityMetadataFor(name) ?? coherenceMetadataFor(name))?.risk;
  return risk === 'write-auto' || risk === 'write-confirm';
}

/**
 * The first file in a folder with no `caotang.json` that belongs to a project: a document or codex
 * file, or a manifest copy. A new manifest would not own a document or codex file, and a save deletes
 * those. `undefined` for a folder none of whose files are a project's.
 */
async function projectFileWithoutManifest(fs: NodeArtifactFs): Promise<string | undefined> {
  const document = (await fs.listFiles(DOCS_DIR)).find(isDocumentFileName);
  if (document !== undefined) return `the document file ${DOCS_DIR}/${document}`;
  const codex = (await fs.listFiles(CODEX_DIR)).find(isCodexFileName);
  if (codex !== undefined) return `the codex file ${CODEX_DIR}/${codex}`;
  const copy = (await fs.listFiles('')).find((name) => name.startsWith(`${MANIFEST_FILE}.`));
  return copy === undefined ? undefined : `the manifest copy ${copy}`;
}

export async function openProject(options: OpenProjectOptions): Promise<ProjectSession> {
  const now = options.now ?? (() => new Date());
  const { create } = options;
  const folder = await openFolder({
    root: options.root,
    voice: MCP_VOICE,
    writeCoherence: options.allowWrites,
    now,
    report: options.report ?? ((line) => void process.stderr.write(`${line}\n`)),
    ...(create === undefined
      ? {}
      : {
          create: async (fs: NodeArtifactFs, clock: () => Date): Promise<string> => {
            const name = create.trim();
            if (name === '') throw new Error('--create needs a project name');
            // Checked before the first write: a manifest written over these files would not own them, and the first save would delete them.
            const kept = await projectFileWithoutManifest(fs);
            if (kept !== undefined) throw new ProjectContentError(resolve(options.root), kept);
            const stamp = clock();
            const fresh = createProjectState(createEmptyManifest(name, stamp));
            const text = manifestTextAt(fresh, stamp);
            await writeProject(fs, fresh, { now: stamp });
            return text;
          },
        }),
  });
  try {
    const { fs, state, exporter } = folder;
    // codex.read is a pure read over the manifest's codex, so it runs here as it does in the app.
    // The model-backed tools stay unwired ('external' ports): this server holds no provider profile or key, and those tools would
    // draft with Caotang's model, not the caller's. The brief/apply pairs are wired instead: the host's own model does the writing, and
    // the ledger holds the briefs it was handed, in memory only (agent-harness §3, "External-only rows").
    const briefs = createBriefLedger({ now: () => now().getTime() });
    // The project's own rules (agent.rules) bind a host that connects here as they bind the agent in the app (agent-harness §4).
    // The loader is the SDK's, so the server cannot disagree with `caotang agent` about a rule it cannot read: a rule the load dropped
    // leaves them unreadable here too, since a warning about it has nowhere to go in this server.
    const rules = await projectRules(fs, state);
    const serverHarness = (harnessState: ProjectState): Harness => createProductHarness({
      externalPorts: { ...createBriefPorts({ ledger: briefs }), ...createSynopsisBriefPorts({ ledger: briefs }), ...createPromptBriefPorts({ ledger: briefs }), ...createContinuityBriefPorts({ ledger: briefs, now: () => now().getTime() }), ...createCoherenceBriefPorts({ ledger: briefs, now: () => now().getTime() }) },
      additionalEntries: new Map([...synopsisToolEntries(), ...promptToolEntries(), ...continuityToolEntries(), ...coherenceToolEntries()]),
      state: harnessState,
      registry: folder.registry,
      externalWrites: options.allowWrites,
      ports: 'external',
      rules,
    });
    const harness = serverHarness(state);
    const window = sourceWindow(harness.log);
    const changes = createChangeFeed();
    // The folder changing under the server stops its writes for good, so it is announced once: a host that is subscribed reads again.
    let announcedStop: StopReason | undefined;
    const sayDrift = (): void => {
      const reason = folder.stopReason;
      if (reason === undefined || announcedStop !== undefined) return;
      announcedStop = reason;
      changes.emit({ updated: [], listChanged: true, drift: true });
    };
    // A save that went through announces what the log rows since `before` changed. One that failed announces nothing but a drift.
    const saved = async (before: number, save: () => Promise<void>): Promise<void> => {
      try {
        await save();
      } catch (error) {
        sayDrift();
        throw error;
      }
      const rows = harness.log.entries().slice(before);
      const change = changeOf(state, rows);
      if (change.updated.length > 0 || change.listChanged) changes.emit(change);
    };

    // `check` runs before the host shows its confirmation. Keep each round's values read there, keyed by the round's call id, so two
    // open questions (even for identical arguments) cannot replace one another, and an accept cannot silently re-base over an edit
    // made while it waited. An entry leaves when its round is accepted, refused, declined or cancelled; a round whose host never
    // answers leaves by the same lifetime as its sealed state.
    const timelineApprovals = createTtlMap<TimelineProposal>();
    const releaseTimelineApproval = (callId: string): void => {
      const held = timelineApprovals.get(callId, now().getTime());
      if (held !== undefined) timelineApprovals.delete(callId, held);
    };
    const takeTimelineApproval = (callId: string): TimelineProposal | undefined => {
      const held = timelineApprovals.get(callId, now().getTime());
      if (held !== undefined) timelineApprovals.delete(callId, held);
      return held;
    };

    const agentSessions = createAgentSessionTable(
      {
        state,
        harness,
        window,
        assertWritable: () => {
          if (folder.changed) throw folder.stoppedError(false);
        },
        save: async (before) => {
          await saved(before, () => folder.persist());
          await folder.persistCoherence();
        },
        now: () => now().getTime(),
      },
      (overlay) => serverHarness(overlay),
    );

    return {
      root: folder.root,
      fs,
      state,
      harness,
      agentSessions,
      readable: (use, mirrors = []) => readableState(state, harness, use, mirrors),
      exporter,
      allowWrites: options.allowWrites,
      allowDirectWrites: options.allowDirectWrites ?? false,
      created: folder.created,
      notices: folder.notices,
      window,
      changes,
      get writtenPartway() {
        return folder.stopReason?.recovery;
      },

      async callDirect(name, callId, params, turnId) {
        if (folder.changed && changesProject(name)) throw folder.stoppedError(false);
        const before = harness.log.length;
        const outcome = harness.external.call({ name, callId, params }, { turnId });
        harness.external.endTurn(turnId);
        // Only a write saves the project folder. A read can still log a row (coherence.scan logs its run), and that row is not a change to
        // the project's files. The run belongs in coherence.json, which a server with --allow-writes appends to, as it does for a finding
        // marked fixed; a server without it writes nothing.
        const logged = harness.log.length !== before;
        if (options.allowWrites && changesProject(name) && logged) await saved(before, () => folder.persist());
        if (options.allowWrites && logged && COHERENCE_TOOLS.has(name)) await folder.persistCoherence();
        return outcome;
      },

      async callConfirmed(name, callId, params, turnId) {
        if (folder.changed) throw folder.stoppedError(false);
        await folder.refreshAssets();
        const turn = externalTurn(turnId);
        const before = harness.log.length;
        let outcome = window.within('mcp', () =>
          harness.call({ name, callId, params }, { turnId: turn, permission: { confirmed: true } }),
        );
        harness.endTurn(turn);
        await exporter.idle();
        if (name === 'export.compile' && outcome.ok) {
          const digest = outcome.value.data['result'] as { readonly jobId: string };
          const job = await exporter.settled(digest.jobId);
          if (job.state.kind === 'failed') {
            outcome = { ok: false, error: { code: 'internal', message: job.state.failures.map((failure) => failure.message).join('; '),
              target: name, correctiveHint: 'Check the export folder and compile again.', details: { job } } };
          } else {
            outcome = { ...outcome, value: { ...outcome.value, data: { ...outcome.value.data, job } } };
          }
        }
        if (harness.log.length !== before || outcome.ok) await saved(before, () => folder.persist());
        await folder.persistCoherence();
        return outcome;
      },

      async callConfirmedTimeline(name, callId, params, turnId) {
        // Taken before anything can throw or refuse, so the proposal is consumed on every path out of this call.
        const approved = takeTimelineApproval(callId);
        if (folder.changed) throw folder.stoppedError(false);
        await folder.refreshAssets();
        const turn = externalTurn(turnId);
        const before = harness.log.length;
        const result = await folder.applyTimeline(
          (): TimelineApplied<ToolOutcome> => {
            let proposal = approved;
            if (proposal === undefined) {
              // A direct session caller has no separate check: stage and apply in the same synchronous turn, with no dialog in between.
              const staged = harness.timelineStage(params as Readonly<Record<string, unknown>>);
              if (!staged.ok) return { installed: false, outcome: { ok: false, error: staged.error } };
              proposal = staged.value;
            }
            const outcome = window.within('mcp', () =>
              harness.call({ name, callId, params, proposal }, { turnId: turn, permission: { confirmed: true } }),
            );
            // A refusal is the harness's, and the bus applies nothing before it decides: the folder writes nothing for it.
            return { installed: outcome.ok, outcome };
          },
        );
        harness.endTurn(turn);
        if (result.status === 'persisted') {
          // Announced only once the read-back agreed: a host is told what is on disk, never what was meant.
          const rows = harness.log.entries().slice(before);
          const change = changeOf(state, rows);
          if (change.updated.length > 0 || change.listChanged) changes.emit(change);
        }
        return result;
      },

      releaseConfirmation: releaseTimelineApproval,

      check(name, params, round) {
        // A folder that changed stops every write (callConfirmed), so a write is refused here, as the accept would refuse it, and no
        // question is asked for it.
        if (folder.changed && changesProject(name)) {
          if (round !== undefined) releaseTimelineApproval(round.callId);
          return notMadeError(name, folder.stoppedError(false));
        }
        // An apply whose brief is gone, expired or stale is refused before the host is asked to confirm a text that could not be written, and
        // before the placement checks, so the refusal says the brief is stale and not that the text no longer fits.
        const stale = typeof params === 'object' && params !== null
          ? briefRefusal(briefs, name, params as Record<string, unknown>, state, harness.withheld(name))
            ?? (name === 'synopsis.apply' ? synopsisBriefRefusal(briefs, params as Record<string, unknown>, state, harness.withheld(name)) : undefined)
            ?? (name === 'prompt.apply' ? promptBriefRefusal(briefs, params as Record<string, unknown>, state, harness.withheld(name)) : undefined)
            ?? (name === 'continuity.apply' ? continuityBriefRefusal(briefs, params as Record<string, unknown>, state, harness.withheld(name)) : undefined)
            ?? (name === 'coherence.apply' ? coherenceBriefRefusal(briefs, params as Record<string, unknown>, state, harness.withheld(name)) : undefined)
          : undefined;
        if (stale !== undefined) return stale;
        if (name === 'timeline.edit') {
          // A check with no round stages nothing: there is no confirmation to hold a proposal for.
          if (round === undefined) {
            const staged = harness.timelineStage(params as Readonly<Record<string, unknown>>);
            return staged.ok ? undefined : staged.error;
          }
          const at = now().getTime();
          // A fresh request always stages from the live state. An accept reuses only its own earlier proposal; staging
          // again here would re-base it over another confirmation accepted while this one waited.
          if (round.accepted) {
            if (timelineApprovals.get(round.callId, at) !== undefined) return undefined;
            // The proposal expires just before the sealed confirmation state (mint comes after this check). An accept in that gap must
            // not stage afresh from live state: only a fresh round may do that, after its own check has run.
            return {
              code: 'revision-conflict',
              message: 'the timeline edit confirmation is no longer available, so the edit was not made',
              correctiveHint: 'make the timeline edit again and confirm it within 30 minutes',
              target: name,
            };
          }
          const staged = harness.timelineStage(params as Readonly<Record<string, unknown>>);
          if (!staged.ok) {
            releaseTimelineApproval(round.callId);
            return staged.error;
          }
          timelineApprovals.set(round.callId, staged.value, at + ROUND_TTL_SECONDS * 1000, at);
          return undefined;
        }
        // A plan of one step is checked by the tool's own prepare, with no effect (plan.ts), which is the check the accept runs first. A step
        // is deferred only when an earlier step may create what it names, and a plan of one has none, so a refusal here is final.
        const preflight = harness.previewPlan({ steps: [{ tool: name, params, expect: 'the call as the host asked it' }] });
        if (!preflight.ok) return preflight.error;
        const step = preflight.value.steps[0];
        if (step?.status === 'refused') return step.error;
        // An export's gates are the exporter's, and they run at apply, after the writer is asked. Here they run with nothing reserved or
        // written, so a compile that would be refused (a screenplay format with no scene, say) is refused before the dialog.
        const dispatch = exportDispatchOf(step?.preview);
        return dispatch === undefined ? undefined : exporter.refusalOf(state, dispatch, now().getTime());
      },

      refreshAssets: () => folder.refreshAssets(),
      timeline: (options) => folder.timeline(options),
      timelineCsv: (options) => folder.timelineCsv(options),
      persist: () => folder.persist(),
      async reload() {
        const changed = await folder.reload();
        if (!changed) return false;
        // The stopped writer a drift was announced for is open again, so a later change stops the writes and is announced on its own.
        announcedStop = undefined;
        // The folder changed under a host that asked to be told: its resources are the project as the server holds it now, so it reads
        // them again. This is not a drift — the writes are open — so the notice is the plain one a write's change gets.
        changes.emit({ updated: [], listChanged: true });
        return true;
      },
      async verifyFolder() {
        await folder.verifyFolder();
        sayDrift();
      },
      close: () => folder.close(),
      releaseLockSync: () => folder.releaseLockSync(),
    };
  } catch (error) {
    await folder.close();
    throw error;
  }
}
