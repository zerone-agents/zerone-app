# Skill Card in User Message Bubble

## Problem

When a user triggers a skill via "/" command and sends a message, the user bubble only shows the text content — no visual indication that a skill was invoked. On rollback, the skill badge is not restored to the input bar.

## Solution

Add a `skill` block to the user message's content JSON, render it as a compact card inside the bubble, and restore the badge on rollback.

## Data Flow

1. **Send**: `MessageInput.handleSubmit` passes `cliBadge.name` → `onSend(content, files, badgeAppend, skillName)` → `useChatSendMessage` builds content as `[{ type: 'skill', name }, { type: 'text', text }]`
2. **Render**: `MessageItem` parses blocks, renders `SkillCard` (read-only pill) above text content
3. **Rollback**: API returns `promptToRestore` (content JSON) → `ChatView.handleRollback` parses it → dispatches `restore-input` (text) and `restore-badge` (skill name) → `MessageInput` restores both textarea content and CliBadge

## Changes

### Types (`src/types/index.ts`)
- Add `{ type: 'skill'; name: string }` to `MessageContentBlock` union

### Send path
- `src/components/chat/MessageInput.tsx`: pass `skillName` to `onSend`
- `src/hooks/useChatSendMessage.ts`: accept `skillName`, prepend skill block to content JSON

### Render path
- `src/components/chat/MessageInputParts.tsx`: add `SkillCard` component (read-only, no X button)
- `src/components/chat/MessageItem.tsx`: detect skill block, render `SkillCard` inside bubble above text

### Rollback path
- `src/components/chat/ChatView.tsx`: parse `promptToRestore` JSON, extract skill name, dispatch `restore-badge` event
- `src/components/chat/MessageInput.tsx`: listen for `restore-badge` event, restore CliBadge state

## DB Compatibility

No schema change. Skill info is stored in `messages.content` JSON alongside text blocks. Old messages without skill blocks render normally.
