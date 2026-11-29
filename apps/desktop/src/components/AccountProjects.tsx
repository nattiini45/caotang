import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useEffect, useState, type ReactNode } from 'react';

import type { AccountProjects } from '../../../desktop-shell/src/os-contract.cjs';
import { accountBridge } from '../app/native-os.js';
import { accessibleText } from '../i18n/accessible-text.js';

/**
 * The signed-in account's projects beside the local ones (desktop.md §Account connector). The shell hands over names and ids
 * only; opening one shows the sandboxed account window on that project. Nothing renders on the web build or before an account
 * host is running.
 */
export function AccountProjectsSection(): ReactNode {
  const [account] = useState(accountBridge);
  const [listed, setListed] = useState<AccountProjects>({ state: 'none', projects: [] });

  useEffect(() => {
    if (account === undefined) return;
    let current = true;
    const stop = account.onAccountProjects(setListed);
    void account.accountProjects().then((projects) => { if (current) setListed(projects); }, () => undefined);
    return () => {
      current = false;
      stop();
    };
  }, [account]);

  if (account === undefined || listed.state === 'none') return null;
  const open = (projectId?: string): void => { void account.openAccount(projectId); };
  return (
    <section className="home-section" aria-labelledby="home-account">
      <h2 id="home-account"><Trans>Account projects</Trans></h2>
      {listed.state === 'signed-out' ? (
        <div className="bring-row">
          <p className="muted"><Trans>Sign in once on this computer and your account projects stay in sync here.</Trans></p>
          <button type="button" className="button" onClick={() => open()}><Trans>Sign in to sync your projects</Trans></button>
        </div>
      ) : listed.state === 'locked' ? (
        <div className="bring-row">
          <p className="muted"><Trans>Enter your encryption passphrase once to see your account projects on this computer.</Trans></p>
          <button type="button" className="button" onClick={() => open()}><Trans>Unlock your account projects</Trans></button>
        </div>
      ) : listed.projects.length === 0 ? (
        <p className="muted"><Trans>There are no projects on your account yet. Create one in the browser.</Trans></p>
      ) : (
        <ul className="project-list">
          {listed.projects.map((project) => (
            <li key={project.id} className="project-row">
              <div className="project-meta">
                <bdi className="project-name">{project.name}</bdi>
                <span className="muted"><Trans>Synced with your account</Trans></span>
              </div>
              <div className="project-actions">
                <button type="button" className="button is-primary k-tonal" aria-label={t({ comment: 'Accessible name of the Open button on an account project. {name} is the project name.', message: `Open ${{ name: accessibleText(project.name) }} from your account` })} onClick={() => open(project.id)}>
                  <Trans context="project action">Open</Trans>
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
