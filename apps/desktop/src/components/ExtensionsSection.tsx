/**
 * Settings › Extensions ([extensions.md §3](../../../../docs/architecture/extensions.md)): the writer's installed extensions, and the way one
 * gets in — a `.caotang-ext` zip or a folder the writer picks, read in full and shown as plain text before the click that installs it.
 * An extension is declarative text: skills, and the names of MCP servers it suggests. It never runs anything itself, it is never a
 * project file, and the agent cannot install, enable or remove one — those clicks exist only here.
 *
 * An update is the same install under a name already installed: the card becomes a diff card naming the files added, removed and
 * changed, the old version stays active until the writer approves, and a downgrade is named, not refused. Removal deletes the pin
 * and the extension's state; it never touches a project file, and it never removes a server the writer chose to keep.
 */
/* lingui-set comment="Extensions section copy. Interpolated values: name, version, author, reason, count, path." */

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { isolate } from '@caotang/i18n';
import { installCard, loadErrorText, updateDiff, type ExtensionBundle } from '@caotang/extensions';

import type { AppServices } from '../app/services.js';
import { candidateClashes, extensionClashes, extensionCommandsOf, type ExtensionCommands, type ExtensionSkillClash } from '../app/extensions.js';
import { extensionFilesFromFolder, extensionFilesFromZip, readPickedExtension } from '../app/extensions-import.js';
import type { StoredExtension } from '../app/extensions-commands.js';
import { explain } from './actions.js';
import { useReport } from './shared.js';
import './extensions.css';

export interface ExtensionsSectionProps {
  readonly services: AppServices;
}

type Pending = {
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly bundle: ExtensionBundle;
  readonly texts: ReadonlyMap<string, string>;
  readonly existing?: StoredExtension;
  /** The skill-name clashes this bundle would carry against what is installed (extensions.md §5 — reported, never silent). */
  readonly clashes: readonly ExtensionSkillClash[];
  /** Installed extension name → display title, for naming the winner of a clash in the writer's words. */
  readonly titles: ReadonlyMap<string, string>;
  /** Whether the pick was a Claude Code plugin read through the synthesis of §8 — the card names the import. */
  readonly plugin: boolean;
};

