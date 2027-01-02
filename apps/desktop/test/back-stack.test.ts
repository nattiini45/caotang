import { describe, expect, it } from 'vitest';

import { back, closed, EMPTY, opened, type BackEntry, type BackStack } from '../src/app/back-stack.js';

const stack = (...entries: BackEntry[]): BackStack => ({ entries });

describe('the back stack', () => {
  it('starts empty', () => {
    expect(EMPTY.entries).toEqual([]);
  });

  it('pushes each thing that opens, newest last', () => {
    const one = opened(EMPTY, 'panel');
    expect(one.entries).toEqual(['panel']);
    expect(opened(one, 'dialog').entries).toEqual(['panel', 'dialog']);
    expect(opened(opened(one, 'dialog'), 'account-project').entries).toEqual(['panel', 'dialog', 'account-project']);
  });

  it('leaves the stack alone when the thing already on top opens again', () => {
    const one = opened(EMPTY, 'panel');
    expect(opened(one, 'panel')).toBe(one);
  });

  it('removes the topmost entry of the kind that closed, leaving what is above it', () => {
    const three = stack('panel', 'dialog', 'account-project');
    expect(closed(three, 'dialog').entries).toEqual(['panel', 'account-project']);
    expect(closed(three, 'account-project').entries).toEqual(['panel', 'dialog']);
    expect(closed(stack('panel', 'dialog', 'dialog'), 'dialog').entries).toEqual(['panel', 'dialog']);
    expect(closed(three, 'panel').entries).toEqual(['dialog', 'account-project']);
  });

  it('changes nothing when something that is not open closes', () => {
    const one = opened(EMPTY, 'panel');
    expect(closed(one, 'dialog')).toBe(one);
    expect(closed(EMPTY, 'panel')).toBe(EMPTY);
  });
});

describe('what a back press does', () => {
  const clean = { unsentEdits: false, atHome: false };

  it('pops the top of the stack first, whatever is open', () => {
    expect(back(stack('panel', 'dialog', 'account-project'), { unsentEdits: true, atHome: false })).toEqual({
      kind: 'pop',
      entry: 'account-project',
      stack: stack('panel', 'dialog'),
    });
    expect(back(stack('panel', 'dialog'), clean)).toEqual({ kind: 'pop', entry: 'dialog', stack: stack('panel') });
    expect(back(stack('panel'), clean)).toEqual({ kind: 'pop', entry: 'panel', stack: EMPTY });
    expect(back(stack('dialog'), clean)).toEqual({ kind: 'pop', entry: 'dialog', stack: EMPTY });
  });

  it('pops an account project like any other thing', () => {
    expect(back(stack('account-project'), { unsentEdits: true, atHome: true })).toEqual({ kind: 'pop', entry: 'account-project', stack: EMPTY });
  });

  it('asks before leaving a project with unsent edits, inside a project and at Home alike', () => {
    expect(back(EMPTY, { unsentEdits: true, atHome: false })).toEqual({ kind: 'ask' });
    expect(back(EMPTY, { unsentEdits: true, atHome: true })).toEqual({ kind: 'ask' });
  });

  it('leaves a project with nothing unsent', () => {
    expect(back(EMPTY, clean)).toEqual({ kind: 'leave' });
  });

  it('lets the platform close the app when nothing is open at Home', () => {
    expect(back(EMPTY, { unsentEdits: false, atHome: true })).toEqual({ kind: 'close' });
  });
});
