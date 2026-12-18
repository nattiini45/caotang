/**
 * The screenplay view's side panel (screenplay.md §3): the readout of pages, scene headings and characters, the list of
 * scenes that jump the Source tab to a heading, the cued characters and their spelling groups, the shots folder or the
 * derive offer, and the reader's notices. It writes nothing; each action calls back into ScreenplayView.
 */

import { formatterLocale } from '../../i18n/format-locale.js';
import { isolate, listFormat } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import type { ReactNode } from 'react';

import type { TreeNode } from '@caotang/store';

import { deriveIntentOf } from '../storyboard-model.js';
import type { ScreenplayModel } from '../screenplay-model.js';

/* lingui-set comment="The screenplay view. Interpolated values: title is the writer's own title; names lists character spellings the writer wrote; pages, minutes and chords are a page count, minutes and a key range." */
export interface ScreenplaySideProps {
  readonly model: ScreenplayModel;
  readonly node: TreeNode;
  /** The storyboard folder this scene's shots live in, when one exists (storyboard.md §2.1). */
  readonly shotsFolder: TreeNode | undefined;
  /** Sends a request to the agent; absent: the derive offer is not shown. */
  readonly onAgentIntent?: (intent: string) => void;
  /** Jumps the Source tab to the scene heading at this index of the model's scenes. */
  readonly onJumpToScene: (index: number) => void;
}

export function ScreenplaySide({ model, node, shotsFolder, onAgentIntent, onJumpToScene }: ScreenplaySideProps): ReactNode {
  useLingui();
  const { readout } = model;
  return (
    <aside className="sp-side" aria-label={t`Scene navigator and checks`}>          <dl className="sp-readout">
            <div>
              <dt><Trans>Pages</Trans></dt>
              <dd>{readout.pages}</dd>
            </div>
            <div>
              <dt><Trans>Scene headings</Trans></dt>
              <dd>{readout.scenes}</dd>
            </div>
            <div>
              <dt><Trans>Characters cued</Trans></dt>
              <dd>{readout.characters}</dd>
            </div>
          </dl>

          <section className="inspector-section">
            <h3 className="field-label"><Trans>Scenes in this document</Trans></h3>
            {model.scenes.length === 0 ? (
              <p className="muted"><Trans>No scene heading yet. A heading starts with INT. or EXT.</Trans></p>
            ) : (
              <ol className="sp-scenes">
                {model.scenes.map((scene) => (
                  <li key={scene.index}>
                    <button type="button" className="sp-scene-link" onClick={() => onJumpToScene(scene.index)}>
                      {scene.heading}
                      {scene.sceneNumber === null ? null : <span className="sp-scene-number"> #{scene.sceneNumber}</span>}
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section className="inspector-section">
            <h3 className="field-label"><Trans>Characters</Trans></h3>
            {model.cues.length === 0 ? (
              <p className="muted"><Trans>No character is cued yet.</Trans></p>
            ) : (
              <ul className="keyword-list" aria-label={t`Characters cued in this scene`}>
                {model.cues.map((name) => (
                  <li key={name} className="chip chip-label">
                    {name}
                  </li>
                ))}
              </ul>
            )}
            {model.spellingGroups.map((group) => (
              <p key={group.key} className="field-note">
                {t`${{ names: listFormat(formatterLocale()).format(group.spellings.map((spelling) => `“${isolate(spelling)}”`)) }} are cued as one character. Use one spelling.`}
              </p>
            ))}
          </section>

          {/* The shots of this scene. Derive makes its storyboard folder, so it is offered only while the scene has none (storyboard.md §2.1). */}
          {shotsFolder !== undefined ? (
            <section className="inspector-section" aria-label={t`Shots of this scene`}>
              <h3 className="field-label"><Trans>Shots</Trans></h3>
              <p className="muted">{t`Its shots are in “${{ title: isolate(shotsFolder.title) }}”.`}</p>
            </section>
          ) : onAgentIntent === undefined ? null : (
            <section className="inspector-section" aria-label={t`Shots of this scene`}>
              <h3 className="field-label"><Trans>Shots</Trans></h3>
              <p className="muted"><Trans>The agent can draft this scene’s shots from its script. They land in a new storyboard named for the scene.</Trans></p>
              <button type="button" className="button" onClick={() => onAgentIntent(deriveIntentOf(node))}>
                <Trans>Derive shots from this scene</Trans>
              </button>
            </section>
          )}

          {model.notices.length === 0 ? null : (
            <section className="inspector-section">
              <h3 className="field-label"><Trans>The reader kept these as written</Trans></h3>
              <ul className="findings">
                {model.notices.map((notice) => (
                  <li key={notice}>{notice}</li>
                ))}
              </ul>
            </section>
          )}
    </aside>
  );
}
