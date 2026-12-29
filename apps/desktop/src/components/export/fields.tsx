/**
 * Owns the export dialog's recipe fields: the Colour emoji checkbox, the draft-keeping fields
 * (author, contents heading, teleprompter line width, feed site address, dialogue character
 * limit) that save on blur and report a refused value through onInvalid, and their inputs.
 * The recipe settings fieldset renders them; each field keeps its own draft and calls back.
 */
/* lingui-set comment="The export dialog. Interpolated values: name, title and file are the writer's own names; reason is a failure message; format is a file format name; counts are numbers grouped for the formatter locale." */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type ReactNode } from 'react';
import { COLOUR_EMOJI_HINT, COLOUR_EMOJI_LABEL, colourEmojiDefault } from '@caotang/exporter';
import { CHAR_LIMIT_MAX } from '@caotang/bus';

import { formatCount } from '../shared.js';
import type { ShownOptions } from './recipe-options.js';

/**
 * The Colour emoji checkbox, for the two formats that have it. It shows the recipe's value, or the format's default when the recipe
 * says nothing, and keeps an explicit value only when it differs from that default, so a recipe saved without it stays as it was (an
 * explicit "off" is kept for the contact sheet, whose default is on).
 */
export function ColourEmojiControl({
  format,
  shown,
  onChange,
}: {
  format: 'pdf' | 'contact-sheet-pdf' | 'prose-pdf';
  shown: ShownOptions;
  onChange: (colourEmoji: boolean | undefined) => void;
}): ReactNode {
  const fallback = colourEmojiDefault(format);
  return (
    <>
      <label className="export-option">
        <input
          type="checkbox"
          checked={shown.colourEmoji ?? fallback}
          onChange={(event) => onChange(event.target.checked === fallback ? undefined : event.target.checked)}
        />
        <span className="export-option-label">{COLOUR_EMOJI_LABEL}</span>
      </label>
      <p className="export-note">{COLOUR_EMOJI_HINT[format]}</p>
    </>
  );
}

/**
 * The author line of a recipe. It keeps its own draft and saves when the writer leaves it. It is keyed by the recipe, so a
 * different recipe starts from that recipe's author and never from the one the writer was just typing into.
 */
export function AuthorField({ value, onSave }: { value: string; onSave: (author: string) => void }): ReactNode {
  useLingui();
  const [draft, setDraft] = useState(value);
  return (
    <label className="export-field">
      <span className="export-option-label"><Trans>Author on the title page</Trans></span>
      <input
        type="text"
        value={draft}
        maxLength={200}
        placeholder={t`Uses the project’s author when empty`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft.trim() !== value.trim()) onSave(draft);
        }}
      />
    </label>
  );
}

/** One academic template title-page line (exporter.md §2): institution, course or supervisor. Empty prints nothing. */
export function TitlePageLineField({
  label,
  value,
  onSave,
}: {
  label: string;
  value: string;
  onSave: (value: string) => void;
}): ReactNode {
  useLingui();
  const [draft, setDraft] = useState(value);
  return (
    <label className="export-field">
      <span className="export-option-label">{label}</span>
      <input
        type="text"
        value={draft}
        maxLength={200}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft.trim() !== value.trim()) onSave(draft);
        }}
      />
    </label>
  );
}

/** A front- or back-matter page's own wording (exporter.md §2). It keeps its own draft and saves when the writer leaves it. */
export function MatterTextField({
  label,
  value,
  onSave,
}: {
  label: string;
  value: string;
  onSave: (value: string) => void;
}): ReactNode {
  useLingui();
  const [draft, setDraft] = useState(value);
  return (
    <label className="export-field">
      <span className="export-option-label">{label}</span>
      <textarea
        rows={4}
        value={draft}
        maxLength={20000}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft.trim() !== value.trim()) onSave(draft);
        }}
      />
    </label>
  );
}

