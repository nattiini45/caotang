/**
 * The reader for each tool's preview (agent-harness §3 rows 7, 9 and 13): the map from a tool name to the function that reads its
 * preview into the card's view, the one step-preview entry point, and the refusal sentence a refused step carries. Part of the
 * plan-preview model (plan-preview.ts); the shapes live in views.ts and the words in words.ts.
 */
import { t } from '@lingui/core/macro';
import { refusalSentence, wordDiff, type ComicPreview, type TimelineCardRow, type TimelineDeltaFinding } from '@caotang/harness';
import type { MessageRef } from '@caotang/i18n';
import { isRecord } from '@caotang/ids';
import type { ProjectState } from '@caotang/store';
import { renderRef } from '../../i18n/render-ref.js';
import type { CodexPreviewEntry, NotesPreviewView, ReviewPreviewDocument, ShotPreviewRow, StepPreviewView, SynopsisPreviewRow, TreePreviewRow } from './views.js';
import { changeWordsOf, createChangesOf, flagWords, numberOf, placeOf, textOf, textsOf, titleOf, transcriptionCostOf, transcriptionRouteOf, updateChangesOf, wordCount } from './words.js';

/* lingui-set comment="Interpolated values: parent, title, amount" */

type PreviewReader = (preview: Record<string, unknown>, state: ProjectState, pictureNames: ReadonlyMap<string, string>) => StepPreviewView | undefined;

/**
 * The card's word-by-word difference of the old and the new text: the notes of a document, a memory note, or CAOTANG.md. Each tool
 * sends `{doc, before, after}` (agent-harness §3).
 */
const textDiff = (subject: NotesPreviewView['subject']): PreviewReader => (preview) => {
  if (typeof preview['before'] !== 'string' || typeof preview['after'] !== 'string') return undefined;
  return {
    kind: 'notes',
    subject,
    doc: textOf(preview['doc']),
    segments: wordDiff(preview['before'], preview['after']),
    wordsBefore: wordCount(preview['before']),
    wordsAfter: wordCount(preview['after']),
  };
};

/** A comic tool's preview: the native tool builds this closed, JSON-safe shape from the current project; writer content is rendered as text. */
const comic = (kind: ComicPreview['kind']): PreviewReader => (preview) => (preview['kind'] === kind ? (preview as unknown as ComicPreview) : undefined);

