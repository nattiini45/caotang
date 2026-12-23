/**
 * The writer's word for each permission mode in the agent panel (agent-harness §4), used by the
 * header's mode fieldset, each turn's mode line and the checkpoint row. Shared by
 * `components/AgentPanel.tsx` and `agent/turn-summary.tsx`.
 */

import { t } from '@lingui/core/macro';
import type { PermissionMode } from '@caotang/harness';

export const MODE_LABELS: Readonly<Record<PermissionMode, string>> = {
  get 'plan-only'() { return t`Plan only`; },
  get ask() { return t`Ask`; },
  get 'accept-edits'() { return t`Accept edits`; },
  get auto() { return t`Auto`; },
};
