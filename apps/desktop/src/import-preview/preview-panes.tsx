/** The import preview's panes and words (import-preview.md): the rule chips and destination, the vocabulary answers, the proposed binder and the virtualised text. */

/* lingui-set comment="Interpolated values: file is the imported file name; reason is the import failure message" */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';

import { folderAccessSupported } from '../app/fs-access.js';
import { nativeFoldersAvailable } from '../app/native-folders.js';
import { chordKey, keyFacts } from '../app/keymap.js';
import { InlineText } from '../components/shared.js';
import {
  estimateHeight,
  isExcluded,
  offsetsOf,
  visibleRange,
  type FieldTarget,
  type PreviewBlock,
  type PreviewEdits,
  type PreviewMarker,
  type PreviewNode,
  type PreviewSettings,
  type TreeRow,
  type ValueAnswer,
} from './model.js';
import type { ImportPreviewRequest } from './requests.js';

/** A field destination in the writer's interface language; the value stays the target id. */
export const FIELD_WORDS: Readonly<Record<FieldTarget, () => string>> = {
  synopsis: () => t`Synopsis`,
  keywords: () => t`Keywords`,
  status: () => t`Status`,
  label: () => t`Label`,
  notes: () => t`Notes`,
  pov: () => t`POV`,
  day: () => t`Day`,
  ignore: () => t`Ignore`,
};

/** A codex type in the writer's interface language, in the order the picker lists them; the value stays the type's id. */
export const CODEX_TYPE_WORDS = {
  character: () => t`Character`,
  location: () => t`Location`,
  object: () => t`Object`,
  lore: () => t`Lore`,
  subplot: () => t`Subplot`,
  other: () => t`Other`,
  source: () => t`Source`,
  term: () => t`Term`,
  authority: () => t`Authority`,
} as const;

/** A binder role or a split's kind, in the writer's interface language. */
const ROLE_WORDS: Readonly<Record<PreviewNode['role'] | PreviewMarker['kind'], () => string>> = {
  part: () => t`part`,
  chapter: () => t`chapter`,
  scene: () => t`scene`,
  text: () => t`text`,
  front: () => t`front matter`,
  back: () => t`back matter`,
  'back-matter': () => t`back matter`,
  container: () => t`container`,
};

export const PROJECT_NAME_MAX = 120;

export function importProjectName(source: ImportPreviewRequest['source']): string {
  const cap = (name: string): string => [...name.trim()].slice(0, PROJECT_NAME_MAX).join('');
  const named = cap(source.metadata?.().title ?? '');
  if (named !== '') return named;
  const base = cap(source.fileName.replace(/\.[^.]+$/, ''));
  return base === '' ? t`Untitled project` : base;
}

export function createsProject(destination: string): boolean {
  return destination === 'new-browser' || destination === 'new-folder';
}

/** Every value the documents give a field mapped to `target`. */
export function valuesFor(tree: readonly PreviewNode[], mapping: Readonly<Record<string, FieldTarget>>, target: FieldTarget): string[] {
  const keys = Object.entries(mapping)
    .filter(([, value]) => value === target)
    .map(([key]) => key);
  const out: string[] = [];
  const walk = (nodes: readonly PreviewNode[]): void => {
    for (const node of nodes) {
      for (const key of keys) {
        const raw = node.fields?.[key];
        if (typeof raw === 'string') out.push(raw);
        else if (raw !== undefined && raw[0] !== undefined) out.push(raw[0]);
      }
      walk(node.children ?? []);
    }
  };
  walk(tree);
  return out;
}

