# Skill Card in User Message Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Show a skill card inside the user message bubble when a skill was triggered via "/" command, and restore the skill badge on rollback.

**Architecture:** Add a `skill` block type to `MessageContentBlock`, prepend it when sending, render it as a compact pill in `MessageItem`, and parse it back on rollback to restore the badge.

**Tech Stack:** React 19, TypeScript, Tailwind CSS

---

### Task 1: Add `skill` block type to `MessageContentBlock`

**Files:**
- Modify: `src/types/index.ts:273-280`

**Step 1: Add the new union member**

In `src/types/index.ts`, add a new variant to `MessageContentBlock`:

```typescript
export type MessageContentBlock =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; reasoning: string; duration?: number }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }
  | { type: 'code'; language: string; code: string }
  | { type: 'compact'; phase?: string; summary?: string; content?: string; duration?: number }
  | { type: 'warning'; content: string }
  | { type: 'skill'; name: string };
```

**Step 2: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS (no consumers yet)

**Step 3: Commit**

```bash
git add src/types/index.ts
git commit -m "feat: add 'skill' block type to MessageContentBlock"
```

---

### Task 2: Pass skill name through the send chain

**Files:**
- Modify: `src/components/chat/MessageInput.tsx:39` (onSend type), `:243-283` (handleSubmit)
- Modify: `src/hooks/useChatSendMessage.ts:34-35` (sendMessage signature), `:40-59` (content building)

**Step 1: Update onSend type in MessageInputProps**

In `src/components/chat/MessageInput.tsx` line 39, change:

```typescript
// FROM:
onSend: (content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string) => void;
// TO:
onSend: (content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string, skillName?: string) => void;
```

**Step 2: Update handleSubmit to pass skillName**

In `src/components/chat/MessageInput.tsx` handleSubmit (around line 280), pass `cliBadge?.type === 'skill' ? cliBadge.name : undefined`:

```typescript
// FROM:
onSend(content || 'Please review the attached file(s).', hasFiles ? files : undefined, badgeAppend);
// TO:
onSend(content || 'Please review the attached file(s).', hasFiles ? files : undefined, badgeAppend, undefined, cliBadge?.type === 'skill' ? cliBadge.name : undefined);
```

Note: the `cliBadge` is still set at this point because `setCliBadge(null)` runs on the same line after `badgeAppend` is captured. We need to capture the skill name BEFORE clearing the badge:

```typescript
const badgeAppend = buildBadgeAppend(cliBadge);
const skillName = cliBadge?.type === 'skill' ? cliBadge.name : undefined;
if (cliBadge) setCliBadge(null);

onSend(content || 'Please review the attached file(s).', hasFiles ? files : undefined, badgeAppend, undefined, skillName);
```

**Step 3: Update useChatSendMessage signature**

In `src/hooks/useChatSendMessage.ts`, update sendMessage callback signature:

```typescript
// FROM:
async (content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string) => {
// TO:
async (content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string, skillName?: string) => {
```

**Step 4: Build content with skill block**

In `useChatSendMessage.ts`, after constructing `displayContent` (around line 51), build the content blocks:

```typescript
const contentBlocks: MessageContentBlock[] = [];
if (skillName) {
  contentBlocks.push({ type: 'skill', name: skillName });
}
if (files && files.length > 0) {
  const fileMeta = files.map(f => ({
    id: f.id,
    name: f.name,
    type: f.type,
    size: f.size,
    ...(f.type.startsWith('image/') ? { data: f.data } : {}),
  }));
  contentBlocks.push({ type: 'text', text: `<!--files:${JSON.stringify(fileMeta)}-->${displayUserContent}` });
} else {
  contentBlocks.push({ type: 'text', text: displayUserContent });
}

const userMessage: Message = {
  id: 'temp-' + Date.now(),
  session_id: sessionId,
  role: 'user',
  content: JSON.stringify(contentBlocks),
  created_at: new Date().toISOString(),
};
```

Remove the old `displayContent` construction with the `<!--files:...-->` prefix since it's now handled inside the blocks.

Add import: `import type { MessageContentBlock } from '@/types';` (use relative path: `../../types` — no, this is in hooks, use `import type { FileAttachment, Message, MessageContentBlock } from '@/types';`)

Wait — per AGENTS.md unit test rules, imports must be relative. But this is hook code, not a test. For hook/source code, `@/types` imports are fine (existing code uses them).

**Step 5: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 6: Commit**

```bash
git add src/components/chat/MessageInput.tsx src/hooks/useChatSendMessage.ts
git commit -m "feat: pass skill name through send chain, build skill block in content"
```

---

### Task 3: Create SkillCard component and render in MessageItem

**Files:**
- Modify: `src/components/chat/MessageInputParts.tsx` (add SkillCard)
- Modify: `src/components/chat/MessageItem.tsx` (render skill block)

**Step 1: Add SkillCard component in MessageInputParts.tsx**

Add after the `SkillBadge` component (after line 269). This is a read-only version without the X button:

```tsx
export function SkillCard({ name }: { name: string }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-status-info-muted text-status-info-foreground pl-2.5 pr-2.5 py-1 text-xs font-medium border border-status-info-border mb-1.5">
      <Lightning size={12} />
      <span>{t('badge.skill', { name })}</span>
    </span>
  );
}
```

**Step 2: Import SkillCard in MessageItem.tsx**

Add `SkillCard` to the import from `./MessageInputParts`:

