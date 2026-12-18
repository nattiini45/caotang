/**
 * The agent panel's goal entry: whether the lazy goal form is loaded and showing, its focus targets and
 * where focus goes when it closes. Used by `components/AgentPanel.tsx`.
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { AgentController, AgentSnapshot } from '../../app/agent.js';

export function usePanelGoal({ agent, snapshot, allowGoals }: {
  readonly agent: AgentController;
  readonly snapshot: AgentSnapshot;
  readonly allowGoals: boolean;
}) {
  const [goalOpen, setGoalOpen] = useState(false);
  const [goalLoaded, setGoalLoaded] = useState(false);
  const goalButtonRef = useRef<HTMLButtonElement>(null);
  const stopButtonRef = useRef<HTMLButtonElement>(null);
  const goalStopFocusedRef = useRef(false);
  const previousGoal = useRef(snapshot.activeGoalId);
  const goalComposerId = useId();
  const goalEntryBlocked = snapshot.busy || snapshot.pending !== null || snapshot.offer !== null;
  const goalShowing = allowGoals && !goalEntryBlocked && (goalOpen || snapshot.goalDraft !== null);
  const goalWasShowing = useRef(goalShowing);
  useEffect(() => {
    if (goalWasShowing.current && !goalShowing) (snapshot.activeGoalId === null ? goalButtonRef : stopButtonRef).current?.focus();
    const settled = previousGoal.current !== null && snapshot.activeGoalId === null;
    if (settled && goalStopFocusedRef.current && document.activeElement === document.body) goalButtonRef.current?.focus();
    if (settled) goalStopFocusedRef.current = false;
    previousGoal.current = snapshot.activeGoalId;
    goalWasShowing.current = goalShowing;
  }, [goalShowing, snapshot.activeGoalId]);
  const closeGoal = (): void => {
    setGoalLoaded(true);
    setGoalOpen(false);
    if (snapshot.goalDraft !== null) agent.clearGoalDraft(snapshot.goalDraft.id);
  };
  return { goalOpen, setGoalOpen, goalLoaded, setGoalLoaded, goalButtonRef, stopButtonRef, goalStopFocusedRef, goalComposerId, goalEntryBlocked, goalShowing, closeGoal };
}
