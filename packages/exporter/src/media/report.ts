/**
 * The coherence report: the one-source compile's Review row (coherence.md §8).
 */



import { COHERENCE_JSON_MIME, COHERENCE_MARKDOWN_MIME, coherenceReportJson, coherenceReportMarkdown } from '../coherence-report.js';
import { type MediaRequest, type MediaOutput, titleOf } from './shared.js';

/**
 * The coherence report (the one-source compile's Review row). It reports the project's findings file, not a selection of the
 * manuscript, so the selection is not read: the report is always the whole file. It is written for any project,
 * including one that never ran a check, which the report says in words.
 */
export function coherenceReportOutput(request: MediaRequest): MediaOutput {
  const input = {
    title: request.title,
    date: request.date,
    file: request.state.coherence,
    docTitle: (docId: string) => titleOf(request.state, docId),
    ...(request.reportWords === undefined ? {} : { words: request.reportWords }),
  };
  const json = request.format === 'coherence-json';
  const findings = request.state.coherence?.findings.length ?? 0;
  return {
    files: [
      json
        ? { name: `${request.base} (coherence report).json`, mimeType: COHERENCE_JSON_MIME, text: coherenceReportJson(input) }
        : { name: `${request.base} (coherence report).md`, mimeType: COHERENCE_MARKDOWN_MIME, text: coherenceReportMarkdown(input) },
    ],
    blockCount: 0,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes: [`coherence report: ${findings} finding(s) in the file`],
  };
}