/** How each tool's preview is read into the card's view. A tool not here has nothing to show beyond its params. */
const PREVIEW_READERS: ReadonlyMap<string, PreviewReader> = new Map(Object.entries<PreviewReader>({
  'notes.replace': textDiff('notes'),
  'memory.write': textDiff('memory'),
  'instructions.propose': textDiff('instructions'),
  'comic.derive': comic('comic-derive'),
  'comic.letter': comic('comic-letter'),
  'comic.scriptFromPages': comic('comic-script-from-pages'),
  'synopsis.fill': (preview) => {
    if (!Array.isArray(preview['rows'])) return undefined;
    const rows = preview['rows'].filter(isRecord).map(
      (row): SynopsisPreviewRow => ({
        doc: textOf(row['doc']),
        action: row['action'] === 'create' ? 'create' : 'replace',
        synopsis: textOf(row['synopsis']),
        words: numberOf(row['words']),
      }),
    );
    return { kind: 'synopses', rows };
  },
  'codex.write': (preview, state, pictureNames) => {
    if (!Array.isArray(preview['entries'])) return undefined;
    const entries = preview['entries'].filter(isRecord).map(
      (entry): CodexPreviewEntry => ({
        name: textOf(entry['name']),
        action: entry['action'] === 'update' ? 'update' : 'create',
        // A create's fields sit beside its name, not in `changes`, so they are read off the entry (codex-write.ts createDiff).
        changes: entry['action'] === 'update' ? updateChangesOf(entry['changes'], pictureNames) : createChangesOf(entry, pictureNames),
        attached: textsOf(entry['attach']).map((id) => titleOf(state, id)),
        detached: textsOf(entry['detach']).map((id) => titleOf(state, id)),
        flags: textsOf(entry['flags']).map(flagWords),
      }),
    );
    return { kind: 'codex', entries };
  },
  'dialogue.draft': (preview) => {
    if (typeof preview['ink'] !== 'string') return undefined;
    return {
      kind: 'ink',
      container: textOf(preview['container']),
      ink: preview['ink'],
      newBeats: textsOf(preview['newBeats']),
      warnings: textsOf(preview['warnings']),
    };
  },
  'pictures.transcribe': (preview, _state, pictureNames) => {
    if (!Array.isArray(preview['pages']) || !isRecord(preview['estimate'])) return undefined;
    const estimate = preview['estimate'];
    const rawRoutes = isRecord(preview['routes']) ? preview['routes'] : {};
    const primary = transcriptionRouteOf(rawRoutes['primary']);
    if (primary === undefined) return undefined;
    const second = transcriptionRouteOf(rawRoutes['second']);
    const rawCosts = isRecord(preview['routeCosts']) ? preview['routeCosts'] : {};
    const primaryCost = transcriptionCostOf(rawCosts['primary']);
    const secondCost = transcriptionCostOf(rawCosts['second']);
    const rawSecond = isRecord(preview['secondRead']) ? preview['secondRead'] : undefined;
    const into = preview['into'];
    if (into !== 'new-document' && into !== 'searchable') return undefined;
    return {
      kind: 'transcription',
      into,
      language: textOf(preview['language'], 'en'),
      ...(rawSecond !== undefined && typeof rawSecond['profileId'] === 'string'
        ? { secondRead: { profileId: rawSecond['profileId'], ...(typeof rawSecond['model'] === 'string' ? { model: rawSecond['model'] } : {}) } }
        : {}),
      pages: preview['pages'].filter(isRecord).map((page) => {
        const assetId = textOf(page['assetId']);
        const file = textOf(page['file'], pictureNames.get(assetId) ?? assetId);
        return {
          assetId,
          title: typeof page['caption'] === 'string' && page['caption'].trim() !== '' ? page['caption'] : file,
          file,
          ...(typeof page['width'] === 'number' ? { width: page['width'] } : {}),
          ...(typeof page['height'] === 'number' ? { height: page['height'] } : {}),
        };
      }),
      batchSizes: Array.isArray(preview['batchSizes']) ? preview['batchSizes'].filter((size): size is number => typeof size === 'number') : [],
      warnings: textsOf(preview['warnings']),
      requests: numberOf(estimate['requests']),
      maxRequests: numberOf(estimate['maxRequests']),
      promptTokens: numberOf(estimate['promptTokens']),
      outputTokens: numberOf(estimate['outputTokens']),
      routes: { primary, ...(second === undefined ? {} : { second }) },
      routeCosts: {
        ...(primaryCost === undefined ? {} : { primary: primaryCost }),
        ...(secondCost === undefined ? {} : { second: secondCost }),
      },
    };
  },
  'coherence.review': (preview) => {
    if (!Array.isArray(preview['documents']) || !isRecord(preview['estimate'])) return undefined;
    const estimate = preview['estimate'];
    const documents = preview['documents'].filter(isRecord).map(
      (doc): ReviewPreviewDocument => ({
        title: textOf(doc['title']),
        tokens: numberOf(doc['tokens']),
        truncated: doc['truncated'] === true,
        left: [...textsOf(doc['codexDropped']), ...textsOf(doc['storyDropped'])],
      }),
    );
    return {
      kind: 'review',
      documents,
      extractCalls: numberOf(estimate['extractCalls']),
      verifyCallsAtMost: numberOf(estimate['verifyCallsAtMost']),
      totalTokensAtMost: numberOf(estimate['totalTokensAtMost']),
      maxFindings: numberOf(preview['maxFindings']),
      overGuard: preview['overGuard'] === true,
      prompt: textOf(preview['promptPreview']),
    };
  },
  'shots.derive': (preview) => {
    if (typeof preview['folder'] !== 'string' || !Array.isArray(preview['shots'])) return undefined;
    const shots = preview['shots'].filter(isRecord).map(
      (shot): ShotPreviewRow => ({
        number: numberOf(shot['number']),
        title: textOf(shot['title']),
        spec: textOf(shot['spec']),
      }),
    );
    return { kind: 'shots', folder: preview['folder'], shots, lines: textsOf(preview['lines']), notes: textsOf(preview['notes']) };
  },
  'timeline.edit': (preview) => {
    if (preview['kind'] !== 'timeline-edit' || !Array.isArray(preview['rows']) || !isRecord(preview['findingsDelta'])) return undefined;
    const delta = preview['findingsDelta'];
    const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0);
    const findings = (value: unknown): TimelineDeltaFinding[] =>
      Array.isArray(value) ? value.filter(isRecord).map((finding) => ({ checkId: textOf(finding['checkId']), severity: textOf(finding['severity']), message: textOf(finding['message']) })) : [];
    const rows = preview['rows'].filter(isRecord).map((row): TimelineCardRow => ({ node: textOf(row['node']), part: textOf(row['part']), field: textOf(row['field']), before: textOf(row['before']), after: textOf(row['after']) }));
    const resolved = findings(delta['resolved']);
    const added = findings(delta['added']);
    const omitted = count(preview['omittedRows']);
    return {
      kind: 'timeline-edit',
      rows,
      ...(omitted > 0 ? { omittedRows: omitted } : {}),
      findingsDelta: {
        resolved,
        added,
        resolvedCount: Math.max(count(delta['resolvedCount']), resolved.length),
        addedCount: Math.max(count(delta['addedCount']), added.length),
      },
    };
  },
  'binder.restructure': (preview) => {
    if (!Array.isArray(preview['tree'])) return undefined;
    const rows = preview['tree'].filter(isRecord).map((node): TreePreviewRow => {
      const after = isRecord(node['after']) ? node['after'] : {};
      const before = isRecord(node['before']) ? node['before'] : undefined;
      return {
        title: textOf(after['title']),
        change: changeWordsOf(textOf(node['change'])),
        from: before === undefined ? t`Not in the project yet` : placeOf(before),
        to: placeOf(after),
      };
    });
    return { kind: 'tree', lines: textsOf(preview['lines']), rows };
  },
}));

