/**
 * Small presentational pieces every panel uses: `EmptyState` for a panel with nothing to show,
 * `More` for help or advanced controls on demand (Stageshow polish, #360), and `ModernFold` for
 * advanced settings folded under one line in Modern (#363). Exported through `shared.tsx`.
 */

import type { ReactNode } from 'react';

import { useInterface } from '../../app/use-interface.js';
import { panelState, type PanelState } from '../../app/panel-state.js';
import { accessibleText } from '../../i18n/accessible-text.js';

/**
 * Advanced settings folded under one line in Modern (#363): a `<details>` with the kit's summary row. Classic shows the children as
 * they always were, unwrapped.
 */
export function ModernFold({ label, className, children }: { label: string; className: string; children: ReactNode }): ReactNode {
  const shell = useInterface();
  return shell === 'modern' ? (
    <details className={className}>
      <summary>{label}</summary>
      {children}
    </details>
  ) : (
    children
  );
}

/* ------------------------------------------------------------------ *
 * Small presentational pieces.
 * ------------------------------------------------------------------ */

export function EmptyState({
  title,
  children,
  actions,
  glyph,
  state = 'empty',
}: {
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  glyph?: ReactNode;
  state?: PanelState;
}): ReactNode {
  return (
    <section className="empty-state" aria-label={accessibleText(title)} {...panelState(state)}>
      {glyph}
      <h2>{title}</h2>
      {children ? <div className="empty-text">{children}</div> : null}
      {actions ? <div className="empty-actions">{actions}</div> : null}
    </section>
  );
}

/**
 * Help or advanced controls on demand (Stageshow polish, #360): a `<details>` with the kit's summary in Modern. Classic shows it open
 * with its summary hidden and the box laid out as if it were not there (styles.css `.k-more`), so Classic's panels do not change.
 */
export function More({ summary, className = '', children }: { summary: ReactNode; className?: string; children: ReactNode }): ReactNode {
  const shell = useInterface();
  return (
    <details className={`k-more ${className}`} open={shell === 'classic'}>
      <summary>{summary}</summary>
      {children}
    </details>
  );
}
