import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { updateSessionTitleInList } from '../../components/layout/chat-list-utils';
import type { ChatSession } from '../../types';

function session(id: string, title: string): ChatSession {
  return { id, title } as ChatSession;
}

describe('updateSessionTitleInList', () => {
  it('replaces only the renamed session title', () => {
    const sessions = [session('one', 'Old'), session('two', 'Other')];

    const updated = updateSessionTitleInList(sessions, 'one', 'New');

    assert.deepEqual(updated.map(item => item.title), ['New', 'Other']);
    assert.notEqual(updated, sessions);
  });
});
