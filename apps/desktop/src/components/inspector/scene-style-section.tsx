/**
 * The export style section of the inspector (../InspectorSections.tsx): one scene's export style — Normal or Section —
 * which decides whether the compile prints the scene's title as a heading. The change goes through the command bus.
 */
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import type { ReactNode } from 'react';
import { SCENE_STYLES } from '@caotang/bus';
import { isolate } from '@caotang/i18n';
import type { TreeNode } from '@caotang/store';
import { setSceneStyle, succeeded } from '../actions.js';
import type { ProjectSession } from '../../app/session.js';
import { useReport, useSession } from '../shared.js';

/* lingui-set comment="Names, titles, notes and thread handles are writer content. kind is a stored document or knowledge-relation token; count is the number of mentions." */

export function SceneStyleSection({ session, node }: { session: ProjectSession; node: TreeNode }): ReactNode {
  useSession(session);
  useLingui();
  const report = useReport();
  const stored = node.style ?? 'normal';
  const known = (SCENE_STYLES as readonly string[]).includes(stored);
  return (
    <section className="inspector-section" aria-label={t`Export style`} data-testid="scene-style">
      <label className="scene-field">
        <span className="field-label"><Trans>Export style</Trans></span>
        <select aria-label={t`Export style`} value={stored} onChange={(event) => succeeded(setSceneStyle(session, node.id, event.target.value), report)}>
          {known ? null : <option value={stored} disabled>{t`${{ style: isolate(stored) }} (unknown, exported as Normal)`}</option>}
          {SCENE_STYLES.map((style) => <option key={style} value={style}>{style === 'normal' ? t`Normal` : t`Section`}</option>)}
        </select>
      </label>
      <p className="field-note"><Trans>Section prints this scene’s title as a heading above it in Word, EPUB, Markdown and plain-text files.</Trans></p>
    </section>
  );
}