export function RuleChips({
  source,
  settings,
  onChange,
  destination,
  folders,
  onDestination,
  projectName,
  onProjectName,
  customCommit,
  fixed,
}: {
  source: ImportPreviewRequest['source'];
  settings: PreviewSettings;
  onChange: (id: string, value: string) => void;
  destination: string;
  folders: readonly { readonly id: string; readonly title: string }[];
  onDestination: (id: string) => void;
  projectName: string;
  onProjectName: (name: string) => void;
  customCommit: boolean;
  fixed?: 'research';
}): ReactNode {
  useLingui();
  const chips = source.chips();
  return (
    <div className="import-preview-chips" role="group" aria-label={t`Rules`}>
      {chips.map((chip) => (
        <label key={chip.id}>
          <span>{chip.label}</span>
          <select value={settings.chips[chip.id] ?? chip.value} onChange={(event) => onChange(chip.id, event.currentTarget.value)}>
            {chip.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      ))}
      {(
        <>
          <label>
            <span><Trans>Into</Trans></span>
            <select value={fixed === 'research' && destination === 'manuscript' ? 'research' : destination} onChange={(event) => onDestination(event.currentTarget.value === 'research' ? 'manuscript' : event.currentTarget.value)}>
              {customCommit ? <option value="manuscript"><Trans>This project</Trans></option> : fixed === 'research' ? <option value="research"><Trans>This project, Research</Trans></option> : <option value="manuscript"><Trans>This project, Manuscript (new folders at the end)</Trans></option>}
              {customCommit || fixed === 'research' ? null : folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  <Trans>This project, under “{{ title: folder.title }}”</Trans>
                </option>
              ))}
              <option value="new-browser"><Trans>A new project in this browser</Trans></option>
              {nativeFoldersAvailable() || folderAccessSupported() ? <option value="new-folder"><Trans>A new project in a folder…</Trans></option> : null}
            </select>
          </label>
          {createsProject(destination) ? (
            <label>
              <span><Trans>Project name</Trans></span>
              <input value={projectName} maxLength={PROJECT_NAME_MAX} placeholder={importProjectName(source)} onChange={(event) => onProjectName(event.currentTarget.value)} />
            </label>
          ) : null}
        </>
      )}
    </div>
  );
}

export function ValueAnswers({
  kind,
  values,
  terms,
  answers,
  onAnswer,
}: {
  kind: 'status' | 'label';
  values: readonly string[];
  terms: readonly { readonly id: string; readonly name: string }[];
  answers: Readonly<Record<string, ValueAnswer>>;
  onAnswer: (value: string, answer: ValueAnswer) => void;
}): ReactNode {
  useLingui();
  if (values.length === 0) return null;
  return (
    <ul className="import-preview-values" aria-label={kind === 'status' ? t`Status values the project does not have` : t`Label values the project does not have`}>
      {values.map((value) => {
        const answer = answers[value] ?? { action: 'ignore' };
        const current = answer.action === 'map' ? `map:${answer.termId}` : answer.action;
        return (
          <li key={value}>
            {kind === 'status' ? <Trans>“{value}” is not a status of this project:</Trans> : <Trans>“{value}” is not a label of this project:</Trans>}{' '}
            <select
              aria-label={kind === 'status' ? t`Status “${value}”` : t`Label “${value}”`}
              value={current}
              onChange={(event) => {
                const picked = event.currentTarget.value;
                onAnswer(value, picked === 'add' ? { action: 'add' } : picked === 'ignore' ? { action: 'ignore' } : { action: 'map', termId: picked.slice(4) });
              }}
            >
              <option value="add"><Trans>Add it to the vocabulary</Trans></option>
              {terms.map((term) => (
                <option key={term.id} value={`map:${term.id}`}>
                  <Trans>Use “{{ name: term.name }}”</Trans>
                </option>
              ))}
              <option value="ignore"><Trans>Ignore it</Trans></option>
            </select>
          </li>
        );
      })}
    </ul>
  );
}

