/**
 * The story part controls of the inspector: the Story part select that SceneMetaSection embeds in a scene's declarations,
 * and FolderPartSection, a folder's own declaration which every scene under it inherits unless it declares one itself
 * (coherence.md §5.2.2). Both write the scene metadata through the command bus.
 */
import { select, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { STORY_PARTS, type DeclaredStoryPart, type ScenePatch } from '@caotang/bus';
import { isolate } from '@caotang/i18n';
import type { TreeNode } from '@caotang/store';
import { succeeded } from '../actions.js';
import { inheritedStoryPart, inheritedStoryPartOf, sceneMetaOf, storyPartLabel } from '../../app/findings-model.js';
import type { ProjectSession } from '../../app/session.js';
import { useReport, useSession } from '../shared.js';

/* lingui-set comment="Names, titles, notes and thread handles are writer content. kind is a stored document or knowledge-relation token; count is the number of mentions." */

/**
 * The Story part select (coherence.md §5.2.2). "Inherit" writes `null` and names the part it returns to; "Main story" is a
 * declaration of its own, so it overrides a prologue or epilogue folder above without moving the node.
 */
export function StoryPartSelect({ session, node }: { session: ProjectSession; node: TreeNode }): ReactNode {
  useSession(session);
  useLingui();
  const report = useReport();
  const file = session.coherenceFile();
  const meta = sceneMetaOf(file, node.id);
  // The main story is declared with its own mark (`mainStory`), beside the two parts `storyPart` holds (timeline.md §2.3).
  const declared = meta.storyPart ?? (meta.mainStory === true ? 'main' : undefined);
  const inherited = storyPartLabel(inheritedStoryPartOf(session.state, file, node.id));
  const change = (value: string): void => {
    const patch: ScenePatch =
      value === ''
        ? { storyPart: null, mainStory: null }
        : value === 'main'
          ? { storyPart: null, mainStory: true }
          : { storyPart: value as DeclaredStoryPart, mainStory: null };
    succeeded(session.dispatch('coherence.setSceneMeta', { docId: node.id, patch }), report);
  };
  const coveredBy = declared === undefined ? inheritedStoryPart(session.state, file, node.id) : undefined;
  return (
    <>
      <label className="scene-field">
        <span><Trans>Story part</Trans></span>
        <select aria-label={t`Story part`} data-testid="story-part" value={declared ?? ''} onChange={(event) => change(event.target.value)}>
          <option value="">{node.type === 'folder' ? t`Inherit the part of the folder above (${{ part: inherited }})` : t`Inherit this folder’s part (${{ part: inherited }})`}</option>
          <option value="main">{storyPartLabel('main')}</option>
          {STORY_PARTS.map((part) => <option key={part} value={part}>{storyPartLabel(part)}</option>)}
        </select>
      </label>
      <p className="field-note" data-testid="story-part-note">{storyPartNote(node, coveredBy)}</p>
    </>
  );
}

/**
 * The line under the Story part select (coherence.md §5.2.2): which folder's part covers a node that declares none, else what a
 * declaration does here.
 */
function storyPartNote(node: TreeNode, coveredBy: { readonly part: string; readonly folderTitle: string } | undefined): string {
  if (coveredBy !== undefined) {
    const folder = isolate(coveredBy.folderTitle);
    const part = coveredBy.part;
    return t({
      message: select(part, {
        prologue: `Covered by the folder “${folder}”, which is declared prologue.`,
        epilogue: `Covered by the folder “${folder}”, which is declared epilogue.`,
        other: `Covered by the folder “${folder}”, which is declared the main story.`,
      }),
      comment: 'The value is the title of the folder above the scene; the choice is the story part that folder declares.',
    });
  }
  return node.type === 'folder'
    ? t`A part declared here covers the scenes inside, unless a scene declares its own. A long jump into the epilogue or out of the prologue is never reported as a gap.`
    : t`A long jump into the epilogue or out of the prologue is never reported as a gap.`;
}

/** A folder's own declarations: its part, which every scene under it inherits unless it declares one itself. */
export function FolderPartSection({ session, node }: { session: ProjectSession; node: TreeNode }): ReactNode {
  useLingui();
  return (
    <section className="inspector-section folder-part" aria-label={t`Story part`} data-testid="folder-story-part">
      <StoryPartSelect session={session} node={node} />
    </section>
  );
}