/** The contents list's heading. Empty uses the word of the project's language, so a German book reads Inhalt without any setting. */
export function ContentsLabelField({ value, onSave }: { value: string; onSave: (label: string) => void }): ReactNode {
  useLingui();
  const [draft, setDraft] = useState(value);
  return (
    <label className="export-field">
      <span className="export-option-label"><Trans>Contents heading</Trans></span>
      <input
        type="text"
        value={draft}
        maxLength={80}
        placeholder={t`Uses the project language’s word when empty`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft.trim() !== value.trim()) onSave(draft);
        }}
      />
    </label>
  );
}

/**
 * The dialogue table's character limit (dialogue-narrative.md §4), a recipe option. It keeps its own draft and saves when the writer
 * leaves it, as the author line does. Empty is no limit; a value the bus would refuse is said in the dialog (`onInvalid`), and the field
 * goes back to the saved value.
 */
export function TeleprompterWidthField({
  value,
  onSave,
  onInvalid,
}: {
  value: number | undefined;
  onSave: (width: number | undefined) => void;
  onInvalid: (text: string) => void;
}): ReactNode {
  useLingui();
  const saved = value === undefined ? '' : String(value);
  const [draft, setDraft] = useState(saved);
  return (
    <label className="export-field">
      <span className="export-option-label"><Trans>Line width in characters</Trans></span>
      <input
        type="number"
        min={1}
        value={draft}
        placeholder={t`The default`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const text = draft.trim();
          if (text === '') {
            if (value !== undefined) onSave(undefined);
            return;
          }
          const width = Number(text);
          if (!Number.isInteger(width) || width < 1) {
            onInvalid('A line width is a whole number of characters above zero, or empty for the default.');
            setDraft(saved);
            return;
          }
          if (width !== value) onSave(width);
        }}
      />
    </label>
  );
}

/** The feed formats' `siteUrl` (web-publishing.md §3): the site's absolute https address, cleared by emptying the field. */
export function SiteUrlField({
  value,
  onSave,
  onInvalid,
}: {
  value: string | undefined;
  onSave: (siteUrl: string | undefined) => void;
  onInvalid: (text: string) => void;
}): ReactNode {
  useLingui();
  const saved = value ?? '';
  const [draft, setDraft] = useState(saved);
  return (
    <label className="export-field">
      <span className="export-option-label"><Trans>Site address</Trans></span>
      <input
        type="url"
        value={draft}
        placeholder="https://example.com"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const text = draft.trim();
          if (text === '') {
            if (value !== undefined) onSave(undefined);
            return;
          }
          let ok = false;
          try {
            const url = new URL(text);
            ok = url.protocol === 'https:' && url.hostname !== '';
          } catch {
            ok = false;
          }
          if (!ok) {
            onInvalid('The site address is the feed’s link: an absolute https address, like https://example.com.');
            setDraft(saved);
            return;
          }
          if (text !== value) onSave(text);
        }}
      />
    </label>
  );
}

export function CharLimitField({
  value,
  onSave,
  onInvalid,
}: {
  value: number | undefined;
  onSave: (limit: number | undefined) => void;
  onInvalid: (text: string) => void;
}): ReactNode {
  useLingui();
  const saved = value === undefined ? '' : String(value);
  const [draft, setDraft] = useState(saved);
  return (
    <label className="export-field">
      <span className="export-option-label"><Trans>Character limit for each line</Trans></span>
      <input
        type="number"
        min={1}
        max={CHAR_LIMIT_MAX}
        value={draft}
        placeholder={t`No limit`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const text = draft.trim();
          if (text === '') {
            if (value !== undefined) onSave(undefined);
            return;
          }
          const limit = Number(text);
          if (!Number.isInteger(limit) || limit < 1 || limit > CHAR_LIMIT_MAX) {
            onInvalid(`A character limit is a whole number from 1 to ${formatCount(CHAR_LIMIT_MAX)}, or empty for no limit.`);
            setDraft(saved);
            return;
          }
          if (limit !== value) onSave(limit);
        }}
      />
    </label>
  );
}
