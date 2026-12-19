/** The shapes a project session is made from and hands out (session.ts): its options, and the records its readers get back. */

import type { DeterministicCheckId } from '@caotang/coherence';
import type { CommandError, CommandName } from '@caotang/bus';
import type { PermissionRule, ProjectState, RetentionConfig, RuntimeStore, SessionRecord } from '@caotang/store';
import type { HarnessOptions, McpReadHook, ModelHook } from '@caotang/harness';
import type { McpClient } from '@caotang/mcp-client';
import type { SkillState } from '@caotang/skills';
import type { StoredExtension } from './extensions-commands.js';
import type { ElicitationStore } from './elicitation.js';
import type { ReviewProviders } from './coherence-review.js';
import type { ProjectAssets } from './project-assets.js';
import type { MacroReviews } from './macro-reviews.js';
import type { ScopedRules } from './scoped-rules.js';
import type { SkillReviews } from './skill-reviews.js';
import type { DirectoryHandleLike } from './fs-access.js';
import type { Shadow } from './persistence-plan.js';
import type { SaveChannel } from './save-channel.js';

/** A dispatch that returned an error: the command, who issued it, and the error's code. */
export interface RejectedDispatch {
  readonly command: CommandName;
  readonly issuedBy: 'user' | 'agent';
  readonly code: CommandError['code'];
}

/** The body this session last stored for a document, and the revision the store gave that write. */
export interface WrittenBody {
  readonly body: string;
  readonly revision: number;
}

/**
 * What the browser says about this project's storage (ui-modules §5.3). `persisted` is `null` until the browser has
 * answered, and the two estimates are `null` where the browser does not give them. Mirrored here for the UI; the
 * browser's own API is authoritative.
 */
export interface Durability {
  readonly persisted: boolean | null;
  readonly usage: number | null;
  readonly quota: number | null;
}

/**
 * The copy of a project folder that this session last loaded from the folder or saved to it, with the folder it was in: the folder's
 * `caotang.json` text, the body nodes it named, and the digest of every document and codex file it held then, with the title each of those
 * files had. A copy is a baseline for that folder only: a save into any other folder has none to compare with (lifecycle `saveFolder`).
 */
export interface FolderBaseline {
  readonly folder: DirectoryHandleLike;
  readonly manifestText: string;
  readonly documentIds: readonly string[];
  /** The digest of each document and codex file, by path, as the folder held it when this copy was taken (folder-digests.ts). */
  readonly digests: ReadonlyMap<string, string>;
  /** The title each of those files had, by the id its name carries, so a change to a file this copy no longer holds is still named. */
  readonly titles: ReadonlyMap<string, string>;
}

export interface SessionOptions {
  readonly sessionLog?: {
    read(): Promise<SessionRecord[]>;
    append(record: SessionRecord): Promise<void>;
  };
  readonly saveChannels?: readonly SaveChannel[];
  readonly store: RuntimeStore;
  readonly projectId: string;
  readonly state: ProjectState;
  /** What the store is known to hold for this project. `null` means "nothing yet": the first pass writes everything. */
  readonly shadow: Shadow | null;
  /** The autosave debounce, from the writer's settings (ui-modules §5.1). Defaults to the spec's 800 ms. */
  readonly debounceMs?: number;
  /** The snapshot retention limits (command-bus §5.1). Defaults to 100 checkpoints kept for 30 days. */
  readonly retention?: RetentionConfig;
  /** Runs once, when the session has closed. The lifecycle gives the project's lease back here (project-lease.ts). */
  readonly onClosed?: () => void;
  /** The project's asset store, when the page already holds one for this project (lifecycle.ts). A new one is made otherwise. */
  readonly assets?: ProjectAssets;
  /** The app's MCP client (extensibility §3). With it, `tool.search` searches its servers and `mcp.invoke` reaches a loaded tool. */
  readonly mcp?: { readonly client: McpClient };
  /** The skills of the writer's enabled extensions, as harness states (extensions.md §5). Read at each turn; absent, no extension skill is offered. */
  readonly extensionStates?: () => readonly SkillState[];
  /** The installed extensions, for the carried notices of extensions.md §7. Read at each call; absent, every carried bundle is unreviewed. */
  readonly installedExtensions?: () => readonly StoredExtension[];
  /** The app's elicitation store: a server's mid-call question surfaces here as a card, and the writer's answer goes back. */
  readonly elicitation?: ElicitationStore;
  readonly mcpHooks?: (projectId: string) => readonly McpReadHook[];
  readonly modelHooks?: (projectId: string) => readonly ModelHook[];
  /** The asset ids under the project's `assets/` folder, read at each call for the image check (storyboard.md §4). Absent, none are present. */
  readonly presentAssets?: () => ReadonlySet<string>;
  /** What the agent's coherence tools read from the app (`SessionCoherence`). Absent, every check runs and no review is wired. */
  readonly coherence?: SessionCoherence;
  /** The writer's reviews of this project's skills (skill-reviews.ts). Absent, no skill is reviewed, so the agent is told of none. */
  readonly skillReviews?: SkillReviews;
  readonly scopedRules?: ScopedRules;
  /** The writer's reviews of this project's macros (macro-reviews.ts). Absent, no macro is reviewed, so the agent is offered none. */
  readonly macroReviews?: MacroReviews;
  /** The writer's own agent rules, read at each call (Settings › Agent). Absent, the app has none. The project's rules are the project's own. */
  readonly appRules?: () => readonly PermissionRule[];
  /** A host-specific harness surface (the no-project home session). Ordinary projects leave this out. */
  readonly agentHarness?: {
    readonly additionalEntries?: HarnessOptions['additionalEntries'];
    readonly onlyTools?: HarnessOptions['onlyTools'];
    readonly asyncPorts?: HarnessOptions['asyncPorts'];
  };
}

/**
 * What the app tells a session's coherence tools, read at each call: the deterministic checks the writer has on (Settings ›
 * Coherence), and the providers a review's model comes from (no model when none is active).
 */
export interface SessionCoherence {
  readonly checks: () => readonly DeterministicCheckId[];
  /** The providers the review's model follows, read at each call; `activeCoherenceModel` turns them into the model once the harness is loaded. */
  readonly providers: ReviewProviders;
}
