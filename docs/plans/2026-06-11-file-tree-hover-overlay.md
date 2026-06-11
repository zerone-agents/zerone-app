# File Tree Hover Overlay Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** When the file tree panel is collapsed, hovering near the right edge or over toolbar buttons (file tree / memory) shows a floating file tree overlay, mirroring the sidebar hover overlay pattern.

**Architecture:** Copy the sidebar overlay pattern from `AppShell.tsx` — fixed-position hover zone + `transition-[width]` floating panel + `mousemove` mouseaway dismiss. Two new states (`fileTreeOverlayVisible`, `fileTreeOverlayLocked`) live in `PanelContext` so both `ChatToolbar` (triggers) and `chat/[id]/page.tsx` (renders overlay) can access them. Locked mode reuses the existing `ChatFilePanel` inline; overlay mode renders `FileTree` in a floating panel.

**Tech Stack:** React state, CSS transitions, mouse events. No new dependencies.

---

### Task 1: Add overlay state to PanelContext

**Files:**
- Modify: `src/hooks/usePanel.ts:7-51`
- Modify: `src/components/layout/AppShell.tsx`

**Step 1: Add overlay state types to usePanel.ts**

Add two new fields to `PanelContextValue`:

```typescript
fileTreeOverlayVisible: boolean;
setFileTreeOverlayVisible: (v: boolean) => void;
fileTreeOverlayLocked: boolean;
setFileTreeOverlayLocked: (v: boolean) => void;
```

**Step 2: Add state + context values in AppShell.tsx**

After the existing `sidebarOverlayLocked` state (line ~87), add:

```typescript
const [fileTreeOverlayVisible, setFileTreeOverlayVisible] = useState(false);
const [fileTreeOverlayLocked, setFileTreeOverlayLocked] = useState(false);
```

Pass all four into the `PanelContext.Provider` value object.

**Step 3: Commit**

```
feat: add file tree overlay state to PanelContext
```

---

### Task 2: Add mouseaway listener for file tree overlay

**Files:**
- Modify: `src/app/chat/[id]/page.tsx`

**Step 1: Add mousemove effect**

In `chat/[id]/page.tsx`, destructure the new overlay states from `usePanel()`. Add a `useEffect` (similar to `AppShell.tsx:89-110` but for the right side):

```typescript
useEffect(() => {
  if (fileTreeOpen) {
    requestAnimationFrame(() => {
      setFileTreeOverlayVisible(false);
      setFileTreeOverlayLocked(false);
    });
    return;
  }
  let raf = 0;
  const handler = (e: MouseEvent) => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      if (fileTreeOverlayLocked) return;
      const panelWidth = fileTreeCurrentWidth || 240;
      const inZone = e.clientX >= window.innerWidth - panelWidth;
      if (!inZone) {
        setFileTreeOverlayVisible(false);
      }
    });
  };
  window.addEventListener('mousemove', handler);
  return () => { cancelAnimationFrame(raf); window.removeEventListener('mousemove', handler); };
}, [fileTreeOpen, fileTreeOverlayLocked, fileTreeCurrentWidth]);
```

When `fileTreeOpen` is true (locked/inline mode), clear overlay state. When overlay is unlocked and mouse leaves the panel width zone, hide overlay.

**Step 2: Commit**

```
feat: add mouseaway listener for file tree overlay
```

---

### Task 3: Render hover zone + floating overlay panel

**Files:**
- Modify: `src/app/chat/[id]/page.tsx`

**Step 1: Add right-edge hover zone and overlay panel to JSX**

After the closing `</div>` of the main flex container (line ~190), but still inside the outer wrapper, add the hover zone and overlay. Only render when `!fileTreeOpen`:

```tsx
{!fileTreeOpen && (
  <>
    <div
      className="pointer-events-auto fixed right-0 top-0 bottom-0 z-30"
      style={{ width: 12 }}
      onMouseEnter={() => { if (!fileTreeOverlayLocked) setFileTreeOverlayVisible(true); }}
    />
    <div
      className={cn(
        "fixed top-0 right-0 h-screen flex overflow-hidden rounded-l-lg",
        "transition-[width] duration-200",
        "shadow-xl border-l border-border/30",
        "z-40 pointer-events-auto",
      )}
      style={{ width: fileTreeOverlayVisible && !fileTreeOverlayLocked ? fileTreeCurrentWidth : 0 }}
    >
      <div className="flex h-full flex-1 flex-col bg-background overflow-hidden">
        <FileTree
          workingDirectory={workingDirectory}
          workspaceDirectory={workspaceDirectory}
          onFileSelect={handleOverlayFileSelect}
          onFileAdd={handleOverlayFileAdd}
        />
      </div>
    </div>
  </>
)}
```

