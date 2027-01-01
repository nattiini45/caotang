/**
 * The workspace's own downloads: the project bundle (project-format §8), with the unused picture files offered for a sweep first
 * (pictures.md §6.5), and the activity log.
 */
/* lingui-set comment="Interpolated values: backup, badge, count, descendants, documents, error, file, folder, folderName, kind, label, position, shortcut, title, words" */

import type { ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { messageOf } from '@caotang/ids';
import type { RuntimeStore, SweepCandidate } from '@caotang/store';

import type { AgentController } from '../app/agent.js';
import { bundleNotSaved, fileNotSaved } from '../app/bundle-save.js';
import { exportBundle } from '../app/lifecycle.js';
import { saveDownloadedFile } from '../app/native-save.js';
import type { ProjectSession } from '../app/session.js';
import { ExportSweepOffer, sweepBeforeExport, sweepOfferBeforeExport } from '../media/PictureStorage.js';
import { useModalValue } from './modal.js';
import type { Report } from './shared.js';

export interface BundleExport {
  /** The bundle at once: the save indicator's and the stale tab's exports are rescues and never ask anything. */
  readonly exportNow: () => void;
  /** *Export bundle* from the toolbar and the picture notices: straight ahead when nothing is unused, or when the sweep cannot be checked. */
  readonly exportOffering: () => void;
  /** The activity log and the agent's turns as one Markdown file (agent-harness §5, command-bus §8). */
  readonly exportActivity: () => Promise<void>;
  /** The sweep's question, while it waits for the writer. */
  readonly sweepDialog: ReactNode;
}

export function useBundleExport(store: RuntimeStore, session: ProjectSession, agent: AgentController | null, report: Report): BundleExport {
  const [sweepOffer, setSweepOffer] = useModalValue<readonly SweepCandidate[]>('sweep');
  const exportWith = (before: string | null): void => {
    void (async () => {
      try {
        const bundle = await exportBundle(store, session);
        const notSaved = bundleNotSaved(await saveDownloadedFile(bundle.bytes, bundle.filename));
        if (notSaved !== null) {
          // The sweep already happened, so what it removed is said even when the save itself came to nothing.
          report(before === null ? notSaved : { text: `${before} ${notSaved.text}`, tone: notSaved.tone });
          return;
        }
        report({ text: [...(before === null ? [] : [before]), t`Exported ${{ file: bundle.filename }}.`, ...bundle.notices].join(' '), tone: 'info' });
      } catch (error) {
        // The sweep already happened, so what it removed is said even when the bundle itself could not be made.
        const failure = t`The bundle could not be made: ${{ error: messageOf(error) }}`;
        report({ text: before === null ? failure : `${before} ${failure}`, tone: 'error' });
      }
    })();
  };
  const exportNow = (): void => exportWith(null);
  const exportOffering = (): void => {
    void sweepOfferBeforeExport(session).then((candidates) => {
      if (candidates === null) exportNow();
      else setSweepOffer(candidates);
    });
  };
  const exportAfterSweep = (): void => {
    setSweepOffer(null);
    void sweepBeforeExport(session).then((swept) => {
      if (swept.proceed) exportWith(swept.text);
      else report({ text: swept.text, tone: 'error' });
    });
  };
  const exportActivity = async (): Promise<void> => {
    const { activityMarkdown } = await import('../app/activity-model.js');
    const projectName = session.state.manifest.project.name;
    const markdown = activityMarkdown({ title: projectName, entries: session.log.entries(), turns: agent?.snapshot().turns ?? [] });
    const stem = projectName.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
    const name = `${stem === '' ? 'project' : stem}${'-activity' + '.md'}`;
    const notSaved = fileNotSaved(await saveDownloadedFile(new TextEncoder().encode(markdown), name, 'text/markdown'));
    if (notSaved !== null) {
      report(notSaved);
      return;
    }
    report({ text: t`Exported the activity log as ${{ file: name }}.`, tone: 'info' });
  };
  const sweepDialog = (
    <ExportSweepOffer
      candidates={sweepOffer}
      onSweepThenExport={exportAfterSweep}
      onExport={() => {
        setSweepOffer(null);
        exportNow();
      }}
      onCancel={() => setSweepOffer(null)}
    />
  );
  return { exportNow, exportOffering, exportActivity, sweepDialog };
}
