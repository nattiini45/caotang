/**
 * The plan card's step preview dispatcher: which preview renders for which step preview kind. A new preview
 * kind is one entry in the table; each preview is its own module under `previews/`. Used by `step-row.tsx`.
 */

import type { ReactNode } from 'react';

import type { PlanEdit, PlanStepView } from '@caotang/harness';

import type { ProjectSession } from '../../../../app/session.js';
import type { StepPreviewView } from '../../../../app/plan-preview.js';
import type { PlanStepCost, TranscriptionRouteChoice } from '../types.js';
import { ComicPreviewBlock } from './comic-preview.js';
import { ReviewPreviewBlock } from './review-preview.js';
import { CodexPreview, InkPreview, NotesPreview, ShotsPreview, SynopsesPreview, TreePreview } from './simple-previews.js';
import { TimelinePreviewBlock } from './timeline-preview.js';
import { TranscriptionPreviewBlock } from './transcription-preview.js';

export interface StepPreviewProps {
  readonly view: StepPreviewView;
  readonly cost?: PlanStepCost;
  readonly step: PlanStepView;
  readonly live: boolean;
  readonly session: ProjectSession | undefined;
  readonly transcriptionRoutes: readonly TranscriptionRouteChoice[];
  readonly onEdit: (edits: PlanEdit[]) => void;
}

type PreviewKind = StepPreviewView['kind'];
type PreviewOf<K extends PreviewKind> = Extract<StepPreviewView, { readonly kind: K }>;
type PreviewRenderer<K extends PreviewKind> = (view: PreviewOf<K>, props: StepPreviewProps) => ReactNode;
type PreviewRenderers = { readonly [K in PreviewKind]: PreviewRenderer<K> };

/** Which preview draws what a step will write (agent-harness §3, rows 7, 9 and 13), by preview kind. */
const PREVIEW_RENDERERS: PreviewRenderers = {
  review: (view, { cost }) => <ReviewPreviewBlock view={view} cost={cost} />,
  transcription: (view, { step, live, session, transcriptionRoutes, onEdit }) => (
    <TranscriptionPreviewBlock view={view} step={step} live={live} session={session} transcriptionRoutes={transcriptionRoutes} onEdit={onEdit} />
  ),
  'comic-derive': (view) => <ComicPreviewBlock view={view} />,
  'comic-letter': (view) => <ComicPreviewBlock view={view} />,
  'comic-script-from-pages': (view) => <ComicPreviewBlock view={view} />,
  'timeline-edit': (view) => <TimelinePreviewBlock view={view} />,
  notes: (view) => <NotesPreview view={view} />,
  shots: (view) => <ShotsPreview view={view} />,
  ink: (view) => <InkPreview view={view} />,
  synopses: (view) => <SynopsesPreview view={view} />,
  codex: (view) => <CodexPreview view={view} />,
  tree: (view) => <TreePreview view={view} />,
};

/** Calls the renderer for the view's own kind, so the row and the view it receives agree. */
function renderPreview<K extends PreviewKind>(kind: K, view: PreviewOf<K>, props: StepPreviewProps): ReactNode {
  return PREVIEW_RENDERERS[kind](view, props);
}

export function StepPreviewBlock(props: StepPreviewProps): ReactNode {
  return renderPreview(props.view.kind, props.view, props);
}
