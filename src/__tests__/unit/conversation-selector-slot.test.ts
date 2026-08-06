import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ConversationSelectorSlot } from '../../components/chat/ConversationSelectorSlot';

test('shows only a loading placeholder before conversation configuration is ready', () => {
  const html = renderToStaticMarkup(createElement(
    ConversationSelectorSlot,
    { ready: false },
    createElement('span', null, 'Recent Agent'),
  ));

  assert.match(html, /data-conversation-selector-loading="true"/);
  assert.doesNotMatch(html, /Recent Agent/);
});

test('shows the resolved selector after conversation configuration is ready', () => {
  const html = renderToStaticMarkup(createElement(
    ConversationSelectorSlot,
    { ready: true },
    createElement('span', null, 'Recent Agent'),
  ));

  assert.match(html, /Recent Agent/);
  assert.doesNotMatch(html, /data-conversation-selector-loading/);
});
