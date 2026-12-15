import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { SessionListItem } from '../../components/layout/SessionListItem';
import { AppRouterProvider } from '../../hooks/useAppRouter';
import type { AppRouter } from '../../lib/workspace-navigation/router-facade';
import { TooltipProvider } from '../../components/ui/tooltip';
import type { ChatSession } from '../../types';

const session: ChatSession = {
  id: 'session-1',
  title: 'A deliberately long session title that needs to wrap in the tooltip',
  created_at: '2026-09-10 09:00:00',
  updated_at: '2026-09-10 10:00:00',
  model: '',
  model_selection_id: '',
  system_prompt: '',
  working_directory: '',
  sdk_session_id: '',
  project_name: '',
  status: 'active',
  provider_name: '',
  provider_id: '',
  sdk_cwd: '',
  runtime_status: '',
  runtime_updated_at: '',
  runtime_error: '',
  workspace_directory: '',
  is_user_bound: false,
};

const router: AppRouter = {
  back() {}, forward() {}, refresh() {}, prefetch() {},
  push: () => true,
  replace: () => true,
  confirm: () => null,
};

test('does not render the session time inside the sidebar link', () => {
  const item = createElement(SessionListItem, {
    session,
    isActive: false,
    isArchiving: false,
    isSessionStreaming: false,
    needsApproval: false,
    hasCompletedResponse: false,
    formatRelativeTime: () => '1h',
    t: (key: string) => key,
    onArchive: () => undefined,
    onTogglePin: () => undefined,
  });
  const html = renderToStaticMarkup(
    createElement(AppRouterProvider, { router },
      createElement(TooltipProvider, null, item),
    ),
  );

  const link = html.match(/<a\b[^>]*>[\s\S]*?<\/a>/)?.[0] ?? '';
  assert.doesNotMatch(link, />1h</);
});
