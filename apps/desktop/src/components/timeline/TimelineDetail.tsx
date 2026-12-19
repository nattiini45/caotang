/**
 * The timeline's focused-scene panel ([timeline.md §4.2, §5.3, §9](docs/architecture/timeline.md)): the focused scene's accessible
 * name, the buttons that open it or its findings, its media and pictures, and the changes it can be given from the keyboard
 * (`SceneChanges`). With no focused scene, it shows the keyboard guidance.
 *
 * Nothing here writes to the project; every change goes through `SceneChanges` into the tray.
 */
/* lingui-set comment="The story timeline view. Interpolated values: title, label, name, part, count, number, scheduled, total, shown are writer text, part words or counts." */

import type { ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { CalendarLens, TimelineItem, TimelineLabels, TimelineModel } from '@caotang/timeline';

import type { BlockBox } from '../../app/timeline-model.js';
import type { PictureIndex } from '../../app/timeline-pictures.js';
import type { ProjectSession } from '../../app/session.js';
import { accessibleText } from '../../i18n/accessible-text.js';
import { SceneChanges } from './SceneChanges.js';
import { TimelineMedia } from './TimelineMedia.js';
import { ScenePictures, type OpenedPicture } from './TimelinePictures.js';
import type { Proposals } from './use-proposals.js';

export interface TimelineDetailProps {
  readonly session: ProjectSession;
  readonly assetsVersion: number;
  readonly language: string | undefined;
  readonly model: TimelineModel;
  readonly lens: CalendarLens;
  readonly labels: TimelineLabels;
  /** The focused scene, when the focused cell is one. */
  readonly item: TimelineItem | undefined;
  /** The focused block, when chapter or act zoom focuses one. */
  readonly block: BlockBox['block'] | undefined;
  readonly pictures: PictureIndex;
  readonly proposals: Proposals;
  readonly marked: ReadonlySet<string>;
  readonly announce: (text: string) => void;
  readonly onOpenDocument: (docId: string) => void;
  /** The Findings tab, on the focused scene's first finding group. */
  readonly onOpenItemFindings: (item: TimelineItem) => void;
  /** Chapter and act zoom: a block opens the scope it stands for. */
  readonly onZoomInto: (nodeId: string) => void;
  readonly onLightbox: (opened: OpenedPicture) => void;
  /** Alt+R: a new serial opens the form that places the scene some days after another. */
  readonly placeRequest: { readonly serial: number } | null | undefined;
}

/** The focused scene or block, its media and pictures, the keyboard guidance, and the changes panel. */
export function TimelineDetail({ session, assetsVersion, language, model, lens, labels, item, block, pictures, proposals, marked, announce, onOpenDocument, onOpenItemFindings, onZoomInto, onLightbox, placeRequest }: TimelineDetailProps): ReactNode {
  return (
    <div className="tl-detail" role="group" aria-label={t`The focused scene`} data-testid="timeline-detail">
      {item !== undefined ? (
        <>
          <p className="tl-detail-text">{accessibleText(item.a11yLabel)}</p>
          <button type="button" className="button" onClick={() => onOpenDocument(item.nodeId)}>
            <Trans>Open scene</Trans>
          </button>
          {item.findings.length > 0 ? (
            <button type="button" className="button" onClick={() => onOpenItemFindings(item)}>
              <Trans>Open in Findings</Trans>
            </button>
          ) : null}
          <TimelineMedia model={model} nodeId={item.nodeId} language={language} onOpen={onOpenDocument} />
          <ScenePictures session={session} version={assetsVersion} pictures={pictures.of(item.nodeId)} onOpen={onLightbox} />
        </>
      ) : block !== undefined ? (
        <>
          <p className="tl-detail-text">{accessibleText(block.label)}</p>
          <button type="button" className="button" onClick={() => onZoomInto(block.nodeId)}>
            <Trans>Zoom into this</Trans>
          </button>
        </>
      ) : (
        <>
          <p className="tl-detail-text muted">
            <Trans>Arrow keys move between scenes. Enter opens a scene, Space marks it, and F opens its findings. Alt and the arrow keys propose a new day.</Trans>
          </p>
          <TimelineMedia model={model} nodeId={undefined} language={language} onOpen={onOpenDocument} />
        </>
      )}
      <SceneChanges
        session={session}
        proposals={proposals}
        model={model}
        lens={lens}
        labels={labels}
        language={language}
        item={item}
        marked={marked}
        announce={announce}
        request={placeRequest}
      />
    </div>
  );
}
