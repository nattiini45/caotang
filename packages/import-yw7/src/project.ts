/**
 * The yWriter project front matter (#291): `PROJECT` gives the title, author and word-target lines that become a
 * Research document, and `PROJECTNOTES` gives one Research document per project note. Read after the manuscript so
 * those documents follow the chapter research in the reading order.
 */

import { childElements, firstChild, type XmlElement } from '@caotang/import-read/xml';

import { field, int } from './fields.js';
import type { Yw7Project, Yw7Research } from './types.js';

/** The project's own metadata from `PROJECT`. */
export function readProject(root: XmlElement): Yw7Project {
  const projectEl = firstChild(root, 'PROJECT');
  const wordTarget = projectEl === undefined ? undefined : int(field(projectEl, 'WordTarget'));
  const wordTargetDeadline = projectEl === undefined ? undefined : field(projectEl, 'WordTargetEndDate');
  return {
    ...(projectEl === undefined || field(projectEl, 'Title') === undefined || field(projectEl, 'Title') === '' ? {} : { title: field(projectEl, 'Title') }),
    ...(projectEl === undefined || field(projectEl, 'AuthorName') === undefined || field(projectEl, 'AuthorName') === '' ? {} : { author: field(projectEl, 'AuthorName') }),
    ...(wordTarget === undefined || wordTarget <= 0 ? {} : { wordTarget }),
    ...(wordTargetDeadline === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(wordTargetDeadline) ? {} : { wordTargetDeadline }),
  };
}

/** Every `PROJECTNOTE` as its own Research document. */
export function readProjectNotes(root: XmlElement, markup: (text: string) => string): Yw7Research[] {
  const research: Yw7Research[] = [];
  const projectNotes = firstChild(root, 'PROJECTNOTES');
  if (projectNotes !== undefined) {
    for (const note of childElements(projectNotes, 'PROJECTNOTE')) {
      const title = field(note, 'Title') || 'Project note';
      const desc = field(note, 'Desc') ?? '';
      research.push({ title, body: `# ${title}\n\n${markup(desc)}` });
    }
  }
  return research;
}

/** The project's metadata as one Research document, or null when the project carries none of it. */
export function projectResearch(project: Yw7Project): Yw7Research | null {
  const projectLines = [
    ...(project.title === undefined ? [] : [`Title: ${project.title}`]),
    ...(project.author === undefined ? [] : [`Author: ${project.author}`]),
    ...(project.wordTarget === undefined ? [] : [`Word target: ${project.wordTarget}`]),
    ...(project.wordTargetDeadline === undefined ? [] : [`Word target deadline: ${project.wordTargetDeadline}`]),
  ];
  if (projectLines.length === 0) return null;
  return { title: 'yWriter project', body: ['# yWriter project', ...projectLines].join('\n') };
}
