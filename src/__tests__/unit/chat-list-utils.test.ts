import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getArchiveDestination, updateSessionTitleInList } from '../../components/layout/chat-list-utils';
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

describe('getArchiveDestination', () => {
  it('navigates to the newest same-project sibling after archiving the current session', () => {
    const destination = getArchiveDestination('current', [
      { ...session('current', 'Current'), working_directory: '/project', updated_at: '2026-07-17 09:00:00' },
      { ...session('older', 'Older'), working_directory: '/project', updated_at: '2026-07-17 08:00:00' },
      { ...session('newest', 'Newest'), working_directory: '/project', updated_at: '2026-07-17 10:00:00' },
    ]);

    assert.equal(destination, '/chat/newest');
  });

  it('returns to chat root after archiving the only session in a project', () => {
    assert.equal(
      getArchiveDestination('only', [{ ...session('only', 'Only'), working_directory: '/project', updated_at: '2026-07-17 09:00:00' }]),
      '/chat',
    );
  });
});
