/**
 * The findings tab's and the scene-declaration editor's view models (coherence.md §6.3, §7.1, §8, §5.2). Pure functions over the
 * coherence file and the project, so what the panels say is testable without a page. No React here.
 *
 * The parts live in `findings-model/`: `labels` (severity sections and label tables), `views` (finding cards, sections and
 * fact groups), `runs` (run history and scan scope), `declarations` (the scene-declaration editor's choices) and `fix` (the
 * Fix with agent plan). This module re-exports them as one model.
 */

export { FILTER_LABELS, SEVERITY_SECTIONS, checkLabelForRun, checkLabelOf, dayLabel, dismissalLabelOf, dismissalReasons, modeLabel, storyPartLabel } from './findings-model/labels.js';
export type { FindingFilter, ReasonView } from './findings-model/labels.js';
export { binderOrderOf, docTitleOf, findingMessageText, groupsByFact, isDraftableScene, nextOpenFindingId, openFindingCount, openFindingsOfScene, primaryQuoteOf, quoteIsCurrent, severitySections } from './findings-model/views.js';
export type { FindingGroupView, FindingView, QuoteView, SeveritySection } from './findings-model/views.js';
export { SCOPE_CHOICES, rerunScopeOf, runTimeLabel, runViewsOf, scanCoverageLine, scopeFor } from './findings-model/runs.js';
export type { RunView } from './findings-model/runs.js';
export { NOTE_LIMIT, afterCandidates, dialogueContainerChoices, inheritedStoryPart, inheritedStoryPartOf, povCandidates, sceneMetaOf, storyPartChoices } from './findings-model/declarations.js';
export { fixPlanFor } from './findings-model/fix.js';
export type { FixPlan } from './findings-model/fix.js';
