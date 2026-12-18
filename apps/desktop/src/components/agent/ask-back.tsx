/**
 * The ask-back card (agent-harness §2): why a turn stopped and the next actions it offers, including
 * the window-recovery actions that compact the conversation or start a new session. Composed by
 * `agent/turn-block.tsx` and `components/AgentPanel.tsx`.
 */
/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

import type { ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { Button } from '@ui-sdk/react/button';
import type { AskBack } from '@caotang/harness';
import { askBackOptions } from '../../app/agent-model.js';
import { formatCount } from '../../i18n/locale.js';

const ASKBACK_TITLES: Readonly<Record<AskBack['code'], string>> = {
  get needs_input() { return t`Needs your input`; },
  get conflict() { return t`The text changed under this draft`; },
  get verify_failed() { return t`The change did not check out`; },
  get anchor_unresolvable() { return t`The selected text could not be found`; },
  get budget_exhausted() { return t`The run reached a limit`; },
  get hook_blocked() { return t`A hook stopped the step`; },
};

/** The ask-back envelope (agent-harness §2): why the turn stopped and the next actions it offers, as a card. */
export interface WindowRecovery {
  readonly disabled: boolean;
  readonly canCompact: boolean;
  readonly onCompact: () => void;
  readonly onNew: () => void;
  readonly onProviders?: () => void;
}

export function AskBackCard({ askBack, windowRecovery }: { askBack: AskBack; windowRecovery?: WindowRecovery }): ReactNode {
  useLingui();
  const options = askBackOptions(askBack);
  const window = askBack.window;
  return (
    <aside className={`askback is-${askBack.code}`} aria-label={ASKBACK_TITLES[askBack.code]}>
      <h4>{ASKBACK_TITLES[askBack.code]}</h4>
      <p>{window === undefined ? askBack.reason : t`This request needs about ${{ promptTokens: formatCount(window.promptTokens) }} prompt tokens plus ${{ reserveTokens: formatCount(window.reserveTokens) }} reserved tokens. The model window is ${{ windowTokens: formatCount(window.windowTokens) }} tokens. No request was sent.`}</p>
      {window === undefined ? null : <>
        <p><Trans>A larger budget does not enlarge this model’s window. Choose a model with a larger window in Settings › Providers, compact the earlier Chat conversation, or start a new session. Send your request again when ready.</Trans></p>
        <p className="muted"><Trans>Compact makes a separate Background request within your current limits. It does not retry the stopped request or change the manuscript.</Trans></p>
        {windowRecovery === undefined ? null : <div className="agent-memory-actions">
          <Button className="button" data-agent-confirm={t`Compact makes a separate Background request within your current limits. It does not retry the stopped request or change the manuscript.`} disabled={windowRecovery.disabled || !windowRecovery.canCompact} onClick={windowRecovery.onCompact}><Trans>Compact Chat conversation</Trans></Button>
          <Button className="button is-quiet" disabled={windowRecovery.disabled} onClick={windowRecovery.onNew}><Trans>Start a new session</Trans></Button>
          {windowRecovery.onProviders === undefined ? null : <Button className="button is-quiet" disabled={windowRecovery.disabled} onClick={windowRecovery.onProviders}><Trans>Open provider settings</Trans></Button>}
        </div>}
      </>}
      {askBack.candidates !== undefined && askBack.candidates.length > 0 ? (
        <ul className="askback-candidates">
          {askBack.candidates.map((candidate) => (
            <li key={`${candidate.from}:${candidate.to}`}>
              {t`characters ${{ from: candidate.from }}–${{ to: candidate.to }}, ${{ similarity: Math.round(candidate.similarity * 100) }}% alike`}
            </li>
          ))}
        </ul>
      ) : null}
      {window === undefined && options.length > 0 ? (
        <ul className="askback-options" aria-label={t`Next steps`}>
          {options.map((option) => (
            <li key={option}>{option}</li>
          ))}
        </ul>
      ) : null}
    </aside>
  );
}
