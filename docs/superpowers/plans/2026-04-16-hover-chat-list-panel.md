# Hover-to-Reveal Chat List Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the chat list panel is collapsed, hovering over `NavRail` reveals the conversation list as a floating overlay with 200ms animation; selecting a session closes it immediately, and leaving the sidebar area closes it.

**Architecture:** Add a `chatListHoverOpen` state in `AppShell`, wrap `NavRail` and `ChatListPanel` in a shared mouse-leave container, pass hover callbacks through `NavRail`, and make `ChatListPanel` support an `isFloating` mode with absolute positioning while reusing existing width/opacity transitions.

**Tech Stack:** Next.js App Router, React 19, TypeScript, Tailwind CSS, existing internal components (`NavRail`, `ChatListPanel`, `SessionListItem`, `AppShell`).

---

## File Overview

| File | Responsibility |
|------|----------------|
| `src/components/layout/NavRail.tsx` | Receives `onHoverChatList` prop and fires it on `onMouseEnter`. |
| `src/components/layout/SessionListItem.tsx` | Receives `onNavigate` prop so parent can hook into session selection. |
| `src/components/layout/ChatListPanel.tsx` | Receives `isFloating` and `onSessionSelected`; applies absolute positioning when floating and calls `onSessionSelected` on session click. |
| `src/components/layout/AppShell.tsx` | Owns `chatListHoverOpen`; wraps sidebar in mouse-leave container; conditionally renders `ResizeHandle`. |

---

### Task 1: Add hover callback to NavRail

**Files:**
- Modify: `src/components/layout/NavRail.tsx`

- [ ] **Step 1: Add `onHoverChatList` prop to `NavRailProps` and attach `onMouseEnter` to the root `<aside>`**

```tsx
interface NavRailProps {
  onToggleChatList: () => void;
  onHoverChatList?: () => void;
  skipPermissionsActive?: boolean;
}
```

```tsx
export function NavRail({ onToggleChatList, onHoverChatList }: NavRailProps) {
```

Find the root `<aside>` (around line 103) and add `onMouseEnter={onHoverChatList}`:

```tsx
<aside
  className={cn(
    "flex shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar transition-[width] duration-200",
    collapsed ? "w-[68px]" : "w-[200px]",
  )}
  onMouseEnter={onHoverChatList}
>
```

- [ ] **Step 2: Verify TypeScript compiles for this file**

Run: `npx tsc --noEmit --project tsconfig.json`
Expected: No errors in `NavRail.tsx`.

- [ ] **Step 3: Commit**

```bash
git add src/components/layout/NavRail.tsx
git commit -m "feat(nav-rail): add onHoverChatList prop"
```

---

### Task 2: Add onNavigate callback to SessionListItem

**Files:**
- Modify: `src/components/layout/SessionListItem.tsx`

- [ ] **Step 1: Add `onNavigate` to `SessionListItemProps` and invoke it on Link click**

Add prop:

```ts
interface SessionListItemProps {
  session: ChatSession;
  isActive: boolean;
  isHovered: boolean;
  isDeleting: boolean;
  isSessionStreaming: boolean;
  needsApproval: boolean;
  canSplit: boolean;
  formatRelativeTime: (dateStr: string, t: (key: TranslationKey, params?: Record<string, string | number>) => string) => string;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onDelete: (e: React.MouseEvent, sessionId: string) => void;
  onAddToSplit: (session: ChatSession) => void;
  onNavigate?: (sessionId: string) => void;
}
```

In the function signature, destructure `onNavigate`:

```tsx
export function SessionListItem({
  session,
  isActive,
  isHovered,
  isDeleting,
  isSessionStreaming,
  needsApproval,
  canSplit,
  formatRelativeTime,
  t,
  onMouseEnter,
  onMouseLeave,
  onDelete,
  onAddToSplit,
  onNavigate,
}: SessionListItemProps) {
```

Add an `onClick` handler to the `<Link>` that calls `onNavigate`:

