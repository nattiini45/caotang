import { expect, type Locator } from '@playwright/test';
import { test } from './test.js';
import { answerWith, attachShot } from './agent-run-support.js';
import { planThenAnswer } from './endpoint.js';
import { contrastOver, createGoalScene, GOAL_WORDS, openAgentIn, reopenByRow, rgbaOf, switchToGerman } from './goal-scene-flow.js';
import { waitForSaved } from './support.js';

const REVIEW_WORDS = {
  en: { optional: 'Add an independent review', required: 'Require this review to pass', criterion: 'Review criterion', passed: 'Review passed', needsWork: 'Review needs work' },
  de: { optional: 'Eine unabhängige Prüfung hinzufügen', required: 'Diese Prüfung muss bestanden werden', criterion: 'Prüfkriterium', passed: 'Prüfung bestanden', needsWork: 'Überarbeitung nötig' },
} as const;

/** Whether the control's fill is opaque, and the contrast of its text and of its edge against that fill. */
async function controlContrast(control: Locator) {
  const [background, text, edge] = await rgbaOf(control, ['background-color', 'color', 'border-color']);
  const over = (color: readonly number[]) => contrastOver([...color.slice(0, 3), color[3]! / 255], background!);
  return { opaque: background![3] === 255, text: over(text!), edge: over(edge!) };
}

