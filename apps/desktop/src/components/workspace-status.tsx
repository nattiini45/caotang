/**
 * The workspace's status line (ui-modules §5.3): the one message it shows, the things that say one on their own (the spare copy of the
 * unsaved text, today's target), and the running model review.
 */
/* lingui-set comment="Interpolated values: backup, badge, count, descendants, documents, error, file, folder, folderName, kind, label, position, shortcut, title, words" */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { pictureStorageReport, type RuntimeStore } from '@caotang/store';

import { currentInterface } from '../app/interface.js';
import { deviceTimeZone } from '../app/native-os.js';
import { evictionVariantApplies, type EvictionFacts } from '../app/picture-notices.js';
import { dismissBannerForVisit, isBannerDismissedForVisit } from '../app/storage.js';
import type { PendingFailure } from '../app/pending-journal.js';
import type { ProjectSession } from '../app/session.js';
import { crossedTarget, localDayOfIso, targetProgress, wordsWrittenToday, type TargetProgress } from '../app/session-progress.js';
import { LazyBoundary } from './lazy-view.js';
import { modalStack } from './modal-stack.js';
import { ReportChannel, type Report, type StatusMessage } from './shared.js';
import { BrowserNotices } from './workspace-views.js';

/** The status line's message and the report that sets it, held back while Modern's dialogs cover the line (ReportChannel). */
export function useStatusReport(notice: string | null): { readonly message: StatusMessage | null; readonly report: Report; readonly dismiss: () => void } {
  const [message, setMessage] = useState<StatusMessage | null>(notice === null ? null : { text: notice, tone: 'info' });
  const channel = useMemo(() => new ReportChannel(), []);
  const report = useCallback((next: StatusMessage) => {
    const shown = channel.next(next, currentInterface() === 'modern' && modalStack.getSnapshot().kind === 'open');
    if (shown !== null) setMessage(shown);
  }, [channel]);
  useEffect(() => modalStack.subscribe(() => {
    if (modalStack.getSnapshot().kind === 'empty') channel.reveal();
  }), [channel]);
  const dismiss = useCallback(() => {
    channel.dismiss();
    setMessage(null);
  }, [channel]);
  return { message, report, dismiss };
}

/**
 * The typing not yet saved cannot be kept in this browser's storage (pending-journal.ts): said once each time it starts, so the writer
 * knows that only the autosave and the leave prompt stand between a reload and the last words.
 */
export function usePendingFailureNotice(session: ProjectSession, report: Report): void {
  useEffect(() => {
    let told: PendingFailure | null = null;
    return session.subscribe(() => {
      const failure = session.pendingFailure();
      if (failure !== null && failure !== told) {
        report({
          text:
            failure === 'too-large'
              ? t`The unsaved text is too large to keep a spare copy in this browser, so a reload in the next moment could lose it.`
              : t`This browser would not keep a spare copy of the unsaved text, so a reload in the next moment could lose it.`,
          tone: 'info',
        });
      }
      told = failure;
    });
  }, [session, report]);
}

/**
 * Today's words toward the daily target: the stored words, read now and every few seconds so a sitting that ends elsewhere still counts,
 * and the open sitting. Crossing the target says so once a day and never nudges (goals-progress §2.1); the day is kept in memory only,
 * so a reload on the same day may say it again.
 */