```tsx
<Link
  href={`/chat/${session.id}`}
  onClick={() => onNavigate?.(session.id)}
  className={cn(
    "flex items-center gap-1.5 rounded-md pl-2 pr-2 py-1.5 transition-all duration-150 min-w-0",
    isActive
      ? "bg-sidebar-accent text-sidebar-accent-foreground"
      : "text-sidebar-foreground hover:bg-accent/50"
  )}
>
```

- [ ] **Step 2: Verify TypeScript compiles for this file**

Run: `npx tsc --noEmit --project tsconfig.json`
Expected: No errors in `SessionListItem.tsx`.

- [ ] **Step 3: Commit**

```bash
git add src/components/layout/SessionListItem.tsx
git commit -m "feat(session-list-item): add onNavigate callback prop"
```

---

### Task 3: Support floating mode and session selection callback in ChatListPanel

**Files:**
- Modify: `src/components/layout/ChatListPanel.tsx`

- [ ] **Step 1: Update `ChatListPanelProps` to accept `isFloating` and `onSessionSelected`**

```ts
interface ChatListPanelProps {
  open: boolean;
  width?: number;
  isFloating?: boolean;
  onSessionSelected?: () => void;
}
```

Update the component signature:

```tsx
export function ChatListPanel({ open, width, isFloating, onSessionSelected }: ChatListPanelProps) {
```

- [ ] **Step 2: Add floating className to the `<aside>`**

Locate the `<aside>` (around line 386) and update it:

```tsx
<aside
  className={cn(
    "flex h-full shrink-0 flex-col overflow-hidden bg-sidebar/80 backdrop-blur-xl transition-[width] duration-200",
    isFloating && "absolute left-full top-0 z-50 shadow-lg"
  )}
  style={{ width: open ? (width ?? 240) : 0 }}
>
```

Import `cn` at the top if not already imported. (It is already imported via `import { cn } from "@/lib/utils";`? Check: currently `ChatListPanel.tsx` does **not** import `cn`. Add the import.)

```ts
import { cn } from "@/lib/utils";
```

- [ ] **Step 3: Create `handleSessionNavigate` and pass it to `SessionListItem`**

Inside `ChatListPanel`, define:

```tsx
const handleSessionNavigate = (sessionId: string) => {
  onSessionSelected?.();
};
```

Pass it to each `SessionListItem` inside the `group.sessions.map` block (around line 496):

```tsx
<SessionListItem
  key={session.id}
  session={session}
  isActive={isActive}
  isHovered={hoveredSession === session.id}
  isDeleting={deletingSession === session.id}
  isSessionStreaming={activeStreamingSessions.has(session.id) || streamingSessionId === session.id}
  needsApproval={pendingApprovalSessionIds.has(session.id) || pendingApprovalSessionId === session.id}
  canSplit={canSplit}
  formatRelativeTime={formatRelativeTime}
  t={t}
  onMouseEnter={() => setHoveredSession(session.id)}
  onMouseLeave={() => setHoveredSession(null)}
  onDelete={handleDeleteSession}
  onNavigate={handleSessionNavigate}
  onAddToSplit={(s) => addToSplit({
    sessionId: s.id,
    title: s.title,
    workingDirectory: s.working_directory || "",
    projectName: s.project_name || "",
    mode: s.mode,
  })}
/>
```

- [ ] **Step 4: Verify TypeScript compiles for this file**

Run: `npx tsc --noEmit --project tsconfig.json`
Expected: No errors in `ChatListPanel.tsx`.

- [ ] **Step 5: Commit**

```bash
git add src/components/layout/ChatListPanel.tsx
git commit -m "feat(chat-list-panel): support isFloating and onSessionSelected"
```

---

### Task 4: Wire up hover state and layout in AppShell

**Files:**
- Modify: `src/components/layout/AppShell.tsx`

- [ ] **Step 1: Add `chatListHoverOpen` state**

Below `const [chatListOpenRaw, setChatListOpenRaw] = useState(false);` (line 66), add:

