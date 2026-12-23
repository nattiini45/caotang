/**
 * The agent panel's header: its title or toggle, the provider line, the window's Close button, the
 * model picker, the permission-mode fieldset, sessions, the step line, spend and the Stop button.
 * Composed by `components/AgentPanel.tsx`.
 */
/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

import type { ReactNode, RefObject } from 'react';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { Button } from '@ui-sdk/react/button';
import type { AgentController, AgentSnapshot } from '../../app/agent.js';
import type { ChatModelView } from '../../app/chat-model.js';
import type { keyboardLayoutStore } from '../../app/keymap.js';
import { shortcutLabel } from '../../app/keymap.js';
import { ChatModelPicker } from '../ChatModelPicker.js';
import { AgentSessions } from '../AgentSessions.js';
import { THINKING_LEVEL_NAMES } from '../thinking-levels.js';
import { MODE_LABELS } from './mode-labels.js';
import { MODE_HINTS } from '../../app/agent-model.js';

export function PanelHeader({ snapshot, inWindow, open, onToggle, named, model, onPickModel, narrow, onClose, keyboardLayout, agent, stepStatus, goalWaiting, spend, stopButtonRef, goalStopFocusedRef }: {
  readonly snapshot: AgentSnapshot;
  readonly inWindow: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly named: string | null;
  readonly model: ChatModelView | undefined;
  readonly onPickModel: ((profileId: string, model: string, thinking?: string) => void) | undefined;
  readonly narrow: boolean;
  readonly onClose?: () => void;
  readonly keyboardLayout: ReturnType<typeof keyboardLayoutStore.snapshot>;
  readonly agent: AgentController;
  readonly stepStatus: string;
  readonly goalWaiting: boolean;
  readonly spend: string | undefined;
  readonly stopButtonRef: RefObject<HTMLButtonElement | null>;
  readonly goalStopFocusedRef: RefObject<boolean>;
}): ReactNode {
  const { i18n } = useLingui();
  return (
    <header className="agent-head">
      {inWindow ? (
        <h2 className="agent-title">{t`Agent`}</h2>
      ) : (
        // aria-controls names the body only while the body is rendered: a closed drawer has no element with that id.
        <button type="button" className="button is-quiet agent-toggle" aria-expanded={open} aria-controls={open ? 'agent-body' : undefined} onClick={onToggle}>
          {open ? t`Hide the agent` : t`Agent`}
        </button>
      )}
      <span className="agent-provider" data-testid="agent-provider">
        {named === null ? t`No provider` : t`Provider: ${{ provider: named }}`}
      </span>
      {inWindow ? (
        <Button
          className="button agent-close"
          data-testid="agent-close"
          title={t`Close the agent (${{ shortcut: shortcutLabel('agent-toggle', keyboardLayout) }}). A running turn keeps working.`}
          onClick={onClose}
        >
          {t({ message: 'Close', context: 'agent window' })}
        </Button>
      ) : null}
      {model === undefined || onPickModel === undefined || snapshot.providerIsDemo ? null : (
        <ChatModelPicker
          groups={model.groups}
          value={model.value}
          levels={model.levels.map((level) => ({ id: level, label: i18n._(THINKING_LEVEL_NAMES[level]) }))}
          thinking={model.thinking}
          unasked={model.unasked}
          showConnection={narrow}
          disabled={snapshot.busy}
          onPick={(profileId, chosen) => onPickModel(profileId, chosen)}
          onPickThinking={(level) => {
            if (model.value !== null) onPickModel(model.value.profileId, model.value.model, level);
          }}
        />
      )}
      {/* The permission mode (agent-harness §4): a radio group named by its visible label, in the header so it shows with the drawer closed too. */}
      <fieldset className="agent-mode" data-testid="agent-mode">
        <legend><Trans>Mode</Trans></legend>
        {snapshot.modes.map((mode) => (
          <label key={mode} className={`agent-mode-option${snapshot.mode === mode ? ' is-on' : ''}`} title={MODE_HINTS[mode]}>
            <input type="radio" name="agent-mode" value={mode} checked={snapshot.mode === mode} onChange={() => agent.setMode(mode)} />
            <span>{MODE_LABELS[mode]}</span>
          </label>
        ))}
      </fieldset>
      <AgentSessions agent={agent} snapshot={snapshot} />
      {/* A card that waits for the writer is the turn's state, not work: the turn is still open, so Send stays off, but the header says so. */}
      {/* The step line names where the turn is, with the drawer open or closed. It is a live region that polite-announces a change
          of step, not each streamed word: the line is derived from the task list and only moves when the step does. */}
      {snapshot.pending !== null || snapshot.busy ? (
        <span className={goalWaiting ? 'agent-busy is-goal-waiting' : 'agent-busy'} role="status" aria-live="polite" data-testid="agent-step" title={stepStatus}>
          {stepStatus}
        </span>
      ) : null}
      {/* What the run has used of the limits the writer set: tokens, cost, steps and time worked, after each model call. */}
      {spend === undefined || (!snapshot.busy && snapshot.pending === null) ? null : (
        <span className="agent-spend" data-testid="agent-spend">
          {spend}
        </span>
      )}
      {snapshot.stoppable ? (
        <button
          type="button"
          className="button is-danger agent-stop"
          ref={stopButtonRef}
          data-testid="agent-stop"
          disabled={snapshot.stopping}
          onFocus={() => { goalStopFocusedRef.current = snapshot.activeGoalId !== null; }}
          onBlur={(event) => { if (event.relatedTarget !== null) goalStopFocusedRef.current = false; }}
          title={snapshot.activeGoalId === null ? t`Stop the turn (${{ shortcut: shortcutLabel('agent-stop', keyboardLayout) }} with the Intent box empty)` : t`Stop the whole goal (${{ shortcut: shortcutLabel('agent-stop', keyboardLayout) }} with the Intent box empty)`}
          onClick={() => agent.stop()}
        >
          {snapshot.stopping ? t`Stopping…` : t`Stop`}
        </button>
      ) : null}
      {/* What Stop, a note or the queue just did, for a screen reader: a status the header's step line does not carry. */}
      <p className="visually-hidden" role="status" aria-live="polite" data-testid="agent-announcement">
        {snapshot.announcement}
      </p>
    </header>
  );
}
