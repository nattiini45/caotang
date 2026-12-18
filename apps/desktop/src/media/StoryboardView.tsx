/**
 * The storyboard view — storyboard.md §3. A folder marked `kind: 'storyboard'` renders as a board of shot cards in shot mode
 * (the board itself, with its cards and shot editor, is in `shot-board/`). The Prompt pack tab is the video prompt pack
 * panel over the same shots. The board's changes go through `commitShotCommand` (commit.ts); a new card is a
 * `binder.create`, a reorder a `binder.move` (by the Earlier and Later buttons, or by dragging a card), and the fields a
 * `shot.setMeta`. A picture is added by `shot.importImage` (`importImage` on the ports), and the files of a drop on the
 * board, not on a card, by one `shot.importImages` (`importImages`), each on the shot its file name numbers
 * (storyboard.md §6). The fields are edited only when the App supplies a `commitShot` port, because a field editor that
 * could not save would be a lie.
 */

import { accessibleText } from '../i18n/accessible-text.js';
import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type KeyboardEvent, type ReactNode } from 'react';

import type { TreeNode } from '@caotang/store';

import type { ZoomLevel } from '../app/corkboard-model.js';
import type { ProjectSession } from '../app/session.js';
import { radioStep } from '../components/radio-keys.js';
import { LazyBoundary, lazyView } from '../components/lazy-view.js';
import type { MediaPorts } from './ports.js';
import { ShotBoard } from './shot-board/ShotBoard.js';
import type { PromptFocus } from './shot-board/ShotEditor.js';

export type { PromptFocus } from './shot-board/ShotEditor.js';

/* lingui-set comment="The storyboard board. Interpolated values: title is the writer's own title; number is a shot number; value is a stored field value; animatic is a length line; used, limit and the counts are numbers." */
// The prompt pack carries the video prompt packages, so its code loads when the tab is first opened, not with the board.
const PromptPackPanel = lazyView(() => import('./PromptPackPanel.js').then((module) => ({ default: module.PromptPackPanel })));

export interface StoryboardViewProps {
  readonly session: ProjectSession;
  /** The storyboard folder. */
  readonly node: TreeNode;
  readonly ports?: MediaPorts;
  /** The card size, which the corkboard shares (ui-modules §3.2). Absent: the board keeps the size it chose itself. */
  readonly zoom?: ZoomLevel;
  readonly onZoom?: (zoom: ZoomLevel) => void;
  /** Sends a request to the agent. The empty board's derive action uses it (storyboard.md §3.1). Absent: the action is not offered. */
  readonly onAgentIntent?: (intent: string) => void;
}

type Tab = 'board' | 'pack';

/** The board and the prompt pack, in the order the radio group has them. The visible words are the names (WCAG 2.5.3). */
const TABS: readonly Tab[] = ['board', 'pack'];

const TAB_LABEL: Readonly<Record<Tab, string>> = {
  get board() {
    return t`The shots as cards`;
  },
  get pack() {
    return t`The shots as a video prompt pack`;
  },
};

export function StoryboardView({ session, node, ports, zoom, onZoom, onAgentIntent }: StoryboardViewProps): ReactNode {
  useLingui();
  const [tab, setTab] = useState<Tab>('board');
  const [focus, setFocus] = useState<PromptFocus | null>(null);
  /** The arrow keys move the choice and the focus with it, as the centre switch does (the WAI-ARIA radio pattern). */
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const next = radioStep(TABS, tab, event.key);
    if (next === null) return;
    event.preventDefault();
    setTab(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  };
  return (
    <section className="media-view sb-view" aria-label={accessibleText(t`Storyboard: ${{ title: isolate(node.title) }}`)}>
      <header className="media-head">
        <div>
          <p className="eyebrow"><Trans>Storyboard</Trans></p>
          <h2 className="media-title">{node.title}</h2>
        </div>
        <div role="radiogroup" aria-label={t`Storyboard view`} className="segmented" onKeyDown={onTabKey}>
          {TABS.map((item) => (
            <button
              key={item}
              type="button"
              role="radio"
              data-tab={item}
              aria-checked={tab === item}
              tabIndex={tab === item ? 0 : -1}
              title={TAB_LABEL[item]}
              className="segmented-item"
              onClick={() => setTab(item)}
            >
              {item === 'board' ? t`Board` : t`Prompt pack`}
            </button>
          ))}
        </div>
      </header>
      {tab === 'board' ? (
        <ShotBoard session={session} folder={node} ports={ports} focus={focus} zoom={zoom} onZoom={onZoom} onAgentIntent={onAgentIntent} />
      ) : (
        <LazyBoundary label={t`the prompt pack`}>
          <PromptPackPanel
            session={session}
            folder={node}
            ports={ports}
            onFix={(shotId, key, vendor) => {
              setFocus({ shotId, key, ...(vendor === undefined ? {} : { vendor }) });
              setTab('board');
            }}
          />
        </LazyBoundary>
      )}
    </section>
  );
}

