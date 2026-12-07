/** Deep validation for the source import commands — sources-and-evidence.md §2.4. Kept beside the lazy import apply, not in the startup descriptors. */

import type { CommandDescriptor } from './command.js';
import { invalid, isRecord, limitExceeded, requireDeclaredParams, requireNonBlankString } from './params.js';
import { ok, type CommandError, type Result } from './result.js';
import type { SourceImportBatchParams, SourceImportItemParams, SourceImportParams } from './descriptors-sources.js';

export const SOURCE_IMPORT_BATCH_MAX = 20;

function validImportItem(value: unknown, path: string): Result<SourceImportItemParams, CommandError> {
  if (!isRecord(value)) return invalid(`${path} must be an object`, 'pass one staged source as an object', path);
  const extra = Object.keys(value).filter((key) => !['stagingId', 'fileName', 'via'].includes(key));
  if (extra.length > 0) return invalid(`${path} does not take ${extra.map((key) => `"${key}"`).join(', ')}`, 'pass only stagingId, fileName and via', path);
  const stagingId = requireNonBlankString(value, 'stagingId', { maxChars: 64 });
  if (!stagingId.ok) return stagingId;
  const fileName = requireNonBlankString(value, 'fileName', { maxChars: 512 });
  if (!fileName.ok) return fileName;
  const via = value['via'];
  if (via !== undefined && via !== 'file' && via !== 'drop' && via !== 'import') return invalid(`${path}.via must be "file", "drop" or "import"`, 'pass how the writer gave Caotang the file', `${path}.via`);
  return ok({ stagingId: stagingId.value, fileName: fileName.value, ...(via === undefined ? {} : { via }) });
}

const sourceImport: CommandDescriptor<SourceImportParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'compensable',
  validate: (params): Result<SourceImportParams, CommandError> => {
    const p = requireDeclaredParams('source.import', params);
    if (!p.ok) return p;
    return validImportItem(p.value, 'params');
  },
};

const sourceImportBatch: CommandDescriptor<SourceImportBatchParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'compensable',
  validate: (params): Result<SourceImportBatchParams, CommandError> => {
    const p = requireDeclaredParams('source.importBatch', params);
    if (!p.ok) return p;
    const raw = p.value['items'];
    if (!Array.isArray(raw) || raw.length === 0) return invalid('params.items must be a non-empty list of staged sources', 'pass at least one staged source', 'items');
    if (raw.length > SOURCE_IMPORT_BATCH_MAX) return limitExceeded(`params.items has ${raw.length} files; one batch is limited to ${SOURCE_IMPORT_BATCH_MAX}`, 'split the batch', 'items');
    const items: SourceImportItemParams[] = [];
    const seen = new Set<string>();
    for (const [index, entry] of raw.entries()) {
      const item = validImportItem(entry, `params.items[${index}]`);
      if (!item.ok) return item;
      if (seen.has(item.value.stagingId)) return invalid(`the batch names the staged source "${item.value.stagingId}" twice`, 'give each staged source one entry', `items[${index}].stagingId`);
      seen.add(item.value.stagingId);
      items.push(item.value);
    }
    return ok({ items });
  },
};


export const sourceImportValidationCommands = { sourceImport, sourceImportBatch } as const;
