/**
 * The ghost preview and review marks of the agent controller (agent.ts, "The ghost"): each drafted scene reaches the ghost region of
 * its document's editor, a card is approvable once each of its drafts has been on screen, and an approved draft's landing is told
 * to its editor once so it shows as review marks (editor-engine §8, §15).
 */
import type { GhostPreview } from '@caotang/editor/tiptap';
import type { AgentEvent } from '@caotang/harness';

import { AgentControllerBase } from './agent-base.js';
import { documentIdFor, draftCheckOf, type DraftCheck, type GhostView } from './agent-model.js';
import type { AgentApply, ReviewHold } from './agent-types.js';

export abstract class AgentGhosts extends AgentControllerBase {
  protected addGhost(event: Extract<AgentEvent, { type: 'ghost' }>): void {
    const docId = documentIdFor(this.session.state.manifest.tree, event.docTitle);
    const view: GhostView = {
      callId: event.callId,
      docTitle: event.docTitle,
      docId,
      text: event.text,
      words: event.words,
      cut: event.cut === true,
      ...(event.review !== undefined ? { review: event.review } : {}),
    };
    this.ghosts = [...this.ghosts, view];
    if (docId === null) return;
    // Open the draft's scene, so its ghost region is on screen to receive the text. A view change, never persisted.
    if (this.session.view.activeDocId !== docId) this.session.dispatch('view.setActiveDoc', { docId });
    this.deliverGhost(docId);
  }

  /**
   * A scene draft's text as the model writes it (agent-harness §8): it streams into the scene's ghost region, the first delta
   * empties the region, and the completed draft replaces the stream when its `ghost` event arrives. The scene is opened first,
   * as a completed draft opens it, so the region is on screen to receive the text. The stream is not the panel's text.
   */
  protected streamDraft(event: Extract<AgentEvent, { type: 'draft.delta' }>): void {
    const docId = documentIdFor(this.session.state.manifest.tree, event.docTitle);
    if (docId === null) return;
    if (this.session.view.activeDocId !== docId) this.session.dispatch('view.setActiveDoc', { docId });
    const ghost = this.editors.get(docId);
    if (event.start === true) {
      this.streams.set(docId, '');
      ghost?.clear();
    }
    if (event.delta === '') return;
    this.streams.set(docId, `${this.streams.get(docId) ?? ''}${event.delta}`);
    ghost?.append(event.delta);
  }

  /** Writes the streamed text of `docId` into its editor's ghost region, for a stream that started before the editor was mounted. */
  private deliverStream(docId: string): void {
    const ghost = this.editors.get(docId);
    const text = this.streams.get(docId);
    if (ghost === undefined || text === undefined || text === '') return;
    ghost.clear();
    ghost.append(text);
  }

  /** Writes the draft of `docId` into its editor's ghost region, when that editor is mounted. */
  private deliverGhost(docId: string): void {
    const ghost = this.editors.get(docId);
    const view = this.latestGhost(docId);
    if (ghost === undefined || view === undefined) return;
    ghost.clear();
    ghost.append(view.text);
    if (this.visibleDocs.has(docId)) this.previewed.add(view);
  }

  private latestGhost(docId: string): GhostView | undefined {
    return this.ghosts.findLast((view) => view.docId === docId);
  }

  /** The ghost of the document the editor shows has been mounted or re-mounted: hand it the current draft. */
  attachGhost(docId: string, ghost: GhostPreview): void {
    this.editors.set(docId, ghost);
    // A completed draft is shown in full; a draft still streaming shows what it has written so far.
    if (this.latestGhost(docId) === undefined) this.deliverStream(docId);
    else this.deliverGhost(docId);
    this.bump();
  }

  /** The editor for a document has gone. Its ghost is no longer reachable from here. */
  detachGhost(docId: string, ghost: GhostPreview): void {
    if (this.editors.get(docId) === ghost) this.editors.delete(docId);
    this.bump();
  }

  /**
   * The editor of `docId` is on screen, or is hidden (the corkboard is shown, or another scene is). A draft counts as on screen
   * only while its scene's editor is shown, and a draft that has been on screen while its card is shown counts as previewed.
   */
  setEditorVisible(docId: string, visible: boolean): void {
    if (visible) this.visibleDocs.add(docId);
    else this.visibleDocs.delete(docId);
    const view = this.latestGhost(docId);
    if (visible && view !== undefined && this.editors.has(docId)) this.previewed.add(view);
    this.bump();
  }

