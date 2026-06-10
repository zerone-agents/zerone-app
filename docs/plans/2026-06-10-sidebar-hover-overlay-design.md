# Sidebar Hover Overlay

## Problem

When sidebar is collapsed (`chatListOpen === false`), user must click the toggle button to re-open it. For quick session switching, a hover-triggered overlay of the full sidebar would be faster.

## Design Decision

**CSS-only hover + bridge div + transform/opacity animation** (no React state).

Chosen over React state–driven approach because:
- Pure CSS animation is smoother (no re-render frame delay)
- Less code, fewer moving parts
- Standard popover pattern with `group-hover`

## Behavior

1. When `chatListOpen === false`, a hover zone wraps the toggle button + a transparent bridge + the overlay panel
2. Mouse enters hover zone → overlay slides in from left (`translateX(-100%) → translateX(0)`, `opacity-0 → opacity-1`, `duration-200`)
3. Mouse leaves hover zone → overlay slides out immediately (same `duration-200` reverse)
4. Overlay content = full `NavRail` with `open={true}` (navigation, session list, settings — everything)
5. All buttons/links in overlay are fully interactive

## Structure

```
AppShell
├── NavRail (normal, width: open ? 240 : 0)
├── Main content area
└── Hover zone (only when !chatListOpen, fixed, z-40)
    ├── Toggle button (pointer-events-auto)
    ├── Bridge div (transparent, connects button to overlay)
    └── Overlay panel (pointer-events-auto)
        └── NavRail open={true} width={240}
```

## CSS Strategy

- Hover zone: `group/sidebar-overlay`, `pointer-events-none` on container, `pointer-events-auto` on interactive children
- Bridge div: invisible strip connecting toggle button bottom edge to overlay panel top edge
- Overlay: `group-hover/sidebar-overlay:translate-x-0 group-hover/sidebar-overlay:opacity-100`, default `opacity-0 -translate-x-full`, `transition-[transform,opacity] duration-200`
- Position: `fixed top-0 left-0 h-screen`

## Files Changed

- `src/components/layout/AppShell.tsx` — add overlay JSX, no changes to NavRail component itself
- No changes to `NavRail.tsx`

## Edge Cases

- If user clicks toggle button while overlay is visible → opens sidebar normally (overlay disappears since `chatListOpen` becomes true)
- Overlay does not persist width to localStorage (it's ephemeral)
- Overlay sits at `z-40`, below toast/notifications (`z-50`) but above main content
