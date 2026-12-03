/**
 * The writer-facing FDX import report, in a module of its own so asking for it never pulls the FDX renderer into a bundle.
 */

import type { FdxImportedScript } from './fdx.js';

function plural(count: number, one: string, many: string): string {
  return count === 1 ? `${count} ${one}` : `${count} ${many}`;
}

/**
 * What an FDX import will do, in the words the Import script dialog shows before anything is written: what it makes,
 * then the notes and dual dialogue it keeps (always shown, zero included, so the writer can see none were lost), then
 * what else it carries over. The notices say what it could not keep.
 */
export function describeFdxImport(script: FdxImportedScript): string[] {
  const scenes = script.nodes.filter((node) => node.kind === 'scene').length;
  const sections = script.nodes.length - scenes;
  const { report } = script;
  const lines = [
    `${plural(scenes, 'scene', 'scenes')} and ${plural(sections, 'section', 'sections')} will be made, in one undo step.`,
    `${plural(report.notes, 'script note', 'script notes')} kept as Fountain notes ([[…]]), which do not print.`,
    `${plural(report.dualDialogues, 'dual-dialogue pair', 'dual-dialogue pairs')} kept side by side (Fountain's ^).`,
  ];
  if (report.summaries > 0) lines.push(`${plural(report.summaries, 'scene summary', 'scene summaries')} kept as ${report.summaries === 1 ? 'a scene synopsis' : 'scene synopses'}.`);
  if (report.hiddenRuns > 0) lines.push(`${plural(report.hiddenRuns, 'run of hidden text', 'runs of hidden text')} kept as notes, not printed.`);
  if (report.outlineSections > 0) lines.push(`${plural(report.outlineSections, 'outline element or act break', 'outline elements and act breaks')} made ${report.outlineSections === 1 ? 'a section' : 'sections'}, which become folders.`);
  if (report.outlineSummaries > 0) lines.push(`${plural(report.outlineSummaries, 'Summary paragraph', 'Summary paragraphs')} kept as ${report.outlineSummaries === 1 ? 'a synopsis' : 'synopses'}.`);
  if (report.noteParagraphs > 0) lines.push(`${plural(report.noteParagraphs, 'Note paragraph', 'Note paragraphs')} kept as ${report.noteParagraphs === 1 ? 'a Fountain note' : 'Fountain notes'}.`);
  if (report.actEnds > 0) lines.push(`${plural(report.actEnds, 'End of Act line', 'End of Act lines')} kept as centred text.`);
  if (report.sceneTitles > 0) lines.push(`${plural(report.sceneTitles, 'scene title', 'scene titles')} used as binder ${report.sceneTitles === 1 ? 'title' : 'titles'}; the headings stay in the script.`);
  if (report.sceneColours > 0) lines.push(`${plural(report.sceneColours, 'scene colour', 'scene colours')} offered as binder labels through the import’s field mapping.`);
  if (report.castListLines > 0) {
    const kept = report.castListNotes > 0 ? ` (${report.castListNotes} too long for a codex description also kept in the script as ${report.castListNotes === 1 ? 'a note' : 'notes'})` : '';
    lines.push(`${plural(report.castListLines, 'Cast List line', 'Cast List lines')} taken out of the script and offered for the codex${kept}.`);
  }
  return lines;
}
