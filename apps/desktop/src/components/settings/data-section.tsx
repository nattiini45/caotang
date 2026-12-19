/**
 * Owns the Settings Data section: the browser storage answer, the picture storage meter, the
 * checkpoint budget with its trim action and retention limits form, the agent session data
 * panel and the demo profile note. Settings.tsx renders it for its section and passes the
 * session, store and storage bridge in.
 */
/* lingui-set comment="Interpolated values: DEBOUNCE_MAX_MS, DEBOUNCE_MIN_MS, DEMO_PROFILE_NAME, checkpointCap, checkpointDays, completion, entryCount, error, field, keptCount, keptDocuments, max, min, model, note, number, problem, product, profile, prompt, provider, requestsTotal, role, size" */

import { useEffect, useReducer, useState, type FormEvent, type ReactNode } from 'react';
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { pictureStorageReport, snapshotBudget, type RuntimeStore, type SnapshotBudget } from '@caotang/store';

import type { AppServices } from '../../app/services.js';
import type { Durability, ProjectSession } from '../../app/session.js';
import { readDurability, durabilitySentence, formatBytes, usageSentence, type StorageHost, browserStorageHost } from '../../app/storage.js';
import { CHECKPOINT_DAYS_MAX, CHECKPOINT_CAP_MAX } from '../../app/settings.js';
import { DEMO_PROFILE_NAME } from '../../app/providers.js';
import { AgentSessionData } from '../AgentSessionData.js';
import { PictureStorageMeter } from '../PictureStorageMeter.js';
import { formatCount, useComposingEnter } from '../shared.js';
import { FormMessage } from './form-message.js';