for (const shell of ['classic', 'modern'] as const) {
  for (const locale of ['en', 'de'] as const) {
    for (const theme of ['light', 'dark'] as const) test.describe(() => {
      test.use({ shell, theme });

      test(`independent review remains explicit, isolated and durable (${shell}, ${locale}, ${theme})`, { tag: shell === 'modern' ? '@modern' : [] }, async ({ page }, testInfo) => {
        test.setTimeout(60_000);
        const words = { ...GOAL_WORDS[locale], ...REVIEW_WORDS[locale] };
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        const wire: { stream?: boolean; messages: { role: string; content: string }[]; tools?: unknown }[] = [];
        page.on('request', request => {
          if (request.method() === 'POST' && request.url().endsWith('/chat/completions')) wire.push(request.postDataJSON() as typeof wire[number]);
        });
        let requests = 0;
        let reviews = 0;
        const gate = theme === 'dark';
        const actorIntent = 'Clarify the departure synopsis without changing the scene.';
        const rubric = locale === 'de' ? 'Die Synopsis nennt die Abfahrtszeit.' : 'The synopsis names the departure time.';
        const synopsis = 'The ferry leaves at dawn.';
        const actor = planThenAnswer({ steps: [{ tool: 'synopsis.fill', params: { docs: ['Opening'], source: 'text', max_words: 30 }, expect: 'The departure is named.' }] }, 'Done.', synopsis);
        await answerWith(page, request => {
          requests += 1;
          if (request.system.includes('You are an independent verifier.')) {
            reviews += 1;
            expect(request.tools).toBeUndefined();
            expect(request.user).toContain(rubric);
            expect(request.user).toContain(synopsis);
            expect(request.user).not.toContain(actorIntent);
            expect(request.user).not.toContain('ACTOR_ONLY_REASONING');
            return { text: JSON.stringify({ pass: gate, reasons: gate ? [] : [locale === 'de' ? 'Die Abfahrt könnte deutlicher sein.' : 'The departure could be clearer.'] }), reasoning: 'VERIFIER_ONLY_REASONING' };
          }
          const reply = actor(request);
          return typeof reply === 'string' ? { text: reply, reasoning: 'ACTOR_ONLY_REASONING' } : { ...reply, reasoning: 'ACTOR_ONLY_REASONING' };
        });
        const title = `Review Book ${shell} ${locale} ${theme}`;
        await createGoalScene(page, title, shell);
        if (locale === 'de') await switchToGerman(page, shell);
        await openAgentIn(page, shell);
        await page.getByRole('button', { name: words.goal, exact: true }).click();
        const form = page.getByRole('form', { name: words.form, exact: true });
        await form.getByRole('textbox', { name: words.intent, exact: true }).fill(actorIntent);
        const synopses = form.getByRole('checkbox', { name: words.synopses, exact: true });
        await synopses.focus();
        await page.keyboard.press('Space');
        await expect(synopses).toBeChecked();
        const optional = form.getByRole('checkbox', { name: words.optional, exact: true });
        await expect(optional).not.toBeChecked();
        await optional.focus();
        await page.keyboard.press('Space');
        await expect(optional).toBeChecked();
        const required = form.getByRole('checkbox', { name: words.required, exact: true });
        await expect(required).not.toBeChecked();
        const criterion = form.getByRole('textbox', { name: words.criterion, exact: true });
        await expect(criterion).toHaveAttribute('aria-invalid', 'false');
        const start = form.getByRole('button', { name: words.start, exact: true });
        await start.click();
        await expect(criterion).toBeFocused();
        await expect(criterion).toHaveAttribute('aria-invalid', 'true');
        expect(requests).toBe(0);
        await criterion.fill(rubric);
        await expect(criterion).toHaveAttribute('aria-invalid', 'false');
        const appearance = await controlContrast(criterion);
        expect(appearance.opaque).toBe(true);
        expect(appearance.text).toBeGreaterThanOrEqual(4.5);
        expect(appearance.edge).toBeGreaterThanOrEqual(3);
        await required.focus();
        await page.keyboard.press('Space');
        await expect(required).toBeChecked();
        await page.keyboard.press('Space');
        await expect(required).not.toBeChecked();
        if (gate) await page.keyboard.press('Space');
        await expect(form.getByRole('spinbutton', { name: words.limit, exact: true })).toHaveValue('8');
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
          await criterion.scrollIntoViewIfNeeded();
          if (shell === 'modern') await expect(page.getByRole('status').filter({ hasText: /(?:Loading the binder|Der Binder wird geladen)/ })).toHaveCount(0);
          const overflow = await form.locator('.goal-composer-fields').evaluate(node => node.scrollWidth > node.clientWidth + 1);
          expect(overflow).toBe(false);
          await expect(start).toBeInViewport({ ratio: 1 });
          await attachShot(page, testInfo, `review-setup-${shell}-${locale}-${theme}-${width}.png`, 'Independent review setup');
        }
        await start.focus();
        await page.keyboard.press('Enter');
        const approval = page.getByTestId('plan-card').getByRole('button', { name: words.approve, exact: true });
        await expect(approval).toBeVisible();
        expect(reviews).toBe(0);
        await approval.click();
        const progress = page.getByRole('region', { name: /^Goal progress:|^Zielfortschritt:/ });
        const review = page.getByTestId('goal-independent-review');
        await expect(progress).toHaveAttribute('data-status', 'passed');
        await expect(review).toHaveAttribute('data-review-status', 'complete');
        await expect(review).toContainText(gate ? words.passed : words.needsWork);
        await expect(review).not.toContainText('VERIFIER_ONLY_REASONING');
        expect(reviews).toBe(1);
        const sent = wire.filter(request => request.messages[0]?.content.includes('You are an independent verifier.'));
        expect(sent).toHaveLength(1);
        expect(sent[0]?.messages.map(message => message.role)).toEqual(['system', 'user']);
        expect(sent[0]?.tools).toBeUndefined();
        expect(JSON.stringify(sent[0]?.messages)).not.toContain('ACTOR_ONLY_REASONING');
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
          await review.scrollIntoViewIfNeeded();
          expect(await review.evaluate(node => node.scrollWidth > node.clientWidth + 1)).toBe(false);
          await attachShot(page, testInfo, `review-result-${shell}-${locale}-${theme}-${width}.png`, 'Independent review result');
        }
        await waitForSaved(page);
        const beforeReload = requests;
        await reopenByRow(page, title, words.open);
        if (shell === 'modern') await page.keyboard.press('Control+j');
        await expect(page.getByTestId('goal-independent-review')).toHaveAttribute('data-review-status', 'complete');
        expect(requests).toBe(beforeReload);
        expect(reviews).toBe(1);
        expect(errors).toEqual([]);
      });
    });
  }
}
