import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The agent panel as a spec drives it: an intent sent, a plan card approved, and the cards and the report read. Not a spec file: it is
 * imported. `open` and `close` are Classic's drawer; a Modern agent window is opened and closed by the spec (Ctrl+J, `agent-close`).
 */
export interface AgentPage {
  /** The panel, `agent-panel`. */
  readonly panel: Locator;
  /** The Intent box. */
  readonly intent: Locator;
  /** Opens the drawer when it is closed, and waits until it is open. */
  open(): Promise<void>;
  /** Closes the drawer with its toggle, and waits until it is closed. */
  close(): Promise<void>;
  /** Waits for the Intent box to take text, types `intent` and presses Send. */
  send(intent: string): Promise<void>;
  /** The plan card on screen. */
  planCard(): Locator;
  /** The card's Approve button: `step` for a one-step confirm card (Approve), `plan` for a plan (Approve plan). */
  approval(which?: 'step' | 'plan'): Locator;
  /** Clicks `approval(which)`. */
  approve(which?: 'step' | 'plan'): Promise<void>;
  /** The tool-call cards that hold `text`. */
  statusCard(text: string | RegExp): Locator;
  /** The turns' report texts. */
  report(): Locator;
}

export function agent(page: Page): AgentPage {
  const panel = page.getByTestId('agent-panel');
  const intent = page.getByRole('combobox', { name: 'Intent' });
  const planCard = (): Locator => page.getByTestId('plan-card');
  const approval = (which: 'step' | 'plan' = 'step'): Locator =>
    planCard().getByRole('button', { name: which === 'plan' ? 'Approve plan' : 'Approve', exact: true });
  return {
    panel,
    intent,
    async open() {
      if (!/\bis-open\b/.test((await panel.getAttribute('class')) ?? '')) await page.getByRole('button', { name: 'Agent', exact: true }).click();
      await expect(panel).toHaveClass(/is-open/);
    },
    async close() {
      await page.getByRole('button', { name: 'Hide the agent' }).click();
      await expect(panel).not.toHaveClass(/is-open/);
    },
    async send(text) {
      await expect(intent).toBeEnabled();
      await intent.fill(text);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
    },
    planCard,
    approval,
    async approve(which) {
      await approval(which).click();
    },
    statusCard: (text) => page.locator('.status-card', { hasText: text }),
    report: () => page.locator('.agent-report-text'),
  };
}

/**
 * Sends `intent` from the agent panel, to the active provider. The drawer is opened first when it is shut — a new project starts with
 * it shut, and closing the Skills dialog leaves it as it was — or when the caller asks for it with `open`.
 */
export async function sendIntent(page: Page, intent: string, opts: { open?: boolean } = {}): Promise<void> {
  const panel = agent(page);
  if (opts.open === true || !(await panel.intent.isVisible())) await panel.open();
  await panel.send(intent);
}
