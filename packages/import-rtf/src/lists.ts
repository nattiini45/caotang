/**
 * RTF lists: the list table (`\list` with each level's `\levelnfc` number format), the override table (`\ls` → list), and the
 * counters that number ordered items. A list paragraph becomes a Markdown list item: ordered when its visible `\listtext` is a
 * number or its level's format is a numbering one, a bullet otherwise.
 */

import type { ParaProps } from './group.js';
import { ORDERED_NFC } from './words.js';

export class ListTable {
  /** List id → each level's number format. */
  private readonly lists = new Map<number, number[]>();
  /** `\ls` value → list id. */
  private readonly overrides = new Map<number, number>();
  /** `ls:ilvl` → the last number given at that level. */
  private readonly counters = new Map<string, number>();
  private list: { id: number; levels: number[] } | undefined;
  private override: { listId: number; ls: number } | undefined;

  /** A word inside `\listtable`. */
  listWord(word: string, param: number | undefined): void {
    const list = this.list;
    if (word === 'list') this.list = { id: 0, levels: [] };
    else if (list === undefined) return;
    else if (word === 'listlevel') list.levels.push(23);
    else if (word === 'levelnfc' && list.levels.length > 0) list.levels[list.levels.length - 1] = param ?? 0;
    else if (word === 'listid') {
      list.id = param ?? 0;
      this.lists.set(list.id, list.levels);
    }
  }

  /** A word inside `\listoverridetable`. */
  overrideWord(word: string, param: number | undefined): void {
    const override = this.override;
    if (word === 'listoverride') this.override = { listId: 0, ls: 0 };
    else if (override === undefined) return;
    else if (word === 'listid') override.listId = param ?? 0;
    else if (word === 'ls') {
      override.ls = param ?? 0;
      this.overrides.set(override.ls, override.listId);
    }
  }

  /**
   * The Markdown list marker for a paragraph, or undefined when it is not a list item (which also restarts the numbering).
   * `onLetters` is told when a letter or Roman numeral is written as a digit.
   */
  prefix(props: ParaProps, listText: string | undefined, onLetters: () => void): string | undefined {
    if (props.ls <= 0 && listText === undefined) {
      this.counters.clear();
      return undefined;
    }
    const marker = (listText ?? '').replace(/[\s\u00A0]+/g, ' ').trim();
    const nfc = this.lists.get(this.overrides.get(props.ls) ?? -1)?.[props.ilvl];
    const shown = /^(\d{1,9})[.)]?$/.exec(marker) ?? /^([0-9A-Za-z]{1,6})[.)]$/.exec(marker);
    const ordered = shown !== null || (marker.length === 0 && nfc !== undefined && ORDERED_NFC.has(nfc));
    // Deeper levels restart when a shallower item comes.
    for (const key of [...this.counters.keys()]) {
      const [ls, lvl] = key.split(':').map(Number);
      if (ls === props.ls && (lvl ?? 0) > props.ilvl) this.counters.delete(key);
    }
    if (!ordered) return `${'  '.repeat(props.ilvl)}- `;
    const key = `${props.ls}:${props.ilvl}`;
    const counted = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, counted);
    const digits = shown !== null && /^\d+$/.test(shown[1] ?? '');
    if (shown !== null && !digits) onLetters();
    return `${'   '.repeat(props.ilvl)}${digits ? Number(shown[1]) : counted}. `;
  }
}
