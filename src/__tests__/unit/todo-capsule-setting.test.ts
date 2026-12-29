import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { GET as getAppSettings, PUT as putAppSettings } from '@/app/api/settings/app/route';
import { getSetting, setSetting } from '@/lib/db';

test('TodoList capsule is always shown above the message input with no toggle or sidebar fallback', () => {
  const capsule = readFileSync('src/components/chat/SessionTodoCapsule.tsx', 'utf8');
  const chat = readFileSync('src/components/chat/ChatView.tsx', 'utf8');
  const workspace = readFileSync('src/components/workspace/RightWorkspacePanel.tsx', 'utf8');

  assert.equal(existsSync('src/hooks/useTodoCapsulePreference.ts'), false);
  assert.equal(existsSync('src/components/chat/SessionTodoPanel.tsx'), false);
  assert.equal(existsSync('src/components/workspace/WorkspaceSharedPanels.tsx'), false);
  assert.doesNotMatch(capsule, /useTodoCapsulePreference|showTodoCapsule|show_todo_capsule/);
  assert.match(capsule, /useSessionTodos\(sessionId\)/);
  assert.match(capsule, /capsuleAvailable = capsulePresent && tasks\.length > 0/);
  assert.match(capsule, /if \(!capsuleAvailable\) return null/);
  assert.match(chat, /<SessionTodoCapsule/);
  assert.doesNotMatch(workspace, /WorkspaceSharedPanels|SessionTodoPanel/);
});

