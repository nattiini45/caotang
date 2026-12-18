/**
 * The fields of a codex entry's editor that link to other parts of the project (../CodexPanel.tsx): the binder nodes the
 * entry is attached to with a picker for the rest (codex.md §5), and the entry's visual references — pictures already in the
 * project, each with a thumbnail (video-prompt-pack.md §3, A5). Nothing here uploads a file or writes the project directly:
 * attach, detach and visual-ref changes go back to the editor's bus calls.
 */
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import type { ReactNode } from 'react';
import { CODEX_VISUAL_REFS_MAX } from '@caotang/bus';
import type { ArtifactFs, CodexEntry, ProjectState, TreeNode } from '@caotang/store';
import { isolate } from '@caotang/i18n';
import { childrenOf, isSectionId, nodeById } from '../../app/binder-model.js';
import type { ProjectSession } from '../../app/session.js';
import { accessibleText } from '../../i18n/accessible-text.js';
import { useAssetRecords, useImageUrl } from '../../media/hooks.js';
import { pickerLabelOf } from '../../media/picture-board-model.js';
import { useSession } from '../shared.js';

/* lingui-set comment="The codex. Interpolated values: item, name, title and value are the writer's own text; field names a field; limit and itemLimit are counts; mentions and documents are counts grouped for the formatter locale." */

/**
 * The binder nodes the entry is attached to, each removable, and a picker for the rest. Documents and folders
 * only: the two sections are never attached to (codex.md §5 attaches to a document or to a folder).
 */
export function AttachmentsField({
  session,
  entry,
  onAttach,
  onDetach,
}: {
  session: ProjectSession;
  entry: CodexEntry;
  onAttach: (nodeId: string) => void;
  onDetach: (nodeId: string) => void;
}): ReactNode {
  useLingui();
  const attached = entry.attachments.map((id) => ({ id, node: nodeById(session.state, id) }));
  const choices = attachable(session.state).filter((node) => !entry.attachments.includes(node.id));
  return (
    <section className="inspector-section" aria-label={t`Attached to`}>
      <h3 className="field-label"><Trans>Attached to</Trans></h3>
      {attached.length === 0 ? (
        <p className="field-help">
          <Trans>Attached to no items yet. A Manual entry is sent only in the items it is attached to.</Trans>
        </p>
      ) : (
        <ul className="keyword-list" aria-label={t`Attachments`}>
          {attached.map(({ id, node }) => (
            <li key={id} className="chip chip-keyword">
              <span>{node?.title ?? t`A removed item`}</span>
              <button
                type="button"
                className="chip-remove"
                aria-label={accessibleText(node === undefined ? t`Detach from a removed item` : t`Detach from ${{ title: isolate(node.title) }}`)}
                onClick={() => onDetach(id)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {choices.length > 0 ? (
        <>
          <label className="field-label" htmlFor={`attach-${entry.id}`}>
            <Trans>Attach to a document or folder</Trans>
          </label>
          <select
            id={`attach-${entry.id}`}
            className="codex-select"
            aria-label={t`Attach to`}
            value=""
            onChange={(event) => {
              if (event.target.value !== '') onAttach(event.target.value);
            }}
          >
            <option value=""><Trans>Choose…</Trans></option>
            {choices.map((node) => (
              <option key={node.id} value={node.id}>
                {node.type === 'folder' ? t`${{ title: isolate(node.title) }} (folder)` : node.title}
              </option>
            ))}
          </select>
        </>
      ) : null}
    </section>
  );
}

/**
 * The pictures an entry's visual references name (video-prompt-pack.md §3, A5): a picture already in the project, chosen from the
 * ones its storyboard shows, each removable. A reference is kept by id, so a picture that has since gone is named as missing rather
 * than dropped, and the pack says the same. Nothing here uploads a file: the pack names the pictures for the writer to attach.
 */
export function VisualRefsField({
  session,
  entry,
  onChange,
}: {
  session: ProjectSession;
  entry: CodexEntry;
  onChange: (visualRefs: string[]) => boolean;
}): ReactNode {
  useLingui();
  useSession(session);
  const assets = session.assets.artifactFs();
  // The images are listed when they can have changed, not on every change of the session (media/hooks.ts).
  const records = useAssetRecords(assets, session.assetsVersion());
  const chosen = entry.visualRefs ?? [];
  const choices = [...records.values()].filter((record) => !chosen.includes(record.id));
  return (
    <section className="inspector-section" aria-label={t`Visual references`}>
      <h3 className="field-label"><Trans>Visual references</Trans></h3>
      <p className="field-help">
        <Trans>The prompt pack names these pictures for the scenes this entry appears in, so you can attach them in your video tool. Caotang uploads none of them.</Trans>
      </p>
      {chosen.length === 0 ? (
        <p className="field-help"><Trans>None yet.</Trans></p>
      ) : (
        <ul className="keyword-list" aria-label={t`Chosen pictures`}>
          {chosen.map((id) => {
            const listed = records.get(id);
            const name = listed === undefined ? t`A picture that is no longer in the project` : pickerLabelOf(session.state, id, listed.fileName);
            return (
              <li key={id} className="chip chip-keyword">
                <RefThumb assets={assets} assetId={id} alt={name} />
                <span>{name}</span>
                <button
                  type="button"
                  className="chip-remove"
                  aria-label={accessibleText(t`Remove ${{ name: isolate(name) }}`)}
                  onClick={() => onChange(chosen.filter((other) => other !== id))}
                >
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {choices.length > 0 && chosen.length < CODEX_VISUAL_REFS_MAX ? (
        <>
          <label className="field-label" htmlFor={`visual-ref-${entry.id}`}>
            <Trans>Add a picture</Trans>
          </label>
          <select
            id={`visual-ref-${entry.id}`}
            className="codex-select"
            aria-label={t`Add a picture`}
            value=""
            onChange={(event) => {
              if (event.target.value !== '') onChange([...chosen, event.target.value]);
            }}
          >
            <option value=""><Trans>Choose…</Trans></option>
            {choices.map((record) => (
              <option key={record.id} value={record.id}>
                {pickerLabelOf(session.state, record.id, record.fileName)}
              </option>
            ))}
          </select>
        </>
      ) : null}
    </section>
  );
}

/** One chosen picture's thumbnail. A picture that will not load shows an empty frame, and its name beside it says what it is. */
function RefThumb({ assets, assetId, alt }: { assets: ArtifactFs; assetId: string; alt: string }): ReactNode {
  const url = useImageUrl(assets, assetId);
  const size = { width: 24, height: 24, objectFit: 'cover' as const, borderRadius: 3 };
  return url === null ? (
    <span aria-hidden="true" style={{ ...size, display: 'inline-block', background: 'var(--surface-2, #ddd)' }} />
  ) : (
    <img src={url} alt={alt} style={size} />
  );
}

/** Every document and folder in the binder, in binder order: what an entry can be attached to. */
function attachable(state: ProjectState): TreeNode[] {
  const out: TreeNode[] = [];
  const visit = (parentId: string): void => {
    for (const node of childrenOf(state, parentId)) {
      if (!isSectionId(node.id) && (node.type === 'document' || node.type === 'folder')) out.push(node);
      visit(node.id);
    }
  };
  visit('root');
  return out;
}
