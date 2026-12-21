import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('TodoList capsule is the default and the sidebar is the exclusive fallback', () => {
  const preference = readFileSync('src/hooks/useTodoCapsulePreference.ts', 'utf8');
  const capsule = readFileSync('src/components/chat/SessionTodoCapsule.tsx', 'utf8');
  const sidebar = readFileSync('src/components/chat/SessionTodoPanel.tsx', 'utf8');

  assert.match(preference, /useState\(true\)/);
  assert.match(preference, /show_todo_capsule !== 'false'/);
  assert.match(capsule, /if \(!capsuleAvailable\) return null/);
  assert.match(sidebar, /if \(showTodoCapsule \|\| tasks\.length === 0\) return null/);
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
  assert.match(capsule, /capsuleAvailable = capsulePresent && showTodoCapsule && tasks\.length > 0/);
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

test('general settings persists and broadcasts the TodoList display preference', () => {
  const settings = readFileSync('src/components/settings/GeneralSection.tsx', 'utf8');
  const route = readFileSync('src/app/api/settings/app/route.ts', 'utf8');

  assert.match(settings, /show_todo_capsule: checked \? "" : "false"/);
  assert.match(settings, /TODO_DISPLAY_PREFERENCE_CHANGED_EVENT/);
  assert.match(route, /'show_todo_capsule'/);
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
