/**
 * The inspector column of the selected shot on the board (storyboard.md §3.2): its fields, its image, its script
 * coverage and its prompt. Each section commits on its own through `commitShotCommand`, so a save of one never resets
 * another, and the fields are edited only when the App supplies a `commitShot` port.
 */

import { accessibleText } from '../../i18n/accessible-text.js';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type ReactNode } from 'react';

import type { ProjectSession } from '../../app/session.js';
import { useComposingEnter } from '../../components/shared.js';
import { commitShotCommand } from '../commit.js';
import { ShotCoverage } from '../ShotCoverage.js';
import { ShotPromptEditor } from '../ShotPromptEditor.js';
import { ACTION_MAX_CHARS, SHOT_ENUMS, enumLabelOf, type AssetRecord } from '../engines.js';
import { pickerLabelOf } from '../picture-board-model.js';
import type { PromptFieldKey } from '../prompt-edit-model.js';
import type { MediaPorts } from '../ports.js';
import { IMAGE_ACCEPT, assignImageCommand, clearImageCommand, missingPictureLabelOf, type PictureListing } from '../shot-image-model.js';
import { EDITABLE_FIELDS, ENUM_OPTIONS, draftAfterStoredChange, draftOf, shotEditCommand, type EditableField, type ShotCard, type ShotDraft } from '../storyboard-model.js';

/* lingui-set comment="The storyboard board. Interpolated values: title is the writer's own title; number is a shot number; value is a stored field value; animatic is a length line; used, limit and the counts are numbers." */
/** A check's link from the Prompt pack tab: the shot and the field to bring into view on the board. */
export interface PromptFocus {
  readonly shotId: string;
  readonly key: PromptFieldKey;
  readonly vendor?: string;
}

interface ShotEditorProps {
  readonly session: ProjectSession;
  readonly card: ShotCard;
  readonly folderId: string;
  readonly ports: MediaPorts | undefined;
  readonly assets: ReadonlyMap<string, AssetRecord>;
  readonly pictures: PictureListing;
  readonly focus: PromptFocus | null;
  readonly message: string | null;
  readonly onMessage: (message: string | null) => void;
  readonly onPicture: (file: File) => void;
}

/**
 * The Inspector-style fields of one shot (storyboard.md §3.2), with its image, its script coverage and its prompt under them.
 * Saving the fields builds the `shot.setMeta` the engine checks, then commits it. A refused save says why and changes nothing, and
 * the draft stays as the writer left it. Each section commits on its own, so a save of one never resets another.
 */
export function ShotEditor({ session, card, folderId, ports, assets, pictures, focus, message, onMessage, onPicture }: ShotEditorProps): ReactNode {
  return (
    <div className="sb-editor-column">
      {/* The fields are keyed on the shot, and take a stored change only for the fields it changed (ShotFields). The sections below keep their own state. */}
      <ShotFields key={card.id} session={session} card={card} ports={ports} message={message} onMessage={onMessage} />
      <ShotImage session={session} card={card} ports={ports} assets={assets} pictures={pictures} onPicture={onPicture} />
      <ShotCoverage session={session} shotId={card.id} ports={ports} />
      <ShotPromptEditor session={session} shotId={card.id} folderId={folderId} assets={assets} ports={ports} focus={focus} />
    </div>
  );
}

interface ShotFieldsProps {
  readonly session: ProjectSession;
  readonly card: ShotCard;
  readonly ports: MediaPorts | undefined;
  readonly message: string | null;
  readonly onMessage: (message: string | null) => void;
}

/**
 * The Inspector-style fields of one shot: the form that `shot.setMeta` saves. The draft is the writer's typed text. When the shot's stored
 * values change, only the fields whose stored value changed are reset to it (draftAfterStoredChange), so a save of the prompt or the
 * coverage does not discard an action the writer has typed and not yet saved.
 */