  /** Retires every draft: the ghost regions that hold one are emptied, and the drafts are forgotten. */
  protected clearGhosts(): void {
    for (const view of this.ghosts) {
      if (view.docId !== null) this.editors.get(view.docId)?.clear();
    }
    // A draft that streamed and was never staged (refused, or cut short by a stopped turn) leaves nothing behind.
    for (const docId of this.streams.keys()) this.editors.get(docId)?.clear();
    this.streams.clear();
    this.ghosts = [];
    this.previewed.clear();
    this.reviewedInDialog.clear();
  }

  /** The drafts about to land are remembered by scene, so the editor of each can tell this store change from an undo or a restore. */
  protected armDrafts(): void {
    for (const view of this.ghosts) {
      if (view.docId === null) continue;
      this.armed.set(view.docId, [...(this.armed.get(view.docId) ?? []), view.callId]);
      this.appliedIn.set(view.callId, this.runningTurnId);
    }
  }

  /** What the pending card's drafts need before approval, or `null` when no card waits. */
  protected draftCheck(): DraftCheck | null {
    if (this.pending === null) return null;
    const tree = this.session.state.manifest.tree;
    return draftCheckOf({
      card: this.pending.card,
      ghosts: this.ghosts,
      sceneOf: (ref) => {
        const docId = documentIdFor(tree, ref);
        if (docId === null) return null;
        const node = tree.find((candidate) => candidate.id === docId);
        return { docId, title: node?.title ?? ref, ...(node?.kind === undefined ? {} : { kind: node.kind }) };
      },
      onScreen: (docId) => this.visibleDocs.has(docId) && this.editors.has(docId),
      previewed: (view) => this.previewed.has(view),
      reviewedInDialog: (stepIndex) => this.pending !== null && this.reviewedInDialog.has(`${this.pending.card.revision}:${stepIndex}`),
    });
  }

  /**
   * The review view showed this step's diff at the pending card's current revision (issue #75), so the draft counts as previewed
   * without its scene having been opened. Keys die with the card revision they name, so an edit, which re-previews, no longer matches.
   */
  markReviewedInDialog(stepIndex: number): void {
    if (this.pending === null) return;
    const key = `${this.pending.card.revision}:${stepIndex}`;
    if (this.reviewedInDialog.has(key)) return;
    this.reviewedInDialog.add(key);
    this.bump();
  }

  /**
   * The editor of `docId` asks whether the store change it just saw is the landing of a draft the writer approved. It is, once: the
   * record is spent by the question, so an undo or a restore that follows is not mistaken for another apply. A scene drafted by
   * more than one step answers with those steps in order. The controller remembers only the step per document: `revision` is
   * echoed back as the caller passed it, never matched.
   */
  consumeApply(docId: string, revision: number): AgentApply | null {
    const waiting = this.armed.get(docId);
    const toolCallId = waiting?.shift();
    if (toolCallId === undefined) return null;
    if (waiting?.length === 0) this.armed.delete(docId);
    return { docId, revision, toolCallId };
  }

  /** The turn that made the step `toolCallId`, or `null` when the controller does not know it. */
  turnOf(toolCallId: string): string | null {
    return this.appliedIn.get(toolCallId) ?? null;
  }

  /** An open editor in review mode says what it holds marked, so a turn's card can show and resolve it. `null` when it goes. */
  setReview(docId: string, hold: ReviewHold | null): void {
    if (hold === null) this.reviewing.delete(docId);
    else this.reviewing.set(docId, hold);
    this.bump();
  }

  /**
   * Keeps (`accept`: nothing the store holds changes) or puts back (`reject`: the stored scenes change, as the writer's own edit) every
   * suggestion the turn left. Returns how many were resolved.
   */
  resolveReview(turnId: string, mode: 'accept' | 'reject'): number {
    let resolved = 0;
    for (const hold of this.reviewing.values()) resolved += hold.resolve(turnId, mode);
    return resolved;
  }
}
