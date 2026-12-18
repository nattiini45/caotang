/**
 * The Kanka world-history index (#293): one line per event and per calendar reminder that is not a birth or a death
 * (those sit on the entity's own page as its lifespan). Pure; the reader writes the heading in the writer's language.
 */

import type { KankaEntity } from './entity.js';
import { reminderDate, type KankaLabels } from './pages.js';

/** The world-history list for every event and dated reminder, or null when the campaign has none. */
export function buildHistory(entities: readonly KankaEntity[], labels: KankaLabels): { title: string; body: string } | null {
  const historyLines: string[] = [];
  for (const entity of entities) {
    if (entity.module === 'events') historyLines.push(`- ${entity.date === '' ? '' : `${entity.date} — `}${entity.name}`);
    for (const reminder of entity.reminders) {
      if (reminder.typeId === 2 || reminder.typeId === 3) continue;
      const date = reminderDate(reminder, labels);
      historyLines.push(`- ${date === '' ? '' : `${date} — `}${entity.name}${reminder.comment === '' ? '' : ` (${reminder.comment})`}`);
    }
  }
  return historyLines.length === 0 ? null : { title: 'World history', body: historyLines.join('\n') };
}
