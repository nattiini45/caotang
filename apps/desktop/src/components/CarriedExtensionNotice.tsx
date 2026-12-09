/**
 * The project window's carried-extension banner (extensions.md §7): a project may carry `.agents/extensions/<name>/`, and one the
 * writer has not reviewed is never silently inactive — the banner names it, and its Review click opens the same card as a picked
 * install over the carried bytes. The card says the install is for every project on this machine and names the project it came
 * from; a different pin under an installed name is the update's diff card. Nothing installs without the writer's click, and the
 * click installs in app scope, pin and all, exactly as a picked install does.
 */
/* lingui-set comment="Carried-extension banner copy. Interpolated values: name, title, project." */

import { useRef, useState, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { isolate } from '@caotang/i18n';

import { candidateClashes, extensionCommandsOf } from '../app/extensions.js';
import type { CarriedNoticeView } from '../app/carried-extensions.js';
import type { ProjectSession } from '../app/session.js';
import type { AppServices } from '../app/services.js';
import { explain } from './actions.js';
import { useReport } from './shared.js';
import { ReviewCard, type Pending } from './ExtensionReviewCard.js';
import { Modal, useModalDialog } from './modal.js';
import './extensions.css';

export default function CarriedExtensionNotice({ session, services }: {
  readonly session: ProjectSession;
  readonly services: AppServices;
}): ReactNode {
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [, setVersion] = useState(0);
  const report = useReport();
  const dialog = useRef<HTMLDialogElement>(null);
  useModalDialog(dialog, pending !== null);
  const commands = extensionCommandsOf(services.db, services.mcp);
  const notices = session.carriedNotices();
  const project = session.state.manifest.project.name;

  const review = async (notice: CarriedNoticeView): Promise<void> => {
    const files = session.carriedFiles(notice.name);
    if (files === undefined) return;
    const decoder = new TextDecoder();
    const texts = new Map<string, string>();
    for (const [path, bytes] of files) {
      try {
        texts.set(path, decoder.decode(bytes));
      } catch {
        // Not text: the card's part says so, as it does for a picked bundle.
      }
    }
    const rows = await commands.list();
    const existing = rows.find((row) => row.name === notice.name);
    setPending({
      files,
      bundle: notice.bundle,
      texts,
      ...(existing === undefined || existing.pin === notice.bundle.pin ? {} : { existing }),
      clashes: candidateClashes(rows, { name: notice.bundle.manifest.name, skills: notice.bundle.skills }),
      titles: new Map(rows.map((row) => [row.name, row.title])),
    });
  };

  const approve = async (chosen: Pending): Promise<void> => {
    setBusy(true);
    try {
      const result = await commands.install(chosen.files);
      if (!result.ok) report({ text: explain(result.error), tone: 'error' });
      else {
        report({ text: t`Installed the extension “${{ name: isolate(chosen.bundle.manifest.title) }}”. Its skills are offered once you turn it on in the agent’s context.`, tone: 'info' });
        setPending(null);
        setVersion((count) => count + 1);
      }
    } finally {
      setBusy(false);
    }
  };

  if (notices.length === 0 && pending === null) return null;
  return (
    <>
    {pending === null ? null : (
      <Modal
        ref={dialog}
        className="carried-extension-dialog"
        aria-label={t`Review the carried extension`}
        data-testid="carried-extension-dialog"
        // Escape is the card's Cancel: the native cancel event would close the dialog without telling the state, and a
        // closed dialog whose state never went null can never be opened again — Review would click into nothing.
        onCancel={(event) => {
          event.preventDefault();
          setPending(null);
        }}
      >
        <ReviewCard pending={pending} busy={busy} origin={{ projectName: project }} onApprove={() => void approve(pending)} onCancel={() => setPending(null)} />
      </Modal>
    )}
    {notices.length === 0 ? null : (
    <div className="carried-banner" role="status" data-testid="carried-extension-notice">
      {notices.map((notice) => (
        <span key={notice.name}>
          {notice.kind === 'unreviewed' ? (
            <Trans>This project includes the extension “{{ title: isolate(notice.title) }}”, which you have not reviewed.</Trans>
          ) : (
            <Trans>This project includes a version of the extension “{{ title: isolate(notice.title) }}” you have not reviewed.</Trans>
          )}
          {' '}
          <button type="button" className="button is-quiet" data-testid={`carried-review-${notice.name}`} onClick={() => void review(notice)}>
            <Trans>Review</Trans>
          </button>
        </span>
      ))}
    </div>
    )}
    </>
  );
}
