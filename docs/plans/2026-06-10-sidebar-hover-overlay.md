# Sidebar Hover Overlay Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** When sidebar is collapsed, hovering over the toggle button reveals a full sidebar overlay that slides in from the left with transform/opacity animation.

**Architecture:** Pure CSS `group-hover` pattern — a fixed hover zone wraps the toggle button + bridge div + overlay panel. No React state needed. Overlay reuses existing `NavRail` component.

**Tech Stack:** React, Tailwind CSS (`group-hover`), existing `NavRail` component.

**Design doc:** `docs/plans/2026-06-10-sidebar-hover-overlay-design.md`

---

### Task 1: Add sidebar hover overlay to AppShell

**Files:**
- Modify: `src/components/layout/AppShell.tsx:289-335` (toggle button area)

**Step 1: Wrap toggle button area in hover zone group**

In `src/components/layout/AppShell.tsx`, replace the existing fixed toggle button container (lines 289-335) with the new hover zone structure. The key change:

1. When `!chatListOpen`, wrap everything in a `group/sidebar-overlay` container
2. Add a bridge div connecting the toggle button to the overlay panel
3. Add the overlay panel containing `<NavRail open={true} width={SIDEBAR_WIDTH} />`
4. Overlay default state: `-translate-x-full opacity-0`, hover state: `translate-x-0 opacity-100`
5. All transitions: `transition-[transform,opacity] duration-200`

Replace the entire toggle button section (lines 289-335) with:

```tsx
{!chatListOpen ? (
  <div
    className="group/sidebar-overlay fixed inset-0 z-40 pointer-events-none"
    style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
  >
    <div
      className="pointer-events-auto fixed top-[6px] flex items-center"
      style={{ left: isMac ? 82 : 8 }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => setChatListOpen(true)}
          >
            <SidebarSimple size={16} />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {t('topBar.expandChatList')}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0 text-muted-foreground hover:text-foreground"
            onClick={() => {
              router.push("/chat");
              router.refresh();
            }}
          >
            <NotePencil size={16} />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {t('chat.newConversation')}
        </TooltipContent>
      </Tooltip>
    </div>

    <div
      className="pointer-events-auto absolute top-[36px]"
      style={{
        left: 0,
        width: isMac ? 120 : 50,
        height: 12,
      }}
    />

    <div
      className={cn(
        "pointer-events-auto absolute top-0 left-0 h-full",
        "-translate-x-full opacity-0",
        "group-hover/sidebar-overlay:translate-x-0 group-hover/sidebar-overlay:opacity-100",
        "transition-[transform,opacity] duration-200",
        "bg-sidebar shadow-xl border-r border-border/30",
      )}
      style={{ width: SIDEBAR_WIDTH }}
    >
      <ErrorBoundary>
        <NavRail open={true} width={SIDEBAR_WIDTH} />
      </ErrorBoundary>
    </div>
  </div>
) : (
  <div
    className="fixed top-[6px] z-50 flex items-center"
    style={{ left: isMac ? 82 : 8, WebkitAppRegion: 'no-drag' } as React.CSSProperties}
  >
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground hover:text-foreground"
          onClick={() => setChatListOpen(false)}
        >
          <SidebarSimple size={16} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {t('topBar.collapseChatList')}
      </TooltipContent>
    </Tooltip>
  </div>
)}
```

**Why this structure:**
- `group/sidebar-overlay` on the full-screen container lets any child's hover trigger the overlay
- `pointer-events-none` on container + `pointer-events-auto` on children prevents the invisible area from blocking clicks
- Bridge div (positioned below the button, 12px tall) prevents the hover gap between button and overlay panel
- Overlay has `shadow-xl border-r` to visually distinguish it from content below
- When `chatListOpen === true`, the old simple toggle button renders (no overlay logic)

**Step 2: Verify typecheck passes**

Run: `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/.bin/tsc --noEmit`
Expected: no errors

**Step 3: Verify lint passes**

Run: `npx eslint src/components/layout/AppShell.tsx`
Expected: no errors

**Step 4: Visual test with dev server**

Run: `npm run dev`
Test:
1. Open app, sidebar visible → click toggle to collapse
2. Mouse over toggle button → overlay slides in from left
3. Mouse into overlay → session list clickable, navigation works
4. Mouse out of overlay → slides out
5. Click toggle while overlay visible → sidebar opens permanently

**Step 5: Commit**

```bash
git add src/components/layout/AppShell.tsx
git commit -m "feat: sidebar hover overlay when collapsed"
```

---

### Task 2: Polish overlay behavior — handle hover gap edge cases

**Files:**
- Modify: `src/components/layout/AppShell.tsx` (overlay section from Task 1)

**Step 1: Verify bridge div covers the gap**

The bridge div from Task 1 connects the bottom of the toggle button row to the top of the overlay panel. If testing reveals a gap (especially when overlay has `pt-12` from NavRail's nav section), adjust the bridge dimensions:

- Increase bridge height to cover the dead zone (the `pt-12` padding above NavRail content)
- The bridge should span from button bottom (`top-[36px]`) down to where the first interactive element starts

If the overlay panel itself (even the empty top padding area) provides enough hover surface, the bridge may not be needed at all. Test and remove if unnecessary.

**Step 2: Test on both platforms**

Verify the overlay works correctly on:
- macOS (toggle at `left: 82px`)
- Windows/Linux (toggle at `left: 8px`)

The bridge div width should cover the toggle button area for each platform.

**Step 3: Commit if changes were needed**

```bash
git add src/components/layout/AppShell.tsx
git commit -m "fix: polish sidebar overlay hover bridge dimensions"
```

---

### Task 3: Verify overlay doesn't interfere with normal sidebar

**Files:**
- No file changes expected

**Step 1: Test sidebar open → close → hover → open cycle**

1. Sidebar open (default) → click toggle → sidebar collapses
2. Hover toggle → overlay appears → click a session → overlay disappears, session loads
3. Click toggle → sidebar opens normally
4. Verify no visual artifacts (duplicate sidebars, z-index issues, etc.)

**Step 2: Verify overlay doesn't block window drag area**

On macOS, the title bar area should still be draggable. The overlay's `pointer-events-none` container should not interfere with `WebkitAppRegion: 'drag'` on the main content area above.

**Step 3: Run full lint + typecheck**

Run: `npm run lint && ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/.bin/tsc --noEmit`
Expected: all pass
