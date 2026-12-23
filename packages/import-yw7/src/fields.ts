/**
 * The yWriter field helpers (#291): reading one child element's trimmed text, the integers and flags its fields hold,
 * and the caps that shorten a title, a note or a synopsis while naming the cut as a loss. Shared by the codex,
 * scene, chapter and project readers.
 */

import { firstChild, textOf, type XmlElement } from '@caotang/import-read/xml';

import type { Yw7Loss } from './types.js';

export const BODY_CHARS = 1_000_000;
export const NOTE_CHARS = 50_000;
export const SYNOPSIS_CHARS = 2_000;

export const cut = (text: string, chars: number): string => (text.length <= chars ? text : `${text.slice(0, chars - 1).trimEnd()}…`);

export const cutTitle = (title: string, losses: Yw7Loss[]): string => {
  const chars = [...title];
  if (chars.length <= 200) return title;
  losses.push({ code: 'field', subject: 'truncated-title', title, value: '200', message: `The title "${title}" is too long; text after 200 characters is left out.` });
  return `${chars.slice(0, 199).join('').trimEnd()}…`;
};

export const cutReported = (text: string, chars: number, losses: Yw7Loss[], title: string, detail: string): string => {
  if (text.length > chars) losses.push({ code: 'field', subject: 'truncated-notes', title, detail, value: String(chars), message: `The ${detail} of "${title}" is too long; text after ${chars} characters is left out.` });
  return cut(text, chars);
};

export const int = (text: string | undefined): number | undefined => {
  if (text === undefined || !/^-?\d+$/.test(text.trim())) return undefined;
  const value = Number(text.trim());
  return Number.isSafeInteger(value) ? value : undefined;
};

export const field = (element: XmlElement, name: string): string | undefined => {
  const child = firstChild(element, name);
  return child === undefined ? undefined : textOf(child).trim();
};

export const flag = (text: string | undefined): boolean => text === '1' || text === '-1';