export function useDailyTarget(store: RuntimeStore, session: ProjectSession, dailyTargetWords: number | undefined, report: Report): TargetProgress {
  const [storedToday, setStoredToday] = useState(0);
  useEffect(() => {
    let alive = true;
    const read = (): void => {
      void wordsWrittenToday(store, Date.now(), deviceTimeZone()).then((words) => {
        if (alive) setStoredToday(words);
      });
    };
    read();
    const timer = window.setInterval(read, 3_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [store, session]);
  const target = targetProgress(storedToday + session.sittingWords(), dailyTargetWords);
  const metRecord = useRef<{ readonly met: boolean; readonly day: string | null }>({ met: target.met, day: null });
  useEffect(() => {
    const day = localDayOfIso(new Date().toISOString()) ?? '';
    const previous = metRecord.current;
    const crossed = crossedTarget(previous, { met: target.met, day });
    metRecord.current = { met: target.met, day: crossed ? day : previous.day };
    if (crossed) report({ text: t`Today’s target is met.`, tone: 'info' });
  }, [target.met, report]);
  return target;
}

/** The status line's message, with its link and Dismiss, and the folder save that is under way. */
export function StatusLine({ message, folderSaving, onDismiss }: { message: StatusMessage | null; folderSaving: boolean; onDismiss: () => void }): ReactNode {
  if (message === null && !folderSaving) return null;
  return (
    <div className={`status-line is-${message?.tone ?? 'info'}`} role={message?.tone === 'error' ? 'alert' : 'status'} data-state={folderSaving ? 'saving' : undefined}>
      <span>
        {message?.text}
        {message?.link ? (
          <>
            <button type="button" className="status-link" onClick={message.link.onClick}>
              {message.link.label}
            </button>
            {message.link.after}
          </>
        ) : null}
        {folderSaving ? <>{message === null ? null : ' '}<Trans>Saving to the folder…</Trans></> : null}
      </span>
      {message === null ? null : <button type="button" className="button is-quiet" onClick={onDismiss}>
        <Trans>Dismiss</Trans>
      </button>}
    </div>
  );
}

/** The model review while it runs: where to see it, and how to stop it. */
export function ReviewStatus({ session, onShow }: { session: ProjectSession; onShow: () => void }): ReactNode {
  const review = session.coherenceReview.snapshot();
  if (review.kind !== 'running') return null;
  return (
    <div className="status-line" role="status" data-testid="review-status" data-state="running">
      <span><Trans>The model review is running.</Trans></span>
      <button type="button" className="button is-quiet" onClick={onShow}><Trans>Show review</Trans></button>
      <button type="button" className="button is-quiet" disabled={review.stopRequested} onClick={() => session.coherenceReview.stop()}><Trans>Stop the review</Trans></button>
    </div>
  );
}

/**
 * The browser-storage banner, or for a project with pictures and no folder the picture-aware notices (PictureNotices) in its place.
 * A hosted project shows neither.
 */
export function useStorageNotices(
  session: ProjectSession,
  { hosted, narrow, onExport, onSaveToFolder }: { hosted: boolean; narrow: boolean; onExport: () => void; onSaveToFolder: (() => void) | undefined },
): ReactNode {
  const [bannerDismissed, setBannerDismissed] = useState(() => isBannerDismissedForVisit());
  const durability = session.durability();
  const pictureStorage = pictureStorageReport(session.state);
  const pictureFacts: EvictionFacts = {
    persisted: durability.persisted,
    folderAttached: session.assetsInFolder(),
    pictureCount: pictureStorage.recordCount,
    pictureBytes: pictureStorage.totalBytes,
  };
  const showStorageBanner = durability.persisted === false && !bannerDismissed && !evictionVariantApplies(pictureFacts);
  if (hosted || (!showStorageBanner && pictureFacts.pictureCount === 0)) return null;
  // A status region is a div: ARIA does not allow the role on an aside. The banner always says something, so its loading line holds
  // its place; the picture notices are usually empty, so they hold none and the view under them does not jump.
  return (
    <LazyBoundary label={t`Browser storage`} variant={showStorageBanner ? 'pane' : 'notice'}>
      <BrowserNotices onExport={onExport} {...(showStorageBanner
        ? { narrow, durability, onDismiss: () => { dismissBannerForVisit(); setBannerDismissed(true); } }
        : { projectId: session.projectId, facts: pictureFacts, ...(onSaveToFolder === undefined ? {} : { onSaveToFolder }) })} />
    </LazyBoundary>
  );
}
