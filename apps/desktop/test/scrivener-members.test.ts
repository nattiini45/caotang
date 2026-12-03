import { describe, expect, it } from 'vitest';

import { scrivenerMemberNeeded } from '../src/import-preview/scrivener-members.js';

describe('scrivenerMemberNeeded', () => {
  it('keeps only project, synopsis, notes and prose members', () => {
    expect(scrivenerMemberNeeded('Book.scriv/Book.scrivx')).toBe(true);
    expect(scrivenerMemberNeeded('Book.scriv/Book.scrivproj')).toBe(true);
    expect(scrivenerMemberNeeded('Book.scriv/Files/Data/ABC/content.rtf')).toBe(true);
    expect(scrivenerMemberNeeded('Book.scriv/Files/Data/ABC/notes.rtf')).toBe(true);
    expect(scrivenerMemberNeeded('Book.scriv/Files/Data/ABC/synopsis.txt')).toBe(true);
    expect(scrivenerMemberNeeded('Book.scriv/Files/Data/ABC/content.docx')).toBe(false);
    expect(scrivenerMemberNeeded('Book.scriv/Files/Data/ABC/content.comments')).toBe(true);
    expect(scrivenerMemberNeeded('Book.scriv/Snapshots/ABC.snapshots/one.rtf')).toBe(true);
    expect(scrivenerMemberNeeded('Book.scriv/Snapshots/ABC.snapshots/index.xml')).toBe(true);
    expect(scrivenerMemberNeeded('Book.scriv/Files/Data/ABC/snapshots/one.rtf')).toBe(true);
    expect(scrivenerMemberNeeded('Book.scriv/Settings/compile.xml')).toBe(false);
    expect(scrivenerMemberNeeded('Book.scriv/QuickLook/Thumbnail.jpg')).toBe(false);
    expect(scrivenerMemberNeeded('Book.scriv/Files/search.indexes')).toBe(false);
  });
});