```typescript
import { FileAttachmentDisplay, SkillCard } from './MessageInputParts';
```

Wait — `SkillBadge` is not imported in `MessageItem.tsx`. Let me check... `MessageItem.tsx` imports `FileAttachmentDisplay` from `./FileAttachmentDisplay` (line 11), not from `MessageInputParts`. So `SkillCard` should be in its own file or in `MessageInputParts`. Let's put it in `MessageInputParts.tsx` and import from there.

Actually, looking at the component layering rules:
- `patterns/` — pure display, no hooks/lib
- `MessageItem.tsx` is in `components/chat/` — feature layer, can import hooks

`SkillCard` just uses `useTranslation` (a hook) and is simple. Keeping it in `MessageInputParts.tsx` is fine since `MessageItem` can import from the same module.

But wait — `MessageItem.tsx` line 11 imports `FileAttachmentDisplay` from `./FileAttachmentDisplay`, not `./MessageInputParts`. So we need to add a new import:

```typescript
import { SkillCard } from './MessageInputParts';
```

**Step 3: Render skill card in MessageItem**

In `src/components/chat/MessageItem.tsx`, after parsing blocks (line 32), extract the skill block:

```typescript
const skillName = useMemo(() => {
  if (!isUser) return null;
  const skillBlock = blocks.find(b => b.type === 'skill');
  return skillBlock && 'name' in skillBlock ? skillBlock.name : null;
}, [blocks, isUser]);
```

Then in the JSX, render it inside the user bubble, above the file attachments (before line 64):

```tsx
{isUser && skillName && (
  <SkillCard name={skillName} />
)}
```

**Step 4: Verify typecheck and manual test**

Run: `npm run typecheck`
Expected: PASS

Start dev server, trigger a skill via "/", send a message — verify skill card appears in the user bubble.

**Step 5: Commit**

```bash
git add src/components/chat/MessageInputParts.tsx src/components/chat/MessageItem.tsx
git commit -m "feat: render SkillCard in user message bubble"
```

---

### Task 4: Restore skill badge on rollback

**Files:**
- Modify: `src/components/chat/ChatView.tsx:291-308` (handleRollback)
- Modify: `src/components/chat/MessageInput.tsx:230-241` (restore-input listener)

**Step 1: Parse skill name from promptToRestore in ChatView**

In `src/components/chat/ChatView.tsx`, update `handleRollback` to parse the content JSON and extract skill info:

```typescript
const handleRollback = useCallback(async (keepUpToRowid: number, promptToRestore?: string | null) => {
  if (isStreaming) {
    stopStream(sessionId);
  }
  clearSnapshot(sessionId);
  setStreamSnapshot(null);
  try {
    const res = await fetch(`/api/chat/sessions/${sessionId}/messages?limit=50&_t=${Date.now()}`);
    const data = res.ok ? await res.json() : null;
    if (data?.messages) {
      setMessages(data.messages);
    }
  } catch { }
  window.dispatchEvent(new CustomEvent('session-updated'));
  if (promptToRestore) {
    // Parse content to separate skill from text
    let textToRestore = promptToRestore;
    let skillToRestore: string | null = null;
    try {
      const parsed = JSON.parse(promptToRestore);
      if (Array.isArray(parsed)) {
        const skillBlock = parsed.find((b: { type: string }) => b.type === 'skill');
        const textBlock = parsed.find((b: { type: string }) => b.type === 'text');
        if (skillBlock && 'name' in skillBlock) skillToRestore = skillBlock.name;
        if (textBlock && 'text' in textBlock) textToRestore = textBlock.text;
        else if (textBlock && 'content' in textBlock) textToRestore = textBlock.content;
      }
    } catch {
      // Not JSON, use as-is
    }
    window.dispatchEvent(new CustomEvent('restore-input', { detail: textToRestore }));
    if (skillToRestore) {
      window.dispatchEvent(new CustomEvent('restore-badge', { detail: skillToRestore }));
    }
  }
}, [sessionId, isStreaming, setStreamSnapshot]);
```

**Step 2: Listen for restore-badge in MessageInput**

In `src/components/chat/MessageInput.tsx`, add a new `useEffect` after the existing `restore-input` listener (after line 241):

```typescript
useEffect(() => {
  const handler = (e: Event) => {
    const name = (e as CustomEvent<string>).detail;
    if (name) {
      setCliBadge({ id: `skill-${name}`, name, type: 'skill' });
      setTimeout(() => textareaRef.current?.focus(), 0);
    }
  };
  window.addEventListener('restore-badge', handler);
  return () => window.removeEventListener('restore-badge', handler);
}, [setCliBadge]);
```

**Step 3: Verify typecheck and manual test**

Run: `npm run typecheck`
Expected: PASS

Test: send a message with a skill → rollback → verify SkillBadge reappears in input topbar.

**Step 4: Commit**

```bash
git add src/components/chat/ChatView.tsx src/components/chat/MessageInput.tsx
git commit -m "feat: restore skill badge on rollback"
```

---

### Task 5: Final verification

**Step 1: Run full check**

```bash
npm run typecheck && npm run lint && npm run test:unit
```

Expected: All pass.

**Step 2: Manual smoke test**

1. Open a chat session
2. Click the lightning bolt button or type "/" to trigger skill popover
3. Select a skill → verify SkillBadge appears above textarea
4. Type a message and send
5. Verify: user bubble shows SkillCard at top + message text
6. Click rollback on the user message
7. Verify: SkillBadge restored in input topbar, text restored in textarea
