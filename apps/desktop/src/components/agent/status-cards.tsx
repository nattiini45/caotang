/**
 * The status cards of one agent turn: consecutive calls grouped, each card with its tool name, risk,
 * status, elapsed time, delegation notes and result, and the step restore menu. Composed by
 * `agent/turn-block.tsx`.
 */
/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

import { useEffect, useState, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { groupCards, type StatusCard } from '@caotang/harness';
import { delegationViewOf, elapsedOf, formatElapsed, progressViewOf, stepMenuOf, type DelegationCardView } from '../../app/agent-model.js';
import { accessibleText } from '../../i18n/accessible-text.js';
import { UserText } from '../../i18n/UserText.js';
import { TurnMenu } from '../TurnMenu.js';

/** The status cards of one turn, consecutive calls grouped (agent-harness §8). */
export function StatusCards({ cards, steps }: { cards: readonly StatusCard[]; steps?: StepRestore }): ReactNode {
  useLingui();
  const items = groupCards(cards);
  return (
    <ol className="status-cards" aria-label={t`Tool calls`}>
      {items.map((item) =>
        item.kind === 'card' ? (
          <li key={item.card.id}>
            <StatusCardRow card={item.card} steps={steps} />
          </li>
        ) : (
          <li key={item.cards[0]?.id ?? item.turnId}>
            <details className="status-group" open={item.expanded}>
              <summary>
                {item.expanded
                  ? t`${{ count: item.cards.length }} calls · running`
                  : t`${{ count: item.cards.length }} calls · done`}
              </summary>
              {item.cards.map((card) => (
                <StatusCardRow key={card.id} card={card} steps={steps} />
              ))}
            </details>
          </li>
        ),
      )}
    </ol>
  );
}

/** What a finished turn lets the writer do with its steps: which can be restored to before, and how. */
interface StepRestore {
  readonly restorable: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onRestore: (stepId: string) => void;
}

const STATUS_WORDS: Readonly<Record<StatusCard['status'], string>> = {
  get 'pending-approval'() { return t`Waiting for approval`; },
  get running() { return t`Running`; },
  get done() { return t`Done`; },
  get cancelled() { return t`Cancelled`; },
  get failed() { return t`Failed`; },
};

function StatusCardRow({ card, steps }: { card: StatusCard; steps?: StepRestore }): ReactNode {
  const delegation = delegationViewOf(card);
  // A step of a finished turn, up to the last one that changed the project, can be restored to before it (a step that changed nothing starts the restore at the next one that did); a step that called an outside tool says its effects stay.
  const restorable = steps?.restorable.has(card.id) === true;
  const menu = stepMenuOf(card, restorable);
  const progress = progressViewOf(card);
  return (
    <article className={`status-card is-${card.status}`} data-tool={card.tool} data-status={card.status}>
      <header className="status-card-head">
        <code>{card.tool}</code>
        <span className={`badge is-risk-${card.risk.replace(/[^a-z]+/g, '-')}`}>{card.risk}</span>
        <span className={`status-pill is-${card.status}`}>{STATUS_WORDS[card.status]}</span>
        <ElapsedTime card={card} />
        {steps !== undefined && menu.show ? (
          <TurnMenu
            label={t`Rewind options for step ${{ step: card.tool }}`}
            testId="step-menu"
            note={menu.note}
            items={[
              {
                label: t`Restore project to before this step`,
                hint: t`Takes back this step and the ones after it. The steps before it stay.`,
                disabled: steps.disabled || !restorable,
                onSelect: () => steps.onRestore(card.id),
              },
            ]}
          />
        ) : null}
      </header>
      {delegation === undefined ? null : <DelegationBlock view={delegation} />}
      {progress === undefined ? null : (
        // The server's report on a call that is still running. The message is its own text, shown as text and labelled as the server's.
        <div className="status-card-progress" data-testid="call-progress">
          {progress.fraction === undefined ? null : <progress max={1} value={progress.fraction} aria-label={t`Progress of ${{ name: card.tool }}`} />}
          <span className="status-card-progress-count">{progress.label}</span>
          {progress.message === undefined ? null : (
            <p className="status-card-text status-card-progress-message">
              <span className="muted"><Trans>The server says: </Trans></span>
              {progress.message}
            </p>
          )}
        </div>
      )}
      {card.summary !== undefined || card.error !== undefined ? (
        // The result is collapsed once the call is done, and open when it failed, so the reason is in front of the writer.
        <details className="status-card-result" open={card.error !== undefined}>
          <summary>{card.error === undefined ? t`Result` : card.mayHaveActed === true ? t`Why it did not finish` : t`Why it did not run`}</summary>
          <p className={card.error === undefined ? 'status-card-text' : 'status-card-text is-error'}>{card.error ?? card.summary}</p>
        </details>
      ) : null}
      <details className="status-card-args">
        <summary><Trans>Arguments</Trans></summary>
        <pre>{JSON.stringify(card.args, null, 2)}</pre>
      </details>
    </article>
  );
}

/**
 * A delegated agent's part of its call's card (agent-harness §8): its name and reserved calls beside a word for how it stands, then
 * three disclosures, each a native `<details>` so the keyboard and a screen reader reach them: the brief it was given, its notes,
 * and its own trace rows. The call's summary and arguments stay below, as on every card.
 */
function DelegationBlock({ view }: { view: DelegationCardView }): ReactNode {
  return (
    <section className="delegation" aria-label={accessibleText(view.title)}>
      <p className="delegation-line">
        <strong>{view.title}</strong>
        <span className="muted">{view.reserved}</span>
        <span className="delegation-standing">{view.standing}</span>
      </p>
      <details className="delegation-brief">
        <summary><Trans>Brief</Trans></summary>
        <p className="status-card-text">{view.brief}</p>
        {view.scope.length > 0 ? <p className="status-card-text muted"><Trans>Starts from: <UserText value={view.scope.join(', ')} /></Trans></p> : null}
      </details>
      {view.result === undefined ? null : (
        <details className="delegation-result">
          <summary><Trans>Notes</Trans></summary>
          <p className="status-card-text">{view.result === '' ? t`The agent gave no notes.` : view.result}</p>
        </details>
      )}
      {view.proposed === undefined ? null : <p className="status-card-text delegation-proposed">{view.proposed}</p>}
      {view.trace.length === 0 ? null : (
        <details className="delegation-trace">
          <summary>{t`Transcript (${{ count: view.trace.length }})`}</summary>
          <ol>
            {view.trace.map((row) => (
              <li key={row.key}>{row.text}</li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}

/** A call's elapsed time: live while it runs, fixed once it finishes, and absent until it starts (agent-harness §8). */
function ElapsedTime({ card }: { card: StatusCard }): ReactNode {
  const running = card.startedAt !== undefined && card.finishedAt === undefined;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const elapsed = elapsedOf(card, now);
  if (elapsed === undefined) return null;
  return <span className="status-card-elapsed">{formatElapsed(elapsed)}</span>;
}