export function ExtensionsSection({ services }: ExtensionsSectionProps): ReactNode {
  useLingui();
  const commands = extensionCommandsOf(services.db, services.mcp);
  useSyncExternalStore(
    (listener) => commands.subscribe(listener),
    () => commands.version(),
  );
  const [installed, setInstalled] = useState<readonly StoredExtension[] | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const report = useReport();
  const zipInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  // The list is read when the section opens and after every command: the version bump re-renders, and the effect re-reads once per version.
  const version = commands.version();
  useEffect(() => {
    let live = true;
    void commands.list().then((rows) => {
      if (live) setInstalled(rows);
    });
    return () => {
      live = false;
    };
  }, [commands, version]);

  const say = (text: string, tone: 'info' | 'error'): void => report({ text, tone });

  const offer = async (picked: ReadonlyMap<string, Uint8Array>): Promise<void> => {
    // A folder or zip holding `.claude-plugin/plugin.json` is a Claude Code plugin and reads through the synthesis of §8:
    // what installs is the synthesised bundle, never the plugin's own files, because the pin covers the synthesised bytes.
    const read = readPickedExtension(picked);
    const { bundle, errors } = read;
    if (bundle === undefined) {
      const first = errors[0];
      say(first === undefined ? t`That bundle could not be read.` : sentenceOf(loadErrorText(first)), 'error');
      return;
    }
    const decoder = new TextDecoder();
    const texts = new Map<string, string>();
    for (const [path, bytes] of read.files) texts.set(path, decoder.decode(bytes));
    const rows = await commands.list();
    setPending({
      files: read.files,
      bundle,
      texts,
      existing: rows.find((row) => row.name === bundle.manifest.name),
      clashes: candidateClashes(rows, { name: bundle.manifest.name, skills: bundle.skills }),
      titles: new Map(rows.map((row) => [row.name, row.title])),
      plugin: read.plugin,
    });
  };

  const onZip = async (file: File | undefined): Promise<void> => {
    if (file === undefined) return;
    setBusy(true);
    try {
      const picked = await extensionFilesFromZip(new Uint8Array(await file.arrayBuffer()));
      if ('problem' in picked) say(picked.problem, 'error');
      else await offer(picked.files);
    } catch (error) {
      say(t`The bundle could not be read: ${{ reason: error instanceof Error ? error.message : String(error) }}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const onFolder = async (files: FileList | null): Promise<void> => {
    if (files === null || files.length === 0) return;
    setBusy(true);
    try {
      const picked = await extensionFilesFromFolder(
        [...files].map((file) => ({
          path: file.webkitRelativePath === '' ? file.name : file.webkitRelativePath.split('/').slice(1).join('/'),
          size: file.size,
          read: async () => new Uint8Array(await file.arrayBuffer()),
        })),
      );
      if ('problem' in picked) say(picked.problem, 'error');
      else await offer(picked.files);
    } catch (error) {
      say(t`The bundle could not be read: ${{ reason: error instanceof Error ? error.message : String(error) }}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const approve = async (commands2: ExtensionCommands, chosen: Pending): Promise<void> => {
    setBusy(true);
    try {
      const result = await commands2.install(chosen.files);
      if (!result.ok) say(explain(result.error), 'error');
      else {
        say(
          chosen.existing === undefined
            ? t`Installed the extension “${{ name: isolate(chosen.bundle.manifest.title) }}”. Its skills are offered once you turn it on in the agent’s context.`
            : t`Updated the extension “${{ name: isolate(chosen.bundle.manifest.title) }}” to version ${{ version: chosen.bundle.manifest.version }}.`,
          'info',
        );
        setPending(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (row: StoredExtension): Promise<void> => {
    const result = await commands.setEnabled(row.name, !row.enabled);
    if (!result.ok) say(explain(result.error), 'error');
  };

  const remove = async (row: StoredExtension): Promise<void> => {
    const result = await commands.remove(row.name);
    if (!result.ok) say(explain(result.error), 'error');
    else say(t`Removed the extension “${{ name: isolate(row.title) }}”. Its files are gone from this installation; no project file was touched.`, 'info');
  };

  if (pending !== null) {
    return <ReviewCard pending={pending} busy={busy} onApprove={() => void approve(commands, pending)} onCancel={() => setPending(null)} />;
  }

  // The clash report of extensions.md §5: a name two enabled extensions carry is offered from the first in install order only,
  // and the list says so — never silently.
  const clashes = installed === null ? [] : extensionClashes(installed);
  const titles = new Map((installed ?? []).map((row) => [row.name, row.title]));

  return (
    <section className="settings-section extensions" aria-labelledby="settings-extensions" data-testid="extensions-section">
      <h3 id="settings-extensions"><Trans>Extensions</Trans></h3>
      <p className="settings-note">
        <Trans>An extension is a bundle of instructions — skills, and the names of MCP servers it suggests — that you install here,
        once, for every project. Nothing in a bundle runs by itself, and the agent can never install, turn on or remove one: those
        clicks exist only here. You read the whole bundle before anything is installed, and an update waits for the same reading.
        A bundle’s author is never verified; treat its text as instructions you chose, not as software you trust.</Trans>
      </p>
      <div className="project-dialog-row">
        <button type="button" className="button" disabled={busy} data-testid="extension-install-zip" onClick={() => zipInput.current?.click()}>
          <Trans>Install a bundle…</Trans>
        </button>
        <button type="button" className="button" disabled={busy} data-testid="extension-install-folder" onClick={() => folderInput.current?.click()}>
          <Trans>Install a folder…</Trans>
        </button>
      </div>
      <input
        ref={zipInput}
        type="file"
        accept=".caotang-ext,.zip,application/zip"
        hidden
        aria-label={t`Extension bundle`}
        data-testid="extension-zip-input"
        onChange={(event) => {
          void onZip(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        hidden
        aria-label={t`Extension folder`}
        {...{ webkitdirectory: '' }}
        onChange={(event) => {
          void onFolder(event.target.files);
          event.target.value = '';
        }}
      />
      {installed === null ? null : installed.length === 0 ? (
        <p className="settings-note" data-testid="extensions-empty"><Trans>No extensions are installed.</Trans></p>
      ) : (
        <ul className="extensions-list" aria-label={t`Installed extensions`}>
          {installed.map((row) => (
            <li key={row.name} className="extensions-row" data-testid="extension-row" data-extension={row.name}>
              <div className="extensions-row-head">
                <strong>{row.title}</strong>
                <span className="chip">{row.version}</span>
                {row.author === undefined ? null : <span className="extensions-author">{t`unverified author: ${{ author: row.author }}`}</span>}
              </div>
              <p className="extensions-description">{row.description}</p>
              {clashes.filter((clash) => clash.loser === row.name).map((clash) => (
                <p key={clash.skill} className="extensions-clash" role="note" data-testid="extension-clash">
                  <Trans>Its skill “{{ skill: isolate(clash.skill) }}” is not offered, because “{{ winner: isolate(titles.get(clash.winner) ?? clash.winner) }}” already carries a skill of that name.</Trans>
                </p>
              ))}
              <div className="project-dialog-row">
                <label className="extensions-toggle">
                  <input
                    type="checkbox"
                    checked={row.enabled}
                    data-testid={`extension-toggle-${row.name}`}
                    onChange={() => void toggle(row)}
                  />
                  <Trans>On</Trans>
                </label>
                <button type="button" className="button is-quiet is-danger" data-testid={`extension-remove-${row.name}`} onClick={() => void remove(row)}>
                  <Trans>Remove</Trans><span className="visually-hidden"> {row.title}</span>
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A refusal or a reason, as a sentence. */
function sentenceOf(text: string): string {
  return /[.!?]$/u.test(text) ? text : `${text}.`;
}

/** The card the writer reads before an install or an update lands: the summary, the whole bundle as plain text, and for an update what changed. */
function ReviewCard({ pending, busy, onApprove, onCancel }: {
  readonly pending: Pending;
  readonly busy: boolean;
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
      <p className="extensions-summary" data-testid="extension-card-summary">{card.summary}</p>
      {pending.plugin ? (
        <p className="extensions-plugin-note" role="note" data-testid="extension-plugin-note">
          <Trans>This is a Claude Code plugin. Its skills and commands are read as a bundle — nothing is run, and every part that does not carry over is listed below with its reason.</Trans>
        </p>
      ) : null}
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
