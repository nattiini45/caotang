// @vitest-environment node

import { i18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { afterEach, describe, expect, it } from 'vitest';

import { activateEnglish } from '../src/i18n/runtime.js';
import { messages } from '../src/i18n/locales/de/messages.po';

const labelMessage = msg`“{value}” is not a label of this project:`;

describe('the import vocabulary German sentence (#928)', () => {
  afterEach(() => activateEnglish());

  it('uses the feminine article for Beschriftung', () => {
    i18n.load('de', messages);
    i18n.activate('de');
    expect(i18n._(labelMessage.id, { value: 'Major' })).toBe('„Major“ ist keine Beschriftung dieses Projekts:');
  });
});