test('TodoList capsule renders completed over total and uses delayed hover details', () => {
  const capsule = readFileSync('src/components/chat/SessionTodoCapsule.tsx', 'utf8');

  assert.match(capsule, /status === 'completed'/);
  assert.match(capsule, /completed === tasks\.length/);
  assert.match(capsule, /t\('todos\.finished'\)/);
  assert.match(capsule, /t\('todos\.inProcess'\)/);
  assert.match(capsule, /\{progressLabel\} \{completed\} \/ \{tasks\.length\}/);
  assert.match(capsule, /HOVER_DELAY_MS = 200/);
  assert.match(capsule, /PopoverContent/);
  assert.match(capsule, /PopoverTrigger asChild/);
  assert.match(capsule, /type="button"/);
  assert.match(capsule, /aria-label=\{t\('todos\.title'\)\}/);
  assert.match(capsule, /side="top"/);
  assert.match(capsule, /sideOffset=\{4\}/);
  assert.match(capsule, /absolute bottom-1 left-1\/2/);
  assert.match(capsule, /w-\[360px\]/);
  assert.match(capsule, /rounded-full border border-border\/40 bg-background/);
  assert.doesNotMatch(capsule, /rounded-full bg-primary\//);
  assert.match(capsule, /if \(openedByHover\.current\) event\.preventDefault\(\)/);
  assert.match(capsule, /onClick=\{\(\) => \{/);
  assert.match(capsule, /onCloseAutoFocus=/);
  assert.match(capsule, /closedByHover/);
  assert.doesNotMatch(capsule, /onFocus|tabIndex/);
});

test('TodoList portal closes when the conversation is not interactive', () => {
  const capsule = readFileSync('src/components/chat/SessionTodoCapsule.tsx', 'utf8');
  const shell = readFileSync('src/components/chat/ChatSessionShell.tsx', 'utf8');

  assert.match(capsule, /useConversationVisibility/);
  assert.match(capsule, /const \{ present, interactive \} = useConversationVisibility\(\)/);
  assert.match(capsule, /capsulePresent = present && !hidden/);
  assert.match(capsule, /portalAvailable = interactive && !hidden/);
  assert.match(capsule, /capsuleAvailable = capsulePresent && tasks\.length > 0/);
  assert.match(capsule, /setOpen\(nextOpen && portalAvailable\)/);
  assert.match(capsule, /if \(!capsuleAvailable\) return null/);
  assert.match(capsule, /data-todo-capsule/);
  assert.match(capsule, /portalAvailable && \(/);
  assert.match(capsule, /useLayoutEffect/);
  assert.match(capsule, /setOpen\(false\)/);
  assert.match(shell, /const conversationPresent = conversationPhase !== 'hidden'/);
  assert.match(shell, /present=\{conversationPresent\}/);
  assert.match(shell, /interactive=\{conversationVisible\}/);
});

test('general settings and i18n no longer expose the TodoList display toggle', () => {
  const settings = readFileSync('src/components/settings/GeneralSection.tsx', 'utf8');
  const route = readFileSync('src/app/api/settings/app/route.ts', 'utf8');
  const en = readFileSync('src/i18n/en.ts', 'utf8');
  const zh = readFileSync('src/i18n/zh.ts', 'utf8');

  assert.doesNotMatch(settings, /show_todo_capsule|showTodoCapsule|TODO_DISPLAY_PREFERENCE_CHANGED_EVENT/);
  assert.doesNotMatch(route, /show_todo_capsule/);
  assert.doesNotMatch(en, /settings\.showTodoCapsule/);
  assert.doesNotMatch(zh, /settings\.showTodoCapsule/);
});

test('app settings API gracefully ignores legacy show_todo_capsule values', async () => {
  const previousLocale = getSetting('locale');
  try {
    setSetting('show_todo_capsule', 'false');

    const getRes = await getAppSettings();
    assert.equal(getRes.status, 200);
    const getBody = await getRes.json() as { settings: Record<string, string> };
    assert.equal('show_todo_capsule' in getBody.settings, false);

    const putRes = await putAppSettings(new NextRequest('http://localhost/api/settings/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { show_todo_capsule: 'false', locale: 'en' } }),
    }));
    assert.equal(putRes.status, 200);
    assert.equal(getSetting('locale'), 'en');
    // Unknown legacy keys are not written or overwritten by PUT.
    assert.equal(getSetting('show_todo_capsule'), 'false');
  } finally {
    setSetting('locale', previousLocale ?? '');
    setSetting('show_todo_capsule', '');
  }
});

test('chat hides the TodoList capsule while a tool or AskUser request needs input', () => {
  const chat = readFileSync('src/components/chat/ChatView.tsx', 'utf8');
  const capsule = readFileSync('src/components/chat/SessionTodoCapsule.tsx', 'utf8');

  assert.match(chat, /hidden=\{!ready \|\| pendingPermission !== null \|\| pendingQuestions\.length > 0\}/);
  assert.match(capsule, /if \(!capsuleAvailable\) return null/);
});

test('composer selectors render above the TodoList capsule', () => {
  const composer = readFileSync('src/components/chat/MessageInput.tsx', 'utf8');
  const capsule = readFileSync('src/components/chat/SessionTodoCapsule.tsx', 'utf8');

  assert.match(composer, /data-chat-composer className="relative z-50/);
  assert.match(capsule, /className="relative z-40/);
});

test('conversation content fades into the TodoList and composer area', () => {
  const conversation = readFileSync('src/components/ai-elements/conversation.tsx', 'utf8');

  assert.match(conversation, /absolute top-0 left-0 right-0 h-2/);
  assert.match(conversation, /absolute bottom-0 left-0 right-0 h-8/);
  assert.match(conversation, /bg-gradient-to-b from-transparent to-background/);
  assert.match(conversation, /pointer-events-none/);
});

test('file tree stays inline inside the file workspace', () => {
  const chatShell = readFileSync('src/components/chat/ChatSessionShell.tsx', 'utf8');
  const fileTab = readFileSync('src/components/workspace/WorkspacePreviewLayout.tsx', 'utf8');
  const composer = readFileSync('src/components/chat/MessageInput.tsx', 'utf8');

  assert.doesNotMatch(chatShell, /fileTreeOverlay|fixed top-11 right-0 bottom-0/);
  assert.match(fileTab, /data-file-tree-column=\{isDiffs \? undefined : tab\.id\}/);
  assert.match(fileTab, /data-tree-overlay=\{false\}/);
  assert.doesNotMatch(fileTab, /absolute inset-y-0 left-0 z-20 border-r border-border\/40 shadow-lg/);
  assert.match(composer, /data-chat-composer className="relative z-50/);
});