export function BinderPane({
  readOnly,
  rows,
  tree,
  edits,
  selected,
  renaming,
  onSelect,
  onToggleCollapsed,
  onRename,
  onRenamed,
  onExclude,
  onMerge,
  onMove,
}: {
  readOnly: boolean;
  rows: readonly TreeRow[];
  tree: readonly PreviewNode[];
  edits: PreviewEdits;
  selected: string | null;
  renaming: string | null;
  onSelect: (id: string) => void;
  onToggleCollapsed: (id: string) => void;
  onRename: (id: string) => void;
  onRenamed: (id: string, title: string) => void;
  onExclude: (id: string) => void;
  onMerge: (id: string) => void;
  onMove: (id: string, by: -1 | 1) => void;
}): ReactNode {
  useLingui();
  const focusId = selected ?? rows[0]?.node.id ?? null;
  const items = useRef(new Map<string, HTMLLIElement>());

  const focusRow = (id: string): void => {
    onSelect(id);
    items.current.get(id)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>): void => {
    if (renaming !== null || event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement) return;
    // A key an input method is composing with is the input method's (i18n §7.3).
    if (event.nativeEvent.isComposing) return;
    const facts = keyFacts(event);
    const at = rows.findIndex((row) => row.node.id === focusId);
    const row = rows[at];
    if (row === undefined) return;
    const key = chordKey(facts.key, facts.code);
    const id = row.node.id;
    // Past either end the focus stays on this row.
    const go = (index: number) => (): void => focusRow(rows[index]?.node.id ?? id);
    const toggle = row.hasChildren ? (): void => onToggleCollapsed(id) : undefined;
    const withAlt = new Map<string, () => void>([['ArrowUp', () => onMove(id, -1)], ['ArrowDown', () => onMove(id, 1)]]);
    const plain = new Map<string, (() => void) | undefined>([
      ['ArrowDown', go(at + 1)],
      ['ArrowUp', go(at - 1)],
      ['Home', go(0)],
      ['End', go(rows.length - 1)],
      ['ArrowRight', toggle],
      ['ArrowLeft', toggle],
      ['F2', () => onRename(id)],
      [' ', () => onExclude(id)],
      ['m', facts.ctrl || facts.meta ? () => onMerge(id) : undefined],
    ]);
    // A read-only preview only moves the focus.
    if (readOnly && (facts.alt || key === 'F2' || key === ' ' || key === 'm')) return;
    const action = (facts.alt ? withAlt.get(key) : undefined) ?? plain.get(key);
    if (action === undefined) return;
    action();
    event.preventDefault();
  };

  return (
    <div className="import-preview-binder">
      <h3 id="import-preview-binder-label"><Trans>Binder (proposed)</Trans></h3>
      {readOnly ? null : <p className="import-preview-hint"><Trans>Arrows move, F2 renames, Space leaves out, Alt+arrows reorder, Ctrl+M merges with the next.</Trans></p>}
      <ul role="tree" aria-labelledby="import-preview-binder-label" className="import-preview-tree" onKeyDown={onKeyDown}>
        {rows.map((row) => {
          const { node } = row;
          const excluded = isExcluded(edits, tree, node.id);
          const canMerge = node.role === 'chapter' || node.role === 'part';
          return (
            <li
              key={node.id}
              ref={(element) => {
                if (element === null) items.current.delete(node.id);
                else items.current.set(node.id, element);
              }}
              role="treeitem"
              aria-level={row.level}
              aria-setsize={row.setSize}
              aria-posinset={row.position}
              aria-selected={node.id === selected}
              {...(row.hasChildren ? { 'aria-expanded': true } : {})}
              tabIndex={node.id === focusId ? 0 : -1}
              className={`import-preview-row is-${node.role}${excluded ? ' is-excluded' : ''}${node.id === selected ? ' is-selected' : ''}`}
              data-level={row.level}
              onClick={() => onSelect(node.id)}
              onDoubleClick={() => {
                if (!readOnly) onRename(node.id);
              }}
            >
              {readOnly ? null : <input type="checkbox" aria-label={t`Import ${{ title: node.title }}`} checked={!excluded} onChange={() => onExclude(node.id)} onClick={(event) => event.stopPropagation()} />}
              {renaming === node.id ? (
                <InlineText initial={node.title} label={t`Rename ${{ title: node.title }}`} onCommit={(title) => onRenamed(node.id, title)} onCancel={() => onRenamed(node.id, '')} />
              ) : (
                <span className="import-preview-title">{node.title}</span>
              )}
              <span className="import-preview-muted">
                {' '}
                {ROLE_WORDS[node.role]()} · {plural({ words: node.words }, { one: '# word', other: '# words' })}
              </span>
              {canMerge && !readOnly ? (
                <button type="button" className="button is-quiet" aria-label={t`Merge ${{ title: node.title }} with the next`} onClick={(event) => {
                  event.stopPropagation();
                  onMerge(node.id);
                }}>
                  <Trans>Merge</Trans>
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The text pane: only the blocks in view are rendered; the spacers above and below keep the scroll height of the whole. */
export function TextPane({
  readOnly,
  blocks,
  markers,
  scrollTo,
  onRemoveSplit,
  onAddSplit,
  onSelectBlock,
}: {
  readOnly: boolean;
  blocks: readonly PreviewBlock[];
  markers: readonly PreviewMarker[];
  scrollTo: { readonly block: number; readonly seq: number } | null;
  onRemoveSplit: (block: number) => void;
  onAddSplit: (block: number, kind: 'scene' | 'chapter') => void;
  onSelectBlock: (block: number) => void;
}): ReactNode {
  useLingui();
  const pane = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 480 });
  const [measured, setMeasured] = useState<ReadonlyMap<number, number>>(new Map());
  const observer = useRef<ResizeObserver | null>(null);
  const byBlock = useMemo(() => new Map(markers.map((marker) => [marker.blockIndex, marker] as const)), [markers]);
  const offsets = useMemo(() => offsetsOf(blocks.map((block, index) => measured.get(index) ?? estimateHeight(block) + (byBlock.has(index) ? 30 : 0))), [blocks, measured, byBlock]);
  const range = visibleRange(offsets, view.top, view.height);

  // One observer for the rendered rows: a row's real height replaces its estimate, so the spacers stay true as the writer scrolls.
  useEffect(() => {
    const watch = new ResizeObserver((entries) => {
      setMeasured((current) => {
        let next: Map<number, number> | null = null;
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset['block']);
          const height = (entry.target as HTMLElement).offsetHeight;
          if (Number.isNaN(index) || height === 0 || current.get(index) === height) continue;
          next ??= new Map(current);
          next.set(index, height);
        }
        return next ?? current;
      });
    });
    observer.current = watch;
    return () => watch.disconnect();
  }, []);

  // The pane's own size and scroll, so the window of rendered blocks follows it.
  useEffect(() => {
    const element = pane.current;
    if (element === null) return;
    const watch = new ResizeObserver(() => setView({ top: element.scrollTop, height: element.clientHeight }));
    watch.observe(element);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (scrollTo === null) return;
    const element = pane.current;
    if (element === null) return;
    element.scrollTop = offsets[scrollTo.block] ?? 0;
    // Only a new request scrolls; a re-measure must not pull the pane back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollTo]);

  const indices = Array.from({ length: Math.max(0, range.end - range.start) }, (_, offset) => range.start + offset);
  const rendered = indices.map((index) => {
    const block = blocks[index] as PreviewBlock;
    const marker = byBlock.get(index);
    return (
      <div
        key={index}
        data-block={index}
        className={`import-preview-block is-${block.kind}`}
        ref={(element) => {
          if (element !== null) observer.current?.observe(element);
        }}
      >
        {marker === undefined ? (
          index === 0 || readOnly ? null : (
            <div className="import-preview-gap">
              <button type="button" className="button is-quiet" onClick={() => onAddSplit(index, 'scene')}>
                <Trans>+ split here</Trans>
              </button>
              <button type="button" className="button is-quiet" onClick={() => onAddSplit(index, 'chapter')}>
                <Trans>+ chapter here</Trans>
              </button>
            </div>
          )
        ) : (
          <div className={`import-preview-marker is-${marker.kind}`} role="note" aria-label={t`Split: ${{ kind: ROLE_WORDS[marker.kind]() }}, because ${{ reason: marker.reason }}`}>
            <span aria-hidden="true">✂</span> {ROLE_WORDS[marker.kind]()} · {marker.reason}
            {readOnly ? null : <button type="button" className="button is-quiet" aria-label={t`Remove this split (${{ reason: marker.reason }})`} onClick={() => onRemoveSplit(index)}>
              ×
            </button>}
          </div>
        )}
        <p className="import-preview-text" onClick={() => onSelectBlock(index)}>
          {block.kind === 'break' || block.kind === 'pagebreak' ? <span className="import-preview-muted">{block.text === '' ? t`(page break)` : block.text}</span> : block.text}
        </p>
      </div>
    );
  });

  return (
    <div className="import-preview-textpane">
      <h3><Trans>Text</Trans></h3>
      <div
        ref={pane}
        className="import-preview-scroll"
        role="region"
        aria-label={t`Text of the file`}
        tabIndex={0}
        onScroll={(event) => {
          const element = event.currentTarget;
          setView({ top: element.scrollTop, height: element.clientHeight });
        }}
      >
        <div style={{ height: `${offsets[range.start] ?? 0}px` }} aria-hidden="true" />
        {rendered}
        <div style={{ height: `${Math.max(0, (offsets[blocks.length] ?? 0) - (offsets[range.end] ?? 0))}px` }} aria-hidden="true" />
      </div>
    </div>
  );
}
