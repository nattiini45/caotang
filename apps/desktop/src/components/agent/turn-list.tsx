/**
 * The agent panel's list of turns: turn blocks in panel order, with consecutive rewound turns in one
 * collapsed block. Composed by `components/AgentPanel.tsx`, which wires each turn's callbacks.
 */
/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

import type { ReactNode } from 'react';
import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import type { ProjectState } from '@caotang/store';
import type { TurnView } from '../../app/agent-model.js';
import type { AgentController, AgentSnapshot } from '../../app/agent.js';
import type { ProjectSession } from '../../app/session.js';
import { unresolvedNotice } from '../../app/review-text.js';
import type { TranscriptionRouteChoice } from '../PlanCard.js';
import type { ReportCitation } from '../cited-answer.js';
import type { Report } from '../shared.js';
import type { WindowRecovery } from './ask-back.js';
import { restoreOf, type PendingRestore } from './restore.js';
import { TurnBlock, runsOf } from './turn-block.js';

export function TurnList({ turns, snapshot, project, session, transcriptionRoutes, pictureNames, windowRecovery, agent, report, openRestore, rewind, onOpenCitation, onOpenRecord }: {
  readonly turns: readonly TurnView[];
  readonly snapshot: AgentSnapshot;
  readonly project: ProjectState;
  readonly session: ProjectSession;
  readonly transcriptionRoutes: readonly TranscriptionRouteChoice[];
  readonly pictureNames: ReadonlyMap<string, string>;
  readonly windowRecovery: WindowRecovery;
  readonly agent: AgentController;
  readonly report: Report;
  readonly openRestore: (next: PendingRestore) => void;
  readonly rewind: (turnId: string) => void;
  readonly onOpenCitation?: (citation: ReportCitation) => void;
  readonly onOpenRecord?: (recordId: string) => void;
}): ReactNode {
  useLingui();
  return (
    <ol className="agent-turns" aria-label={t`Turns`}>
      {runsOf(turns).map((run) => {
        const blocks = run.turns.map((turn) => (
          <TurnBlock
            key={turn.turnId}
            turn={turn}
            snapshot={snapshot}
            project={project}
            session={session}
            transcriptionRoutes={transcriptionRoutes}
            pictureNames={pictureNames}
            stands={turn.checkpoint !== null && session.undo.group(turn.checkpoint.undoGroupId) !== undefined}
            canRewind={agent.canRewind(turn.turnId)}
            onFork={() => { void agent.forkSession(turn.turnId); }}
            onDecide={(decision) => agent.answer(decision)}
            onReviewedInDialog={(stepIndex) => agent.markReviewedInDialog(stepIndex)}
            restorable={agent.restorableSteps(turn.turnId)}
            onRestore={(turnId, summary, both) => openRestore(restoreOf(agent, turnId, summary, both))}
            onRestoreStep={(turnId, summary, stepId) => openRestore(restoreOf(agent, turnId, summary, false, stepId))}
            onRewind={rewind}
            onRunHeld={(turnId) => void agent.runHeldPlan(turnId)}
            windowRecovery={windowRecovery}
            onOpenCitation={onOpenCitation}
            {...(onOpenRecord === undefined ? {} : { onOpenRecord })}
            onResolveReview={(turnId, mode) => {
              // The card offers this only while it shows a pending count, so nothing settled means the marks are still there.
              if (agent.resolveReview(turnId, mode) === 0) report({ text: unresolvedNotice(), tone: 'info' });
            }}
          />
        ));
        const turnCount = run.turns.length;
        return run.rewound ? (
          // Rewound turns are kept, not deleted: the writer can read them and take their project changes back.
          <li key={run.turns[0]!.turnId} className="agent-rewound">
            <details data-testid="agent-rewound">
              <summary>
                {plural(turnCount, { one: 'Rewound - not sent to the model (# turn)', other: 'Rewound - not sent to the model (# turns)' })}
              </summary>
              <ol className="agent-turns" aria-label={t`Rewound turns`}>
                {blocks}
              </ol>
            </details>
          </li>
        ) : (
          blocks
        );
      })}
    </ol>
  );
}
