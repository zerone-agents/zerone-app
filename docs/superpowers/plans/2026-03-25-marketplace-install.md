# Marketplace Install/Update Flow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the broken CLI-based install flow with a confirmation dialog → new chat session flow that delegates installation to the Claude Code Agent.

**Architecture:** Click Install/Update → show confirmation dialog → on confirm, create a new chat session via existing `POST /api/chat/sessions` API, navigate to `/chat/{id}?prefill=<encoded-prompt>`. The MessageInput reads the `prefill` query param and sets the initial textarea value. On return to Skills page, re-fetch local skills list via visibility-change listener.

**Tech Stack:** React, Radix Dialog (existing `src/components/ui/dialog.tsx`), Next.js router, existing session API.

---

### Task 1: Create InstallSkillDialog component

**Files:**
- Create: `src/components/skills/InstallSkillDialog.tsx`

- [ ] **Step 1: Create the dialog component**

```tsx
"use client";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/hooks/useTranslation";

interface InstallSkillDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  skillName: string;
  isUpdate: boolean;
  onConfirm: () => void;
}

export function InstallSkillDialog({
  open,
  onOpenChange,
  skillName,
  isUpdate,
  onConfirm,
}: InstallSkillDialogProps) {
  const { t } = useTranslation();
  const prompt = `使用 skill-market 安装 ${skillName}`;

  const handleConfirm = () => {
    onConfirm();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isUpdate ? t("skills.updateSkill") : t("skills.installSkill")}
          </DialogTitle>
          <DialogDescription>
            {isUpdate
              ? t("skills.updateSkillDesc", { name: skillName })
              : t("skills.installSkillDesc", { name: skillName })}
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-md bg-muted p-3">
          <p className="text-sm font-mono">{prompt}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleConfirm}>
            {isUpdate ? t("skills.update") : t("skills.install")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
```

- [ ] **Step 2: Add i18n keys**

In `src/i18n/zh.ts`, add:
```ts
'skills.installSkill': '安装技能',
'skills.updateSkill': '更新技能',
'skills.installSkillDesc': '从 Zerone 技能市场安装 "{name}"？',
'skills.updateSkillDesc': '从 Zerone 技能市场更新 "{name}"？',
```

In `src/i18n/en.ts`, add:
```ts
'skills.installSkill': 'Install Skill',
'skills.updateSkill': 'Update Skill',
'skills.installSkillDesc': 'Install "{name}" from Zerone Skill Market?',
'skills.updateSkillDesc': 'Update "{name}" from Zerone Skill Market?',
```

- [ ] **Step 3: Run typecheck**

Run: `npx tsc --noEmit`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add src/components/skills/InstallSkillDialog.tsx src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat: add InstallSkillDialog component for marketplace flow"
```

---

### Task 2: Wire dialog into MarketplacePlaceholder

**Files:**
- Modify: `src/components/skills/MarketplacePlaceholder.tsx`
- Delete: `src/app/api/skills/marketplace/install/route.ts`

- [ ] **Step 1: Replace handleInstall with dialog state in MarketplacePlaceholder.tsx**

Remove the existing `handleInstall` function and `installing` state. Add dialog state:

```tsx
// Remove these:
const [installing, setInstalling] = useState<string | null>(null);
// And the entire handleInstall function

// Add these:
const [dialogSkill, setDialogSkill] = useState<string | null>(null);
const isDialogOpen = dialogSkill !== null;
const isDialogUpdate = dialogSkill ? installedSkillNames.includes(dialogSkill) : false;

const handleInstallClick = (skillName: string) => {
  setDialogSkill(skillName);
};

const handleInstallConfirm = async () => {
  if (!dialogSkill) return;
  const prompt = `使用 skill-market 安装 ${dialogSkill}`;

  try {
    const model = localStorage.getItem("yione:last-model") || "";
    const providerId = localStorage.getItem("yione:last-provider-id") || "";
    const workingDir = localStorage.getItem("yione:last-working-directory") || process.env.HOME || "/";

    const res = await fetch("/api/chat/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ working_directory: workingDir, model, provider_id: providerId }),
    });
    if (res.ok) {
      const data = await res.json();
      const prefill = encodeURIComponent(prompt);
      window.dispatchEvent(new CustomEvent("session-created"));
      window.location.href = `/chat/${data.session.id}?prefill=${prefill}`;
    }
  } catch {
    // ignore
  }
};
```

- [ ] **Step 2: Update the install/update button in the header to use dialog**

Replace the button's `onClick`:

```tsx
<Button
  size="sm"
  variant={isSelectedInstalled ? "outline" : "default"}
  className={cn(
    "ml-2 h-7 text-xs gap-1",
    isSelectedInstalled && "text-blue-500 border-blue-500/30 hover:bg-blue-500/10"
  )}
  onClick={() => handleInstallClick(selected.name)}
>
  {isSelectedInstalled ? (
    <>
      <ArrowsClockwise size={12} />
      {t('skills.update')}
    </>
  ) : (
    <>
      <DownloadSimple size={12} />
      {t('skills.install')}
    </>
  )}
</Button>
```

- [ ] **Step 3: Add the InstallSkillDialog to the JSX**

After the closing `</div>` of the marketplace container, add:

```tsx
<InstallSkillDialog
  open={isDialogOpen}
  onOpenChange={(open) => { if (!open) setDialogSkill(null); }}
  skillName={dialogSkill || ""}
  isUpdate={isDialogUpdate}
  onConfirm={handleInstallConfirm}
