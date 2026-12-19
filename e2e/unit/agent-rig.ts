/**
 * What the agent, task and media model specs share beyond fixtures.ts: the stand-ins for the page's `document` and `window`, the session
 * and controller the sample project runs in, the demo provider service, planner scripts, a recording ghost region and a gate a test
 * opens. Not a spec file: it is imported. It lives in e2e/unit because it imports app modules, which only this folder's Lingui
 * transform can load (playwright.config.ts).
 */

import { addDocument, type ProjectState, type RuntimeStore } from '../../packages/store/src/index.js';
import { isPlannerCall, userTextOf, type MockScript } from '../../packages/gateway/src/mock/index.js';
import type { GhostPreview } from '../../packages/editor/src/tiptap/index.js';
import type { McpClient } from '../../packages/mcp-client/src/index.js';
import { AgentController } from '../../apps/desktop/src/app/agent.js';
import { ProviderService } from '../../apps/desktop/src/app/providers.js';
import { ProjectSession } from '../../apps/desktop/src/app/session.js';

import { test } from './fixtures.js';

export type { Track } from './fixtures.js';

export const globals = globalThis as unknown as Record<string, unknown>;

/**
 * Stands an EventTarget in for `document` and `window` around the calling file's tests: a session registers its flush signals on both,
 * and a Node worker has neither. `restore` names more globals the file sets itself, put back with these after its last test.
 */
export function standInDomEvents(restore: readonly string[] = []): void {
  let previous: Map<string, unknown> | null = null;
  test.beforeAll(() => {
    previous = new Map(['document', 'window', ...restore].map((name) => [name, globals[name]]));
    globals['document'] = new EventTarget();
    globals['window'] = new EventTarget();
  });
  test.afterAll(() => {
    for (const [name, value] of previous ?? []) globals[name] = value;
  });
}

/** The provider services on the demo profile, with no network: the demo provider answers from its scripts. */
export async function demoProviders(): Promise<ProviderService> {
  return (await ProviderService.open({ db: null, vault: null })).service;
}

/**
 * The session and controller a spec's project runs in: a session over `state` in `store`, with no shadow copy, and a controller on
 * `providers`. `mcp` connects an MCP client to the session, as the app does for a project that has one.
 */
export function agentOn(
  state: ProjectState,
  store: RuntimeStore,
  providers: ProviderService,
  options: { readonly mcp?: McpClient } = {},
): { readonly session: ProjectSession; readonly controller: AgentController } {
  const session = new ProjectSession({
    store,
    projectId: state.manifest.project.id,
    state,
    shadow: null,
    ...(options.mcp === undefined ? {} : { mcp: { client: options.mcp } }),
  });
  return { session, controller: new AgentController(session, providers) };
}

/**
 * A screenplay scene in the manuscript, whose draft needs no preview before its card is approved (agent-model §5.2), so a test that
 * drafts it does not have to stand an editor in for it.
 */
export function addScreenplayScene(state: ProjectState, title: string): void {
  addDocument(state, { parentId: 'manuscript', title, kind: 'screenplay', body: '', now: new Date() });
}

export function idOfTitle(state: ProjectState, title: string): string {
  const node = state.manifest.tree.find((entry) => entry.title === title);
  if (node === undefined) throw new Error(`no node titled ${title}`);
  return node.id;
}

/**
 * Matches the planner request of the turn asked for `intent`. The mock gateway picks the first matching script and never consumes it,
 * so an unguarded planner match would answer every turn from one script.
 */
export const planner = (intent: string) => (req: Parameters<MockScript['match']>[0]): boolean => isPlannerCall(req) && userTextOf(req).includes(`Request: ${intent}`);

/** A plan of steps, as the planner's reply carries it. */
export const planOf = (...steps: readonly { tool: string; params?: Record<string, unknown>; expect: string }[]): string => JSON.stringify({ steps });

/** The planner's reply to `intent`: `content` as it is. */
export function plannerReply(intent: string, content: string): MockScript {
  return { match: planner(intent), respond: () => ({ content }) };
}

/**
 * Approves every card the controller shows, once each, and counts the approvals in `approvals`. A screenplay scene lets the approval
 * through without a draft preview. Returns the unsubscribe.
 */
export function autoApprover(controller: AgentController, approvals: { count: number } = { count: 0 }): () => void {
  let lastPending = false;
  return controller.subscribe(() => {
    const snapshot = controller.snapshot();
    if (!snapshot.busy) return;
    if (snapshot.pending === null) {
      lastPending = false;
      return;
    }
    if (lastPending || !snapshot.approvable) return;
    lastPending = true;
    approvals.count += 1;
    Promise.resolve().then(() => controller.answer({ action: 'approve' }));
  });
}

/** A ghost region that keeps what the controller writes into it, standing in for the editor's own ghost preview. */
export function recordingGhost(): GhostPreview & { written(): string } {
  let text = '';
  const region = {
    clear(): void {
      text = '';
    },
    append(delta: string): void {
      text += delta;
    },
    written: (): string => text,
  };
  return region as unknown as GhostPreview & { written(): string };
}

/** Puts a recording ghost region for `docId` on screen, as the editor does when the scene is open, and returns it. */
export function showGhost(controller: AgentController, docId: string): ReturnType<typeof recordingGhost> {
  const region = recordingGhost();
  controller.attachGhost(docId, region);
  controller.setEditorVisible(docId, true);
  return region;
}

/**
 * Leaves in `factory` the app database an older build made at `version`: the stores it had (those in `byProject` indexed by project)
 * and `rows`, by store, as that build wrote them.
 */
export async function olderAppDb(
  factory: IDBFactory,
  version: number,
  stores: { readonly plain: readonly string[]; readonly byProject?: readonly string[] },
  rows: Readonly<Record<string, readonly unknown[]>>,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = factory.open('caotang-app', version);
    request.onupgradeneeded = () => {
      for (const name of stores.plain) request.result.createObjectStore(name, { keyPath: 'key' });
      for (const name of stores.byProject ?? []) request.result.createObjectStore(name, { keyPath: 'key' }).createIndex('byProject', 'projectId');
    };
    request.onerror = () => reject(request.error ?? new Error(`could not seed version ${version}`));
    request.onsuccess = () => {
      const tx = request.result.transaction(Object.keys(rows), 'readwrite');
      for (const [name, values] of Object.entries(rows)) for (const value of values) tx.objectStore(name).put(value);
      tx.oncomplete = () => {
        request.result.close();
        resolve();
      };
      tx.onabort = () => reject(tx.error ?? new Error(`could not seed the rows of version ${version}`));
    };
  });
}

/** The stores every app database since version 2 has, without an index. */
export const PLAIN_APP_STORES = ['kv', 'editor-history', 'editor-history-meta'] as const;

/** A promise a test holds shut and opens from outside, so what awaits `opened` goes on only then. */
export function gate(): { readonly opened: Promise<void>; readonly open: () => void } {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open: () => open() };
}
