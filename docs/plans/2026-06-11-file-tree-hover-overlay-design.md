# File Tree Hover Overlay

## Problem

When the file tree panel is collapsed, the only way to open it is clicking the toolbar button. Users want a faster, hover-based interaction: mouse near the right edge or hover over toolbar buttons to reveal the file tree as a floating overlay, mirroring the sidebar hover overlay pattern.

## Design

### State Model

Two new states in the chat page (alongside existing `fileTreeOpen`):

- `fileTreeOverlayVisible: boolean` — floating overlay is shown
- `fileTreeOverlayLocked: boolean` — locked mode (click-triggered, survives mouse-away)

`fileTreeOpen` retains its current meaning: "file tree is permanently open inline".

### Interaction

**Show overlay (3 triggers, any one activates):**

1. Right-edge 12px hover zone (`fixed right-0 top-0 bottom-0 w-[12px]`)
2. Toolbar file-tree button `onMouseEnter`
3. Toolbar memory button `onMouseEnter`

All gated by `!fileTreeOverlayLocked`.

**Lock/unlock (2 triggers):**

1. Click toolbar file-tree button → toggle lock
2. Click memory button → same toggle

**Dismiss (mouseaway):**

- Global `mousemove` listener (active when `!locked`)
- Mouse leaves `[viewportRight - panelWidth, viewportRight]` → `setVisible(false); setLocked(false)`

### Overlay Panel

```
fixed top-0 right-0 h-screen
transition-[width] duration-200
shadow-xl border-l border-border/30 rounded-l-lg
z-40 pointer-events-auto
width: overlayVisible ? fileTreeWidth : 0
```

Contains `<FileTree>` directly (not wrapped in ChatFilePanel).

### Relationship with ChatFilePanel

- **Locked (click)**: `fileTreeOpen=true`, ChatFilePanel renders inline as today
- **Overlay (hover)**: `fileTreeOpen=false`, overlay renders FileTree as floating panel
- The two are mutually exclusive

### File Changes

| File | Change |
|------|--------|
| `src/app/chat/[id]/page.tsx` | Overlay state, mousemove listener, hover zone div, overlay div |
| `src/components/chat/ChatToolbar.tsx` | `onMouseEnter` on file-tree and memory buttons to show overlay |
| `src/components/chat/ChatFilePanel.tsx` | No change (locked mode continues using it) |
| `src/hooks/usePanel.ts` / context | May expose overlay state if needed cross-component |
