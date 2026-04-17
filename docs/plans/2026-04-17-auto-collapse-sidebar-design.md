# Auto-Collapse Sidebar

## Problem

When the sidebar is collapsed and the user clicks "Tools" (工具), the sidebar expands to show the tool sub-menu. Currently, clicking non-tool nav items (Chats, Agents, Settings) while the sidebar is expanded does not collapse it — the user must manually click the collapse button.

## Solution

Add an opt-in setting `auto_collapse_sidebar` (default: off). When enabled, clicking any non-tool navigation item while the sidebar is expanded will automatically collapse it with a transition animation.

## Storage

SQLite `settings` table via existing `/api/settings/app` endpoint. Key: `auto_collapse_sidebar`, value: `"true"` | `"false"`.

## UI

- **Location**: GeneralSection, after Language picker, before Close behavior
- **Control**: Switch (same as auto-approve toggle)
- **Label**: "Auto-collapse sidebar" / "自动收起侧边栏"
- **Description**: "When enabled, the sidebar will automatically collapse after clicking a non-tool navigation item" / "开启后，点击非工具导航项时侧边栏将自动收起"

## Behavior

1. NavRail reads `auto_collapse_sidebar` from `/api/settings/app` on mount
2. When user clicks Chats / Agents / Settings (non-tool items) while sidebar is expanded:
   - Navigate to target route
   - If setting is enabled → `setCollapsed(true)` with existing animation
3. Clicking tool items still expands/maintains the sidebar as before
4. Manual collapse button still works regardless of setting

## Files to modify

| File | Change |
|------|--------|
| `src/app/api/settings/app/route.ts` | Add `auto_collapse_sidebar` to whitelist |
| `src/components/settings/GeneralSection.tsx` | Add Switch after language picker |
| `src/components/layout/NavRail.tsx` | Read setting, auto-collapse on non-tool nav click |
| `src/i18n/en.ts` | Add translation keys |
| `src/i18n/zh.ts` | Add translation keys |
