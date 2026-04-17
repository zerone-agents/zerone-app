# Hover-to-Reveal Chat List Panel Design

**Date:** 2026-04-16  
**Scope:** Add a hover-triggered floating layer for the conversation list when the sidebar is collapsed.

---

## 1. Goal

When `ChatListPanel` is collapsed, hovering over `NavRail` should reveal the conversation list as a floating overlay. Selecting a session closes the overlay immediately. Moving the mouse out of the combined `NavRail + floating panel` area closes the overlay with the existing 200 ms width/opacity animation.

## 2. Non-Goals

- No changes to the normal (non-floating) `ChatListPanel` behavior.
- No resize handle in floating mode.
- No keyboard shortcuts for the hover layer.

## 3. Architecture

### 3.1 New State

In `AppShell.tsx`:

```ts
const [chatListHoverOpen, setChatListHoverOpen] = useState(false);
```

- `chatListHoverOpen` is independent of `chatListOpenRaw`.
- It is only set to `true` when `chatListOpen === false` and the user hovers `NavRail`.
- It is set to `false` on `mouseleave` of the combined sidebar area or when a session is selected.

### 3.2 Layout Changes

`AppShell.tsx` wraps `NavRail` and `ChatListPanel` in a shared `relative` container:

```tsx
<div className="relative flex h-screen overflow-hidden">
  <div
    className="flex h-full"
    onMouseLeave={() => setChatListHoverOpen(false)}
  >
    <NavRail
      onToggleChatList={() => setChatListOpen(!chatListOpen)}
      onHoverChatList={() => {
        if (!chatListOpen && isChatRoute) setChatListHoverOpen(true);
      }}
    />
    <ChatListPanel
      open={chatListOpen || chatListHoverOpen}
      isFloating={!chatListOpen && chatListHoverOpen}
      width={chatListWidth}
      onSessionSelected={() => setChatListHoverOpen(false)}
    />
  </div>
  {chatListOpen && (
    <ResizeHandle
      side="left"
      onResize={handleChatListResize}
      onResizeEnd={handleChatListResizeEnd}
    />
  )}
  {/* main content */}
</div>
```

- `ResizeHandle` is rendered **only** when `chatListOpen` is `true` (normal mode), not in floating mode.

### 3.3 NavRail Changes

`NavRail.tsx` receives a new optional prop:

```ts
interface NavRailProps {
  onToggleChatList: () => void;
  onHoverChatList?: () => void;
  skipPermissionsActive?: boolean;
}
```

The root `<aside>` binds `onMouseEnter={onHoverChatList}`.

### 3.4 ChatListPanel Changes

`ChatListPanel.tsx` receives two new optional props:

```ts
interface ChatListPanelProps {
  open: boolean;
  width?: number;
  isFloating?: boolean;
  onSessionSelected?: () => void;
}
```

**Floating styles:**

When `isFloating === true`, the `<aside>` gets:

```tsx
className={cn(
  "flex h-full shrink-0 flex-col overflow-hidden bg-sidebar/80 backdrop-blur-xl transition-[width] duration-200",
  isFloating && "absolute left-full top-0 z-50 shadow-lg"
)}
```

The width and opacity animations remain identical to the existing implementation (`transition-[width] duration-200` + `transition-opacity duration-200`).

**Session selection callback:**

Inside `ChatListPanel`, every session link click or router push triggers `onSessionSelected?.()`.

The simplest implementation is to wrap the existing `SessionListItem` click behavior (where `router.push` happens) and call `onSessionSelected` right after the push. Since `SessionListItem` currently uses a `<Link>` with an `onClick` handler for deletion, we add a small wrapper in `ChatListPanel`:

```tsx
const handleSessionClick = (sessionId: string) => {
  router.push(`/chat/${sessionId}`);
  onSessionSelected?.();
};
```

And pass `handleSessionClick` to `SessionListItem` (or replace the direct `<Link href>` usage inside `SessionListItem` with an `onNavigate` callback prop).

## 4. Interaction Matrix

| Scenario | Expected Behavior |
|----------|-------------------|
| `ChatListPanel` already open (`chatListOpen=true`) | Hovering `NavRail` does nothing. |
| `ChatListPanel` collapsed, mouse enters `NavRail` | Floating panel slides out (200 ms). |
| Mouse moves from `NavRail` into floating panel | Panel stays open. |
| Mouse moves from floating panel back to `NavRail` | Panel stays open. |
| Mouse leaves the combined `NavRail + panel` area | Panel slides back in (200 ms). |
| User clicks a session in floating panel | Panel closes immediately, app navigates to session. |
| Window resized to `< 1024 px` | `chatListHoverOpen` is irrelevant because `chatListOpenRaw` is already managed by breakpoint; no extra cleanup needed. |
| Non-chat route | Hover does not trigger panel (`isChatRoute` guard). |

## 5. Files to Modify

1. `src/components/layout/AppShell.tsx` — add hover state, wrap sidebar area, pass props.
2. `src/components/layout/NavRail.tsx` — add `onHoverChatList` prop and `onMouseEnter` handler.
3. `src/components/layout/ChatListPanel.tsx` — add `isFloating` and `onSessionSelected` props, apply floating styles, trigger callback on navigate.
4. `src/components/layout/SessionListItem.tsx` — accept `onNavigate` callback so parent can call `onSessionSelected`. *(Alternative: keep link logic inside `SessionListItem` and just call `onSessionSelected` from `ChatListPanel` via a ref or by moving the link wrapper up. The recommended path is to let `SessionListItem` accept an `onClick` / `onNavigate` prop.)*

## 6. Testing Checklist

- [ ] Hover `NavRail` when panel is collapsed → panel reveals with 200 ms animation.
- [ ] Hover `NavRail` when panel is already open → no floating panel appears.
- [ ] Click session in floating panel → panel closes immediately, navigation occurs.
- [ ] Mouse leaves `NavRail` into floating panel → panel stays open.
- [ ] Mouse leaves combined area → panel closes with 200 ms animation.
- [ ] Normal open/close button (top bar / NavRail "Chats") still works exactly as before.
- [ ] Resize handle only appears in normal mode, never in floating mode.
- [ ] No layout shift of main content when floating panel opens/closes.
