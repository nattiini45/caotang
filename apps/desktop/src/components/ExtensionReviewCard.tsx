/**
 * The card the writer reads before an install or an update lands (extensions.md §3.3): the summary, the whole bundle as plain
 * text, and for an update what changed. Shared by Settings › Extensions and the project window's carried banner (§7) — the
 * banner's card names the project it came from and says the install is for every project, which is the `origin` slot.
 */

/* lingui-set comment="Extension review-card copy. Interpolated values: title, skill, winner, paths, permissions, path, why, project, name, version, author, reason, count." */

import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';

import { installCard, updateDiff, type ExtensionBundle } from '@caotang/extensions';

import type { ExtensionSkillClash } from '../app/extensions.js';
import type { StoredExtension } from '../app/extensions-commands.js';
import { isolate } from '@caotang/i18n';

export type Pending = {
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly bundle: ExtensionBundle;
  readonly texts: ReadonlyMap<string, string>;
  readonly existing?: StoredExtension;
  /** The skill-name clashes this bundle would carry against what is installed (extensions.md §5 — reported, never silent). */
  readonly clashes: readonly ExtensionSkillClash[];
  /** Installed extension name → display title, for naming the winner of a clash in the writer's words. */
  readonly titles: ReadonlyMap<string, string>;
  /** Whether the pick was a Claude Code plugin read through the synthesis of §8 — the card names the import. */
  readonly plugin?: boolean;
};

/** A refusal or a reason, as a sentence. */
export function sentenceOf(text: string): string {
  return /[.!?]$/u.test(text) ? text : `${text}.`;
}

/** The card the writer reads before an install or an update lands: the summary, the whole bundle as plain text, and for an update what changed. */
export function ReviewCard({ pending, busy, origin, onApprove, onCancel }: {
  readonly pending: Pending;
  readonly busy: boolean;
  /** Where the bundle came from, when it did not come from the writer's own picking: the project that carries it (extensions.md §7). */
  readonly origin?: { readonly projectName: string };
  readonly onApprove: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  useLingui();
  const card = installCard(pending.bundle, pending.texts);
  const isUpdate = pending.existing !== undefined;
  const diff = isUpdate && pending.existing !== undefined
    ? updateDiff(
        // The installed bundle, as far as the diff needs it: the manifest facts and the file list the record kept.
        {
          manifest: { name: pending.existing.name, version: pending.existing.version, title: pending.existing.title, description: pending.existing.description, permissions: pending.existing.permissions, ...(pending.existing.author === undefined ? {} : { author: pending.existing.author }) },
          skills: pending.existing.skills,
          servers: pending.existing.servers,
          pin: pending.existing.pin,
          source: pending.existing.source,
          skipped: pending.existing.skipped,
          ...(pending.existing.readme === undefined ? {} : { readme: pending.existing.readme }),
        } as ExtensionBundle,
        pending.bundle,
        new Map(Object.entries(pending.existing.texts)),
        pending.texts,
      )
    : undefined;

  return (
    <section className="settings-section extensions" aria-labelledby="settings-extensions-review" data-testid="extension-review-card">
      <h3 id="settings-extensions-review">
        {isUpdate ? <Trans>Update the extension “{{ title: isolate(pending.bundle.manifest.title) }}”?</Trans> : <Trans>Install the extension “{{ title: isolate(pending.bundle.manifest.title) }}”?</Trans>}
      </h3>
      <p className="settings-note">
        {isUpdate
          ? <Trans>The version you have stays active until you approve this. Read what changed; a bundle you do not want is one click away from never landing.</Trans>
          : <Trans>Read the whole bundle before you install it. Everything it asks to be is on this card, as plain text.</Trans>}
      </p>
      {origin === undefined ? null : (
        <p className="extensions-origin" role="note" data-testid="extension-card-origin">
          <Trans>This bundle travels with the project “{{ project: isolate(origin.projectName) }}”. Approving installs it for every project on this machine, not just this one.</Trans>
        </p>
      )}
      <p className="extensions-summary" data-testid="extension-card-summary">{card.summary}</p>
      {pending.plugin !== true ? null : (
        <p className="extensions-plugin-note" role="note" data-testid="extension-plugin-note">
          <Trans>This is a Claude Code plugin. Its skills and commands are read as a bundle — nothing is run, and every part that does not carry over is listed below with its reason.</Trans>
        </p>
      )}
      {card.authorLine === undefined ? null : <p className="extensions-author">{card.authorLine}</p>}
      {diff !== undefined && diff.downgrade ? (
        <p className="extensions-downgrade" role="note" data-testid="extension-downgrade">
          <Trans>This is an older version than the one installed. You can install it, but check why.</Trans>
        </p>
      ) : null}
      {diff === undefined ? null : (
        <div className="extensions-diff" data-testid="extension-diff">
          {diff.added.length === 0 ? null : <p><Trans>Added: {{ paths: diff.added.join(', ') }}</Trans></p>}
          {diff.removed.length === 0 ? null : <p><Trans>Removed: {{ paths: diff.removed.join(', ') }}</Trans></p>}
          {diff.changed.length === 0 ? null : <p><Trans>Changed: {{ paths: diff.changed.join(', ') }}</Trans></p>}
        </div>
      )}
      {card.permissions.length === 0 ? null : (
        <p className="extensions-permissions"><Trans>Asks for: {{ permissions: card.permissions.join(', ') }}</Trans></p>
      )}
      {pending.clashes.map((clash) => (
        <p key={clash.skill} className="extensions-clash" role="note" data-testid="extension-card-clash">
          <Trans>Its skill “{{ skill: isolate(clash.skill) }}” would not be offered: “{{ winner: isolate(pending.titles.get(clash.winner) ?? clash.winner) }}” already carries a skill of that name.</Trans>
        </p>
      ))}
      {card.skipped.length === 0 ? null : (
        <div className="extensions-skipped" role="note">
          {card.skipped.map((part) => (
            <p key={part.path}><Trans>Skipped {{ path: part.path }}: {{ why: part.why }}</Trans></p>
          ))}
        </div>
      )}
      <div className="extensions-parts">
        {card.parts.map((part) => (
          <details key={part.title} className="extensions-part">
            <summary>{part.title}</summary>
            <pre className="extensions-part-text">{part.text}</pre>
          </details>
        ))}
      </div>
      <div className="project-dialog-row">
        <button type="button" className="button is-primary" disabled={busy} data-testid="extension-approve" onClick={onApprove}>
          {isUpdate ? <Trans>Approve the update</Trans> : <Trans>Approve the install</Trans>}
        </button>
        <button type="button" className="button is-quiet" disabled={busy} data-testid="extension-cancel" onClick={onCancel}>
          <Trans>Cancel</Trans>
        </button>
      </div>
    </section>
  );
}
