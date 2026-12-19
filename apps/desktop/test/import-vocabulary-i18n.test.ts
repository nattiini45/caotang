// @vitest-environment node

import { i18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { describe, expect, it } from 'vitest';

import { messages } from '../src/i18n/locales/de/messages.po';
import { setupEnglish } from './support/i18n.js';

const labelMessage = msg`“{value}” is not a label of this project:`;

describe('the import vocabulary German sentence (#928)', () => {
  setupEnglish({ before: false, after: true });

  it('uses the feminine article for Beschriftung', () => {
    i18n.load('de', messages);
    i18n.activate('de');
    expect(i18n._(labelMessage.id, { value: 'Major' })).toBe('„Major“ ist keine Beschriftung dieses Projekts:');
  });
});