```tsx
const [chatListHoverOpen, setChatListHoverOpen] = useState(false);
```

- [ ] **Step 2: Update the layout to wrap NavRail + ChatListPanel and conditionally render ResizeHandle**

Find the return block (around line 361). Replace the outer layout from:

```tsx
<div className="flex h-screen overflow-hidden">
  <NavRail
    onToggleChatList={() => setChatListOpen(!chatListOpen)}
    skipPermissionsActive={skipPermissionsActive}
  />
  <ErrorBoundary>
    <ChatListPanel open={chatListOpen} width={chatListWidth} />
  </ErrorBoundary>
  {chatListOpen && (
    <ResizeHandle side="left" onResize={handleChatListResize} onResizeEnd={handleChatListResizeEnd} />
  )}
```

to:

```tsx
<div className="flex h-screen overflow-hidden">
  <div
    className="flex h-full"
    onMouseLeave={() => setChatListHoverOpen(false)}
  >
    <NavRail
      onToggleChatList={() => setChatListOpen(!chatListOpen)}
      onHoverChatList={() => {
        if (!chatListOpen && isChatRoute) setChatListHoverOpen(true);
      }}
      skipPermissionsActive={skipPermissionsActive}
    />
    <ErrorBoundary>
      <ChatListPanel
        open={chatListOpen || chatListHoverOpen}
        isFloating={!chatListOpen && chatListHoverOpen}
        width={chatListWidth}
        onSessionSelected={() => setChatListHoverOpen(false)}
      />
    </ErrorBoundary>
  </div>
  {chatListOpen && (
    <ResizeHandle side="left" onResize={handleChatListResize} onResizeEnd={handleChatListResizeEnd} />
  )}
```

- [ ] **Step 3: Verify TypeScript compiles for the whole project**

Run: `npm run typecheck`
Expected: `tsc --noEmit` exits with code 0.

- [ ] **Step 4: Commit**

```bash
git add src/components/layout/AppShell.tsx
git commit -m "feat(app-shell): wire up hover-to-reveal chat list panel"
```

---

### Task 5: Manual smoke test

**Files:** None (manual verification)

- [ ] **Step 1: Start the dev server and verify the feature**

Run: `npm run dev`
Then open `http://localhost:3000`.

Perform the following checks:
1. Collapse the chat list via the top-bar toggle.
2. Hover over `NavRail` → `ChatListPanel` should slide out from the left with a 200ms animation.
3. Move mouse into the floating panel → it stays open.
4. Move mouse back to `NavRail` → it stays open.
5. Move mouse out of both → panel slides back in with 200ms animation.
6. Hover again, click a session → panel should close immediately and navigation should occur.
7. Open the chat list normally via the top-bar toggle → hovering `NavRail` should **not** trigger the floating panel.
8. Confirm the resize handle only appears when the panel is in normal (non-floating) open mode.

- [ ] **Step 2: Run lint and unit tests**

Run: `npm run lint`
Expected: No errors.

Run: `npm run test:unit`
Expected: All unit tests pass.

- [ ] **Step 3: Final commit (if any fixes were needed)**

If fixes were made:

```bash
git add -A
git commit -m "fix: address hover panel smoke test issues"
```

---

## Self-Review Checklist

- **Spec coverage:**
  - Hover trigger when collapsed → Task 4, Step 2.
  - Floating overlay with 200ms animation → Task 3, Step 2 (reuses existing `transition-[width] duration-200`).
  - Click session to close immediately → Task 3, Step 3 + Task 2, Step 1.
  - Mouse leave combined area to close → Task 4, Step 2.
  - No resize handle in floating mode → Task 4, Step 2 (`ResizeHandle` only renders when `chatListOpen`).
  - No effect when panel already open → Task 4, Step 2 (`!chatListOpen` guard).
- **Placeholder scan:** No TBD/TODO or vague steps.
- **Type consistency:** `onHoverChatList`, `isFloating`, `onSessionSelected`, `onNavigate` signatures match across all files.
