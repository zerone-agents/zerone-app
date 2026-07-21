# Session Stream Animation Resume Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Avoid replaying accumulated response text when an active chat session is revisited.

**Architecture:** Keep the global stream snapshot and backend lifecycle unchanged. `ChatView` determines whether the first active snapshot predated its mount, passes a presentation-only animation flag through `MessageList`, and `StreamingMessage` uses that flag instead of treating every active snapshot as newly streamed text. A resumed response remains static until completion; later, newly started responses remain animated.

**Tech Stack:** React 19, TypeScript, Node test runner via tsx.

## Global Constraints

- Do not change stream storage, WebSocket ordering, or backend stream behavior.
- Existing text must render immediately on an active-session remount.
- A response restored after remount must stay static until completion.
- A response started while the chat view is mounted must continue using Markdown streaming animation.

---

### Task 1: Preserve animation only for newly observed stream content

**Files:**
- Modify: `src/components/chat/ChatView.tsx`
- Modify: `src/components/chat/MessageList.tsx`
- Modify: `src/components/chat/StreamingMessage.tsx`
- Test: `src/__tests__/unit/streaming-message-status.test.ts`

**Interfaces:**
- Produces: `animateStreamingText: boolean`, passed from `ChatView` to `MessageList` and then to its transient `StreamingMessage`.
- Consumes: existing `streamSnapshot`, `isStreaming`, and `streamingBlocks` props.

- [ ] **Step 1: Write the failing regression test**

Add source assertions that require `ChatView` to pass `animateStreamingText` into `MessageList`, `MessageList` to pass it into the transient `StreamingMessage`, and `StreamingMessage` to render text with that flag:

```ts
assert.match(chatView, /animateStreamingText=\{animateStreamingText\}/);
assert.match(messageList, /animateStreamingText=\{animateStreamingText\}/);
assert.match(streamingMessage, /animated=\{animateStreamingText\}/);
```

- [ ] **Step 2: Run the focused test and verify it fails**

Run: `npm run test:unit -- src/__tests__/unit/streaming-message-status.test.ts`

Expected: the new source assertions fail because no presentation-only animation flag exists.

- [ ] **Step 3: Implement the minimal presentation state**

In `ChatView`, initialize a ref from the initial active snapshot and keep `animateStreamingText` false for that restored response. Pass the value to `MessageList`. Add the matching optional prop to `MessageList` and `StreamingMessage`, then change the text renderer to use it:

```tsx
<MessageResponse key={blockKey} animated={animateStreamingText}>{stripped}</MessageResponse>
```

- [ ] **Step 4: Run the focused regression test and verify it passes**

Run: `npm run test:unit -- src/__tests__/unit/streaming-message-status.test.ts`

Expected: PASS.

- [ ] **Step 5: Run type checking and all unit tests**

Run: `npm run typecheck && npm run test:unit`

Expected: exit code 0.
