import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getArchiveDestination,
  groupSessionsByProject,
  updateSessionTitleInList,
} from '../../components/layout/chat-list-utils';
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

describe('groupSessionsByProject', () => {
  it('sorts project groups by display name instead of recent activity', () => {
    const groups = groupSessionsByProject([
      {
        ...session('alpha', 'Alpha session'),
        working_directory: '/projects/alpha',
        project_name: 'Alpha',
        updated_at: '2026-07-17 08:00:00',
      },
      {
        ...session('zeta', 'Zeta session'),
        working_directory: '/projects/zeta',
        project_name: 'Zeta',
        updated_at: '2026-07-17 10:00:00',
      },
    ], key => key === 'chatList.noProject' ? 'No Project' : key);

    assert.deepEqual(groups.map(group => group.displayName), ['Alpha', 'Zeta']);
  });

  it('keeps sessions within each project sorted by most recent activity', () => {
    const groups = groupSessionsByProject([
      {
        ...session('older', 'Older session'),
        working_directory: '/projects/alpha',
        project_name: 'Alpha',
        updated_at: '2026-07-17 08:00:00',
      },
      {
        ...session('newer', 'Newer session'),
        working_directory: '/projects/alpha',
        project_name: 'Alpha',
        updated_at: '2026-07-17 10:00:00',
      },
    ], key => key === 'chatList.noProject' ? 'No Project' : key);

    assert.deepEqual(groups[0].sessions.map(item => item.id), ['newer', 'older']);
  });
});