export function DataSection({
  services,
  session,
  store,
  storage,
}: {
  services: AppServices;
  session: ProjectSession | null;
  store: RuntimeStore | null;
  storage?: StorageHost | null;
}): ReactNode {
  const host = storage === undefined ? browserStorageHost() : storage;
  const [loaded, setLoaded] = useState<Durability | null>(null);
  const [budget, setBudget] = useState<SnapshotBudget | null>(null);
  // Why the count failed, if it did. Without it the section says "Counting" for ever, which is a lie about a read that has ended.
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const current = services.settings.current();
  const [cap, setCap] = useState(String(current.retention.checkpointCap));
  const [days, setDays] = useState(String(current.retention.checkpointDays));
  // The limits save on Enter (ui-modules §2.5): the mark from the keydown keeps a composing Enter from saving them.
  const ime = useComposingEnter();

  // With a project open, its session holds the browser's answer. From the projects screen the browser is asked again.
  useEffect(() => {
    if (session !== null) return;
    let alive = true;
    void readDurability(host).then((next) => {
      if (alive) setLoaded(next);
    });
    return () => {
      alive = false;
    };
  }, [session, host]);
  const durability = session === null ? loaded : session.durability();

  const [budgetVersion, bumpBudget] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let alive = true;
    if (session === null || store === null) return;
    void snapshotBudget(store, session.projectId).then(
      (next) => {
        if (!alive) return;
        setBudget(next);
        setBudgetError(null);
      },
      (error: unknown) => {
        if (!alive) return;
        setBudget(null);
        setBudgetError(error instanceof Error ? error.message : String(error));
      },
    );
    return () => {
      alive = false;
    };
  }, [session, store, budgetVersion]);

  const trim = (): void => {
    if (session === null) return;
    setMessage(null);
    void session.trimSnapshots().then(
      () => {
        bumpBudget();
        setMessage(t`Trimmed to the limits. The count below is what is left.`);
      },
      (error: unknown) =>
        setMessage(t`The trim did not finish: ${{ error: error instanceof Error ? error.message : String(error) }}`),
    );
  };

  const saveLimits = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (ime.takesSubmit()) return;
    const nextCap = Number(cap);
    const nextDays = Number(days);
    if (!Number.isInteger(nextCap) || nextCap < 1 || nextCap > CHECKPOINT_CAP_MAX) {
      setMessage(t`The checkpoint limit is a whole number from 1 to ${{ max: formatCount(CHECKPOINT_CAP_MAX) }}.`);
      return;
    }
    if (!Number.isInteger(nextDays) || nextDays < 1 || nextDays > CHECKPOINT_DAYS_MAX) {
      setMessage(t`The retention is a whole number of days from 1 to ${{ max: CHECKPOINT_DAYS_MAX }}.`);
      return;
    }
    void services.settings.update({ retention: { checkpointCap: nextCap, checkpointDays: nextDays } }).then((error) => {
      setMessage(error ?? t`Saved. The limits apply to the projects you open from now on, and to the next trim.`);
    });
  };

  // Counted lines take bare names: an ICU plural selector written as a member expression would reach the
  // catalogue as a positional `{0}` instead of `{count, plural, …}`.
  const keptCount = budget?.count ?? 0;
  const keptDocuments = budget?.documents ?? 0;
  const retention = session?.retentionLimits() ?? { checkpointCap: 0, checkpointDays: 0 };
  const checkpointCap = retention.checkpointCap;
  const checkpointDays = retention.checkpointDays;

  return (
    <section className="settings-section" aria-labelledby="settings-data">
      <h3 id="settings-data">
        <Trans>Data</Trans>
      </h3>

      <section className="storage-row" aria-labelledby="settings-storage">
        <h4 id="settings-storage">
          <Trans>Storage</Trans>
        </h4>
        <p data-testid="storage-status">
          {durability === null ? t`Checking this browser’s storage…` : durabilitySentence(durability)}
        </p>
        {durability !== null && usageSentence(durability) !== null ? <p className="muted">{usageSentence(durability)}</p> : null}
        <p className="muted" data-testid="storage-location">
          <Trans>Storage location: this browser (read-only in the browser app).</Trans>
        </p>
      </section>

      {session === null ? null : <PictureStorageMeter report={pictureStorageReport(session.state)} durability={durability} />}

      <section aria-labelledby="settings-checkpoints">
        <h4 id="settings-checkpoints">
          <Trans>Checkpoints</Trans>
        </h4>
        {session === null ? (
          <p className="muted">
            <Trans>Open a project to see its checkpoints.</Trans>
          </p>
        ) : budgetError !== null ? (
          <p className="muted" role="alert">
            {t`The checkpoints could not be counted: ${{ error: budgetError }}`}{' '}
            <button
              type="button"
              className="button is-quiet"
              onClick={() => {
                setBudgetError(null);
                bumpBudget();
              }}
            >
              <Trans>Try again</Trans>
            </button>
          </p>
        ) : budget === null ? (
          <p className="muted">
            <Trans>Counting the checkpoints…</Trans>
          </p>
        ) : (
          <dl className="budget" data-testid="snapshot-budget">
            <dt>
              <Trans>Kept</Trans>
            </dt>
            <dd>
              {t`${plural(keptCount, { one: '# checkpoint', other: '# checkpoints' })} across ${plural(keptDocuments, { one: '# document', other: '# documents' })}`}
            </dd>
            <dt>
              <Trans>Size</Trans>
            </dt>
            <dd>{t`about ${{ size: formatBytes(budget.estimatedBytes) }}`}</dd>
            <dt>
              <Trans>Limit</Trans>
            </dt>
            <dd>
              {t`${plural(checkpointCap, { one: '# checkpoint', other: '# checkpoints' })}, kept ${plural(checkpointDays, { one: '# day', other: '# days' })}`}
            </dd>
          </dl>
        )}
        {session !== null ? (
          <button type="button" className="button" onClick={trim}>
            <Trans>Trim to the limits now</Trans>
          </button>
        ) : null}
        <form className="settings-form" onKeyDown={ime.noteKey} onSubmit={saveLimits}>
          <label>
            <span>
              <Trans>Checkpoints kept per project</Trans>
            </span>
            <input type="number" min={1} max={CHECKPOINT_CAP_MAX} value={cap} onChange={(event) => setCap(event.target.value)} />
          </label>
          <label>
            <span>
              <Trans>Days a checkpoint is kept</Trans>
            </span>
            <input type="number" min={1} max={CHECKPOINT_DAYS_MAX} value={days} onChange={(event) => setDays(event.target.value)} />
          </label>
          <button type="submit" className="button">
            <Trans>Save the limits</Trans>
          </button>
        </form>
      </section>

      <FormMessage message={message === null ? null : { text: message, tone: 'info' }} />
      <AgentSessionData services={services} session={session} store={store} />
      <p className="muted">
        <Trans>
          The demo profile is named “{DEMO_PROFILE_NAME}”. A bundle export is the copy to keep: browser storage can be cleared.
        </Trans>
      </p>
    </section>
  );
}

