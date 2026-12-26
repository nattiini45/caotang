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

import type { AppServices } from '../app/services.js';
import { candidateClashes, extensionClashes, extensionCommandsOf, type ExtensionCommands } from '../app/extensions.js';
import { extensionFilesFromFolder, extensionFilesFromZip, readPickedExtension } from '../app/extensions-import.js';
import { loadErrorSentence } from '../app/extensions-refusal.js';
import type { StoredExtension } from '../app/extensions-commands.js';
import { ReviewCard, type Pending } from './ExtensionReviewCard.js';
import { explain } from './actions.js';
import { FormMessage, useReport } from './shared.js';
import './extensions.css';

export interface ExtensionsSectionProps {
  readonly services: AppServices;
}

export function ExtensionsSection({ services }: ExtensionsSectionProps): ReactNode {
  useLingui();
  const commands = extensionCommandsOf(services.db, services.mcp);
  useSyncExternalStore(
    (listener) => commands.subscribe(listener),
    () => commands.version(),
  );
  const [installed, setInstalled] = useState<readonly StoredExtension[] | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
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
  // A picked bundle the reader refused says why in the section, where the review card would have been (extensions.md §3
  // step 2): the Settings dialog covers the status line, so that line alone leaves the writer with nothing.
  const refuse = (text: string): void => {
    setRefused(text);
    say(text, 'error');
  };

  const offer = async (picked: ReadonlyMap<string, Uint8Array>): Promise<void> => {
    // A folder or zip holding `.claude-plugin/plugin.json` is a Claude Code plugin and reads through the synthesis of §8:
    // what installs is the synthesised bundle, never the plugin's own files, because the pin covers the synthesised bytes.
    const read = readPickedExtension(picked);
    const { bundle, errors } = read;
    if (bundle === undefined) {
      const first = errors[0];
      refuse(first === undefined ? t`That bundle could not be read.` : loadErrorSentence(first));
      return;
    }
    const decoder = new TextDecoder();
    const texts = new Map<string, string>();
    for (const [path, bytes] of read.files) texts.set(path, decoder.decode(bytes));
    const rows = await commands.list();
    setRefused(null);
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
      if ('problem' in picked) refuse(picked.problem);
      else await offer(picked.files);
    } catch (error) {
      refuse(t`The bundle could not be read: ${{ reason: error instanceof Error ? error.message : String(error) }}`);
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
      if ('problem' in picked) refuse(picked.problem);
      else await offer(picked.files);
    } catch (error) {
      refuse(t`The bundle could not be read: ${{ reason: error instanceof Error ? error.message : String(error) }}`);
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
      {refused === null ? null : (
        <div data-testid="extension-refusal">
          <FormMessage message={{ text: refused, tone: 'error' }} />
        </div>
      )}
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
