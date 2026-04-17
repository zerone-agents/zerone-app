# Auto-Collapse Sidebar Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add an opt-in setting that automatically collapses the sidebar when clicking non-tool navigation items.

**Architecture:** Store `auto_collapse_sidebar` in SQLite via existing `/api/settings/app` endpoint. NavRail reads the setting on mount and conditionally collapses when non-tool nav items are clicked.

**Tech Stack:** React state, SQLite settings, Next.js API route, existing UI components (Switch, FieldRow).

---

### Task 1: Add i18n translation keys

**Files:**
- Modify: `src/i18n/en.ts:107` (after languageDesc)
- Modify: `src/i18n/zh.ts:104` (after languageDesc)

**Step 1: Add keys to en.ts**

After the `'settings.languageDesc'` line (line 107), add:

```typescript
  'settings.autoCollapseSidebar': 'Auto-collapse Sidebar',
  'settings.autoCollapseSidebarDesc': 'When enabled, the sidebar will automatically collapse after clicking a non-tool navigation item',
```

**Step 2: Add keys to zh.ts**

After the `'settings.languageDesc'` line (line 104), add:

```typescript
  'settings.autoCollapseSidebar': '自动收起侧边栏',
  'settings.autoCollapseSidebarDesc': '开启后，点击非工具导航项时侧边栏将自动收起',
```

**Step 3: Verify build**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat(i18n): add auto-collapse sidebar translation keys"
```

---

### Task 2: Add `auto_collapse_sidebar` to API whitelist

**Files:**
- Modify: `src/app/api/settings/app/route.ts:8-15`

**Step 1: Add key to ALLOWED_KEYS array**

In `route.ts`, add `'auto_collapse_sidebar'` to the `ALLOWED_KEYS` array (line 14, before closing bracket):

```typescript
const ALLOWED_KEYS = [
  'anthropic_auth_token',
  'anthropic_base_url',
  'dangerously_skip_permissions',
  'locale',
  'theme',
  'theme_family',
  'auto_collapse_sidebar',
];
```

**Step 2: Verify**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/app/api/settings/app/route.ts
git commit -m "feat(api): add auto_collapse_sidebar to settings whitelist"
```

---

### Task 3: Add Switch to GeneralSection

**Files:**
- Modify: `src/components/settings/GeneralSection.tsx`

**Step 1: Add state and fetch logic**

In `GeneralSection`, add state for the new setting alongside existing states (after line 34):

```typescript
const [autoCollapseSidebar, setAutoCollapseSidebar] = useState(false);
```

In `fetchAppSettings` callback (line 56), add reading the new key:

```typescript
setAutoCollapseSidebar(appSettings.auto_collapse_sidebar === "true");
```

**Step 2: Add save handler**

After `saveSkipPermissions` function (after line 94), add:

```typescript
const handleAutoCollapseToggle = async (checked: boolean) => {
  try {
    const res = await fetch("/api/settings/app", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        settings: { auto_collapse_sidebar: checked ? "true" : "" },
      }),
    });
    if (res.ok) {
      setAutoCollapseSidebar(checked);
    }
  } catch {
    // ignore
  }
};
```

**Step 3: Add Switch UI after language picker**

After the language picker `FieldRow` (after line 222, the closing `</FieldRow>`), add:

```tsx
        {/* Auto-collapse sidebar toggle */}
        <FieldRow
          label={t('settings.autoCollapseSidebar')}
          description={t('settings.autoCollapseSidebarDesc')}
          separator
        >
          <Switch
            checked={autoCollapseSidebar}
            onCheckedChange={handleAutoCollapseToggle}
          />
        </FieldRow>
```

**Step 4: Verify**

Run: `npm run typecheck`
Expected: PASS

**Step 5: Commit**

```bash
git add src/components/settings/GeneralSection.tsx
git commit -m "feat(settings): add auto-collapse sidebar toggle in General section"
```

---

### Task 4: Implement auto-collapse behavior in NavRail

**Files:**
- Modify: `src/components/layout/NavRail.tsx`

**Step 1: Add setting read on mount**

After the existing state declarations (after line 86, after `toolsExpanded` state), add:

```typescript
const [autoCollapse, setAutoCollapse] = useState(false);

useEffect(() => {
  fetch("/api/settings/app")
    .then((res) => res.ok ? res.json() : null)
    .then((data) => {
      if (data?.settings?.auto_collapse_sidebar === "true") {
        setAutoCollapse(true);
      }
    })
    .catch(() => {});
}, []);
```

**Step 2: Modify Chats button onClick**

In the `onClick` handler for primary nav items (line 150-164), add auto-collapse for `/chat`:

Change the `/chat` branch from:
```typescript
if (item.href === "/chat") {
  if (!isChatRoute) {
    router.push("/chat");
  }
}
```

To:
```typescript
if (item.href === "/chat") {
  if (!isChatRoute) {
    router.push("/chat");
  }
  if (autoCollapse && !collapsed) {
    setCollapsed(true);
  }
}
```

**Step 3: Modify Agents button onClick**

Change the `/agents` branch from:
```typescript
} else if (item.href === "/agents") {
  router.push("/agents");
}
```

To:
```typescript
} else if (item.href === "/agents") {
  router.push("/agents");
  if (autoCollapse && !collapsed) {
    setCollapsed(true);
  }
}
```

**Step 4: Modify Settings button to auto-collapse**

The Settings button at the bottom (line 278-299) uses `<Link>` with `asChild`. It needs to be changed to a `Button` with `onClick` to support auto-collapse, OR we add `onClick` to the Button wrapper.

The cleanest approach: change Settings from `Link asChild` to a Button with onClick:

Replace the Settings button block (lines 278-299) with:

```tsx
        <Button
          variant="ghost"
          className={cn(
            NAV_BTN,
            isSettingsActive
              ? "bg-primary/10 text-primary font-medium"
              : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
          )}
          onClick={() => {
            router.push("/settings");
            if (autoCollapse && !collapsed) {
              setCollapsed(true);
            }
          }}
        >
          <div className={NAV_ICON_WRAP}>
            <SettingsIcon
              size={20}
              weight={isSettingsActive ? "fill" : "regular"}
            />
          </div>
          <span className={NAV_LABEL} style={{ opacity: textOpacity }}>
            {t("nav.settings")}
          </span>
        </Button>
```

**Step 5: Verify**

Run: `npm run typecheck && npm run lint`
Expected: PASS

**Step 6: Commit**

```bash
git add src/components/layout/NavRail.tsx
git commit -m "feat(nav): implement auto-collapse sidebar on non-tool nav click"
```

---

### Task 5: Final verification

**Step 1: Full typecheck + lint**

Run: `npm run typecheck && npm run lint`
Expected: PASS

**Step 2: Unit tests**

Run: `npm run test:unit`
Expected: All tests pass

**Step 3: Manual smoke test**

Run: `npm run dev`

Verify:
1. Go to Settings → General → see new "Auto-collapse Sidebar" toggle below language picker (default OFF)
2. Expand sidebar via Tools button, click Chats → sidebar should NOT auto-collapse (setting off)
3. Enable the toggle
4. Expand sidebar via Tools button, click Chats → sidebar should auto-collapse with animation
5. Expand sidebar via Tools button, click Agents → sidebar should auto-collapse
6. Expand sidebar via Tools button, click Settings → sidebar should auto-collapse
7. Expand sidebar via Tools button, click tool sub-items → sidebar should NOT collapse
8. Manual collapse button should still work regardless of setting