Need to destructure `workingDirectory` and `workspaceDirectory` from `usePanel()`. Need `handleOverlayFileSelect` and `handleOverlayFileAdd` callbacks (same logic as `ChatFilePanel` but using overlay state). Need to import `FileTree`, `cn`.

Note: need to add `useCallback` for `handleOverlayFileSelect` and `handleOverlayFileAdd`. `resolveBaseDir` is needed from `usePanel()` too.

The `fileTreeCurrentWidth` state already exists in this file (line 36-38).

**Step 2: Commit**

```
feat: render file tree hover overlay panel and right-edge hover zone
```

---

### Task 4: Wire toolbar buttons to show overlay on hover

**Files:**
- Modify: `src/components/chat/ChatToolbar.tsx`

**Step 1: Add onMouseEnter to file tree button**

Destructure `fileTreeOverlayVisible`, `setFileTreeOverlayVisible`, `fileTreeOverlayLocked` from `usePanel()`.

On the file tree `<Button>` (line ~224-232), add `onMouseEnter`:

```tsx
<Button
  variant={fileTreeOpen ? 'secondary' : 'ghost'}
  size="icon-sm"
  className={fileTreeOpen ? '' : 'text-muted-foreground hover:text-foreground'}
  onClick={() => setFileTreeOpen(!fileTreeOpen)}
  onMouseEnter={() => { if (!fileTreeOpen && !fileTreeOverlayLocked) setFileTreeOverlayVisible(true); }}
>
```

**Step 2: Add onMouseEnter to memory button**

On the memory `<Button>` (line ~193-215), add the same `onMouseEnter`:

```tsx
onMouseEnter={() => { if (!fileTreeOpen && !fileTreeOverlayLocked) setFileTreeOverlayVisible(true); }}
```

**Step 3: Commit**

```
feat: toolbar buttons trigger file tree overlay on hover
```

---

### Task 5: Lock/unlock logic on button click

**Files:**
- Modify: `src/components/chat/ChatToolbar.tsx`

**Step 1: Update file tree button click handler**

When `!fileTreeOpen`, clicking the file tree button should toggle overlay lock:

```tsx
onClick={() => {
  if (fileTreeOverlayVisible && !fileTreeOpen) {
    setFileTreeOverlayLocked(prev => !prev);
  } else {
    setFileTreeOpen(!fileTreeOpen);
  }
}}
```

When overlay is showing, click toggles lock. When it's not showing (overlay hidden), click opens inline panel as before.

**Step 2: Update memory button click handler**

Same pattern for the memory button — if overlay is visible and not locked, lock it:

```tsx
onClick={async () => {
  if (!workingDirectory) return;
  if (isMemoryPreviewOpen) {
    setPreviewOpen(false);
    return;
  }
  // lock overlay if visible
  if (fileTreeOverlayVisible && !fileTreeOverlayLocked) {
    setFileTreeOverlayLocked(true);
  }
  try {
    const res = await fetch(`/api/memory?workingDirectory=${encodeURIComponent(workingDirectory)}`);
    const data = await res.json();
    if (data.workspacePath) {
      setPreviewFile(data.workspacePath);
      setPreviewOpen(true);
    }
  } catch { /* silent */ }
}}
```

**Step 3: Commit**

```
feat: lock/unlock file tree overlay on toolbar button click
```

---

### Task 6: Update button visual states for overlay

**Files:**
- Modify: `src/components/chat/ChatToolbar.tsx`

**Step 1: Update file tree button variant**

The button should show `secondary` when either `fileTreeOpen` (inline) or `fileTreeOverlayVisible` (overlay):

```tsx
variant={fileTreeOpen || fileTreeOverlayVisible ? 'secondary' : 'ghost'}
```

And the className conditional:

```tsx
className={fileTreeOpen || fileTreeOverlayVisible ? '' : 'text-muted-foreground hover:text-foreground'}
```

**Step 2: Commit**

```
feat: update toolbar button visual state for overlay mode
```

---

### Task 7: Verify and test

**Step 1: Run typecheck**

```bash
npm run typecheck
```

**Step 2: Run lint**

```bash
npm run lint
```

**Step 3: Run unit tests**

```bash
npm run test:unit
```

**Step 4: Manual test checklist**

- [ ] File tree collapsed: hover right edge → overlay appears
- [ ] File tree collapsed: hover toolbar file-tree button → overlay appears
- [ ] File tree collapsed: hover memory button → overlay appears
- [ ] Mouse leaves overlay area → overlay disappears
- [ ] Click toolbar file-tree button while overlay visible → overlay locks
- [ ] Click again → overlay unlocks, mouseaway hides it
- [ ] Click toolbar file-tree button while no overlay → inline panel opens (original behavior)
- [ ] Inline panel open: overlay hidden, mouseaway listener inactive
- [ ] Close inline panel: overlay hover starts working again
