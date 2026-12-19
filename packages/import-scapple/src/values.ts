/**
 * The Scapple value readers (#295): a numeric attribute with its fallback, a child element's text, and a colour
 * string normalised to its three numbers — shared by the note, style and shape readers.
 */

import { firstChild, textOf, type XmlElement } from '@caotang/import-read/xml';

export const numberOf = (value: string | undefined, fallback = 0): number => {
  const parsed = Number(value ?? '');
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const childText = (element: XmlElement, name: string): string => {
  const child = firstChild(element, name);
  return child === undefined ? '' : textOf(child);
};

/** A space-separated colour as its three numbers with five decimals, or undefined when it is not one. */
export function colorOf(text: string): string | undefined {
  const parts = text.trim().split(/\s+/).map(Number);
  return parts.length >= 3 && parts.slice(0, 3).every((part) => Number.isFinite(part)) ? parts.slice(0, 3).map((part) => part.toFixed(5)).join(' ') : undefined;
}

export function sameColor(left: string | undefined, right: string | undefined): boolean {
  if (left === undefined || right === undefined) return false;
  const a = left.split(' ').map(Number);
  const b = right.split(' ').map(Number);
  return a.every((part, index) => Math.abs(part - (b[index] ?? 99)) < 0.002);
}