/**
 * The card's view of one step's preview, by tool. Undefined for a step whose preview the card does not draw (a read, or a
 * tool with nothing to show beyond its params), so the card shows its params as it always has. `pictureNames` maps each
 * picture's asset id to its file name, for a codex entry's visual references; a picture not in it is named as missing.
 */
export function stepPreviewOf(
  tool: string,
  preview: unknown,
  state: ProjectState,
  pictureNames: ReadonlyMap<string, string> = new Map(),
): StepPreviewView | undefined {
  return isRecord(preview) ? PREVIEW_READERS.get(tool)?.(preview, state, pictureNames) : undefined;
}

/**
 * Why Approve is off because a step was refused, in the words the preflight gave (the first refused step's message and its hint, as
 * two sentences), or undefined when no step was refused. The card shows it beside the disabled Approve, as well as on the step's own
 * row, since the writer looks at Approve to see what is stopping the plan.
 */
export function refusalReasonOf(
  steps: readonly {
    readonly status: string;
    readonly error?: {
      readonly message: string;
      readonly messageRef?: MessageRef;
      readonly correctiveHint?: string;
      readonly correctiveHintRef?: MessageRef;
    };
  }[],
): string | undefined {
  const refused = steps.find((step) => step.status === 'refused' && step.error !== undefined)?.error;
  if (refused === undefined) return undefined;
  // A bus refusal carries its sentence as a ref too; the English is the fallback for an old or untranslated id.
  const message = refused.messageRef === undefined ? refused.message : renderRef(refused.messageRef);
  const hint = refused.correctiveHintRef === undefined ? refused.correctiveHint : renderRef(refused.correctiveHintRef);
  return refusalSentence(message, hint);
}
