/**
 * Owns the Settings Resources request log: the newest-first list of requests the provider service
 * sent (retries included), as labelled records on a narrow window and a table otherwise. It reads
 * the provider service's in-memory log; ProvidersSection renders it under the usage panel.
 */
/* lingui-set comment="Interpolated values: DEBOUNCE_MAX_MS, DEBOUNCE_MIN_MS, DEMO_PROFILE_NAME, checkpointCap, checkpointDays, completion, entryCount, error, field, keptCount, keptDocuments, max, min, model, note, number, problem, product, profile, prompt, provider, requestsTotal, role, size" */

import type { ReactNode } from 'react';
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { RequestLogEntry } from '@caotang/gateway';

import { timeLabel } from '../../app/activity-model.js';
import type { AppServices } from '../../app/services.js';
import { useNarrow } from '../narrow.js';

export function RequestLogPanel({ services }: { services: AppServices }): ReactNode {
  const narrow = useNarrow();
  const entries: RequestLogEntry[] = services.providers.requests.entries().slice().reverse();
  const names = new Map(services.providers.list().map((profile) => [profile.id, profile.name]));
  const entryCount = entries.length;
  const profileName = (entry: RequestLogEntry): string => names.get(entry.profileId) ?? entry.profileId;
  return (
    <section className="request-log" aria-labelledby="settings-requests">
      <h4 id="settings-requests">
        <Trans>Request log</Trans>
      </h4>
      <p className="muted">
        {entries.length === 0
          ? t`Requests, retries included. Nothing here holds a key or a message.`
          : t`The last ${plural(entryCount, { one: '# request', other: '# requests' })}, retries included. Nothing here holds a key or a message.`}
      </p>
      {entries.length === 0 ? (
        <p className="muted">
          <Trans>No request has been sent yet.</Trans>
        </p>
      ) : narrow ? (
        // A phone's Settings pane is narrower than these eight columns, so each request is a labelled record instead of a row of a
        // table that would scroll the whole pane sideways (ui-modules §0.6, the shape the usage records share).
        <ul className="records" data-testid="request-log" aria-label={t`Requests, newest first`}>
          {entries.map((entry, index) => (
            <li key={`${entry.at}:${index}`} data-outcome={entry.outcome}>
              <h5>
                <bdi>{timeLabel(entry.at)}</bdi> · {entry.outcome}
              </h5>
              <dl className="record-values">
                <div>
                  <dt><Trans>Profile</Trans></dt>
                  <dd><bdi>{profileName(entry)}</bdi></dd>
                </div>
                <div>
                  <dt><Trans>Attempt</Trans></dt>
                  <dd>{entry.attempt}</dd>
                </div>
                <div>
                  <dt><Trans>Outcome</Trans></dt>
                  <dd>{entry.outcome}</dd>
                </div>
                {entry.status === undefined ? null : (
                  <div>
                    <dt><Trans>Status</Trans></dt>
                    <dd>{entry.status}</dd>
                  </div>
                )}
                {entry.maxTokens === undefined ? null : (
                  <div>
                    <dt><Trans>Max tokens</Trans></dt>
                    <dd>{entry.maxTokens}</dd>
                  </div>
                )}
                <div>
                  <dt><Trans>Address</Trans></dt>
                  <dd className="request-url">{entry.url.replace(/^https?:\/\//, '')}</dd>
                </div>
                {entry.note === undefined && entry.errorKind === undefined ? null : (
                  <div>
                    <dt><Trans>Note</Trans></dt>
                    <dd>{entry.note ?? entry.errorKind}</dd>
                  </div>
                )}
              </dl>
            </li>
          ))}
        </ul>
      ) : (
        <table className="request-table" data-testid="request-log">
          <caption className="visually-hidden">
            <Trans>Requests, newest first</Trans>
          </caption>
          <thead>
            <tr>
              <th scope="col">
                <Trans>Time</Trans>
              </th>
              <th scope="col">
                <Trans>Profile</Trans>
              </th>
              <th scope="col">
                <Trans>Attempt</Trans>
              </th>
              <th scope="col">
                <Trans>Outcome</Trans>
              </th>
              <th scope="col">
                <Trans>Status</Trans>
              </th>
              <th scope="col">
                <Trans>Max tokens</Trans>
              </th>
              <th scope="col">
                <Trans>Address</Trans>
              </th>
              <th scope="col">
                <Trans>Note</Trans>
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry, index) => (
              <tr key={`${entry.at}:${index}`} data-outcome={entry.outcome}>
                <td>{timeLabel(entry.at)}</td>
                <td>{profileName(entry)}</td>
                <td>{entry.attempt}</td>
                <td>{entry.outcome}</td>
                <td>{entry.status ?? ''}</td>
                <td>{entry.maxTokens ?? ''}</td>
                <td className="request-url">{entry.url.replace(/^https?:\/\//, '')}</td>
                <td>{entry.note ?? entry.errorKind ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
