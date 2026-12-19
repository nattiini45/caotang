/**
 * The coherence report: the one-source compile's Review row (coherence.md §8).
 */

import { coherenceReportJson, coherenceReportMarkdown } from '../coherence-report.js';
import { mediaOutput, textFile, titleOf, type MediaOutput, type MediaRequest } from './shared.js';

/**
 * The coherence report. It reports the project's findings file, not a selection of the manuscript, so the selection is not
 * read: the report is always the whole file. It is written for any project, including one that never ran a check, which the
 * report says in words.
 */
export function coherenceReportOutput(request: MediaRequest): MediaOutput {
  const input = {
    title: request.title,
    date: request.date,
    file: request.state.coherence,
    docTitle: (docId: string) => titleOf(request.state, docId),
    ...(request.reportWords === undefined ? {} : { words: request.reportWords }),
  };
  const findings = request.state.coherence?.findings.length ?? 0;
  const file =
    request.format === 'coherence-json'
      ? textFile(request, `${request.base} (coherence report).json`, coherenceReportJson(input))
      : textFile(request, `${request.base} (coherence report).md`, coherenceReportMarkdown(input));
  return mediaOutput([file], [`coherence report: ${findings} finding(s) in the file`], { blocks: 0 });
}