/>
```

Add the import at top:
```tsx
import { InstallSkillDialog } from "./InstallSkillDialog";
```

- [ ] **Step 4: Remove unused imports**

Remove `installing`-related imports if any became unused (`SpinnerGap` from the install button spinner — check if still used for readme loading).

- [ ] **Step 5: Delete the broken backend install endpoint**

```bash
rm src/app/api/skills/marketplace/install/route.ts
```

- [ ] **Step 6: Run typecheck**

Run: `npx tsc --noEmit`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add src/components/skills/MarketplacePlaceholder.tsx
git rm src/app/api/skills/marketplace/install/route.ts
git commit -m "feat: wire InstallSkillDialog into marketplace, delete broken install API"
```

---

### Task 3: Add prefill support to MessageInput

**Files:**
- Modify: `src/components/chat/MessageInput.tsx`
- Modify: `src/components/chat/ChatView.tsx`

- [ ] **Step 1: Add `prefill` prop to MessageInput**

In `src/components/chat/MessageInput.tsx`, add to the `MessageInputProps` interface:

```ts
interface MessageInputProps {
  // ... existing props
  /** Initial message pre-fill value (from URL param) */
  prefill?: string;
}
```

Add to the destructured props:

```tsx
export function MessageInput({
  // ... existing props
  prefill,
}: MessageInputProps) {
```

After the `useState('')` for `inputValue`, add a useEffect to apply prefill:

```tsx
const [inputValue, setInputValue] = useState('');

// Apply prefill from URL param once on mount
useEffect(() => {
  if (prefill) {
    setInputValue(prefill);
    // Clean the URL param so refresh doesn't re-prefill
    const url = new URL(window.location.href);
    url.searchParams.delete('prefill');
    window.history.replaceState({}, '', url.toString());
  }
}, [prefill]);
```

- [ ] **Step 2: Pass prefill from ChatView to MessageInput**

In `src/components/chat/ChatView.tsx`:

Add to imports:
```tsx
import { useSearchParams } from 'next/navigation';
```

Inside the `ChatView` function component, add:
```tsx
const searchParams = useSearchParams();
const prefill = searchParams.get('prefill') || undefined;
```

Pass to MessageInput:
```tsx
<MessageInput
  key={sessionId}
  // ... existing props
  prefill={prefill}
/>
```

**Important:** Since `ChatView` is used inside both `src/app/chat/[id]/page.tsx` and `src/components/layout/SplitColumn.tsx`, and `useSearchParams` requires a `Suspense` boundary in App Router, wrap the `ChatView` usage in `src/app/chat/[id]/page.tsx` with `<Suspense>`:

In `src/app/chat/[id]/page.tsx`:
```tsx
import { Suspense } from 'react';

// In the return, wrap ChatView:
<Suspense fallback={<div className="flex h-full items-center justify-center"><SpinnerGap size={32} className="animate-spin text-muted-foreground" /></div>}>
  <ChatView key={id} sessionId={id} initialMessages={messages} initialHasMore={hasMore} modelName={sessionModel} providerId={sessionProviderId} initialPermissionProfile={sessionPermissionProfile} />
</Suspense>
```

For `SplitColumn.tsx`, check if it also needs wrapping. Since `useSearchParams` is used inside `ChatView` itself, both call sites need a Suspense boundary. Add the same wrapping in `SplitColumn.tsx`.

- [ ] **Step 3: Run typecheck**

Run: `npx tsc --noEmit`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add src/components/chat/MessageInput.tsx src/components/chat/ChatView.tsx src/app/chat/[id]/page.tsx
git commit -m "feat: add prefill support to MessageInput via URL param"
```

---

### Task 4: Auto-refresh skills on page visibility

**Files:**
- Modify: `src/components/skills/SkillsManager.tsx`

- [ ] **Step 1: Add visibility-change listener**

In `src/components/skills/SkillsManager.tsx`, add a new useEffect after the existing `fetchSkills` useEffect:

```tsx
// Re-fetch skills when the page becomes visible again (e.g. user returns from chat)
useEffect(() => {
  const handleVisibilityChange = () => {
    if (document.visibilityState === "visible") {
      fetchSkills();
    }
  };
  document.addEventListener("visibilitychange", handleVisibilityChange);
  return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
}, [fetchSkills]);
```

- [ ] **Step 2: Run typecheck**

Run: `npx tsc --noEmit`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/components/skills/SkillsManager.tsx
git commit -m "feat: auto-refresh skills list when page becomes visible"
```

---

### Task 5: Verify end-to-end

- [ ] **Step 1: Start dev server and verify with CDP**

Run: `PORT=3001 npm run dev`

1. Navigate to Settings → Skills → Marketplace tab
2. Click "Install" on a skill → confirm dialog appears with correct prompt text
3. Click "Cancel" → dialog closes
4. Click "Install" again → click confirm → navigates to new chat session with pre-filled input
5. Verify the pre-filled text is visible in the input textarea
6. URL should have `?prefill=` removed after applying (clean history state)
7. Navigate back to Skills → Marketplace tab → skills list refreshes
8. Click "Update" on an installed skill → dialog title says "更新技能"