function ShotFields({ session, card, ports, message, onMessage }: ShotFieldsProps): ReactNode {
  useLingui();
  const stored = draftOf(card);
  const [draft, setDraft] = useState<ShotDraft>(stored);
  // The form saves on Enter (ui-modules §2.5): the mark from the keydown keeps a composing Enter from saving the shot.
  const ime = useComposingEnter();
  // The stored values the draft was last brought up to date with, so a render can tell what the shot's own store changed since.
  const [synced, setSynced] = useState<ShotDraft>(stored);
  if (EDITABLE_FIELDS.some((field) => stored[field] !== synced[field])) {
    setDraft((previous) => draftAfterStoredChange(previous, synced, stored));
    setSynced(stored);
  }

  const set = (field: EditableField, value: string): void => {
    setDraft((previous) => ({ ...previous, [field]: value }));
  };

  const save = (): void => {
    const planned = shotEditCommand(session.state, card.id, draft);
    if (!planned.ok) {
      onMessage(planned.refusal.message);
      return;
    }
    const result = commitShotCommand(session, planned.value, ports);
    onMessage(result.ok ? t`Saved.` : result.message);
  };

  const enumSelect = (field: 'shotSize' | 'cameraAngle' | 'cameraMovement' | 'transition', label: string): ReactNode => {
    const value = draft[field];
    const listed = (SHOT_ENUMS[field] as readonly string[]).includes(value);
    return (
      <label>
        <span>{label}</span>
        <select value={value} onChange={(event) => set(field, event.target.value)}>
          <option value=""><Trans>Not set</Trans></option>
          {value !== '' && !listed ? <option value={value}>{t`${{ value }} (not in the list)`}</option> : null}
          {ENUM_OPTIONS[field].map((option) => (
            <option key={option} value={option}>
              {enumLabelOf(field, option)}
            </option>
          ))}
        </select>
      </label>
    );
  };

  return (
    <>
      <form
        className="sb-editor"
        aria-label={accessibleText(t`Fields of shot ${{ number: card.number }}`)}
        // The engine checks every field and says why, so the browser's own minimum check is off: one set of words.
        noValidate
        onKeyDown={ime.noteKey}
        onSubmit={(event) => {
          event.preventDefault();
          if (ime.takesSubmit()) return;
          save();
        }}
      >
        <p className="eyebrow">{t`Shot ${{ number: card.number }}`}</p>
        {enumSelect('shotSize', t`Shot size`)}
        {enumSelect('cameraAngle', t`Camera angle`)}
        {enumSelect('cameraMovement', t`Camera movement`)}
        {enumSelect('transition', t`Transition out`)}
        <label>
          <span><Trans>Lens</Trans></span>
          <input type="text" value={draft.lens} onChange={(event) => set('lens', event.target.value)} />
        </label>
        <label>
          <span><Trans>Duration, seconds</Trans></span>
          <input type="number" min={0} step="any" value={draft.durationSec} onChange={(event) => set('durationSec', event.target.value)} />
        </label>
        <label>
          <span><Trans>Action</Trans></span>
          <textarea className="notes" rows={4} value={draft.action} onChange={(event) => set('action', event.target.value)} />
        </label>
        <p className={`counter${[...draft.action].length > ACTION_MAX_CHARS ? ' is-near' : ''}`}>
          {t`${{ used: [...draft.action].length }} of ${{ limit: ACTION_MAX_CHARS }} characters`}
        </p>
        <label>
          <span><Trans>Caption when there is no image</Trans></span>
          <input type="text" value={draft.imageAlt} onChange={(event) => set('imageAlt', event.target.value)} />
        </label>
        <div className="empty-actions">
          <button type="submit" className="button is-primary">
            <Trans>Save shot</Trans>
          </button>
        </div>
        {message === null ? null : (
          <p className="drop-note" role="status" aria-live="polite">
            {message}
          </p>
        )}
      </form>
    </>
  );
}

interface ShotImageProps {
  readonly session: ProjectSession;
  readonly card: ShotCard;
  readonly ports: MediaPorts | undefined;
  readonly assets: ReadonlyMap<string, AssetRecord>;
  /** Where the project's list of pictures stands, which decides what the picker says about a picture the list does not hold. */
  readonly pictures: PictureListing;
  readonly onPicture: (file: File) => void;
}

/**
 * The image of one shot (storyboard.md §3.2): a file chosen from the desktop, which is imported, or one of the project's own images,
 * which is pointed at. Removing the image keeps the file in the project; only the shot stops naming it.
 */
function ShotImage({ session, card, ports, assets, pictures, onPicture }: ShotImageProps): ReactNode {
  useLingui();
  const [message, setMessage] = useState<string | null>(null);
  const editable = ports?.commitShot !== undefined;
  const importable = ports?.importImage !== undefined;

  const point = (assetId: string | null): void => {
    const planned = assetId === null ? clearImageCommand(session.state, card.id) : assignImageCommand(session.state, card.id, assetId);
    if (!planned.ok) {
      setMessage(planned.refusal.message);
      return;
    }
    const result = commitShotCommand(session, planned.value, ports);
    setMessage(result.ok ? (assetId === null ? t`The image was removed from this shot.` : t`The shot now uses that image.`) : result.message);
  };

  return (
    <section className="sb-image" aria-label={accessibleText(t`Image of shot ${{ number: card.number }}`)}>
      <h3 className="field-label"><Trans>Image</Trans></h3>
      <p className="muted">{card.image === null ? t`No image yet.` : t`This shot has an image.`}</p>
      {editable ? (
        <>
          {/* Each control's name starts with its visible words, so a voice control that says them finds it (WCAG 2.5.3). */}
          {importable ? (
            <label className="sb-file">
              <span><Trans>Choose an image file</Trans></span>
              <input
                type="file"
                accept={IMAGE_ACCEPT}
                aria-label={accessibleText(t`Choose an image file for shot ${{ number: card.number }}`)}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file !== undefined) onPicture(file);
                }}
              />
            </label>
          ) : null}
          <label>
            <span><Trans>Or use an image already in the project</Trans></span>
            <select aria-label={accessibleText(t`Or use an image already in the project for shot ${{ number: card.number }}`)} value={card.image ?? ''} onChange={(event) => point(event.target.value === '' ? null : event.target.value)}>
              <option value=""><Trans>No image</Trans></option>
              {card.image !== null && !assets.has(card.image) ? <option value={card.image}>{missingPictureLabelOf(pictures)}</option> : null}
              {[...assets.values()].map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {pickerLabelOf(session.state, asset.id, asset.fileName)}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : null}
      {message === null ? null : (
        <p className="drop-note" role="status" aria-live="polite">
          {message}
        </p>
      )}
    </section>
  );
}
