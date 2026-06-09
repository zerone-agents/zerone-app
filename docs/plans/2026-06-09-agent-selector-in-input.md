# Agent Selector in Input Bar — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add an Agent selector dropdown to the message input bar (left of Model selector), replacing the Dialog-based picker on new chat and extending agent switching to existing sessions.

**Architecture:** Rewrite `AgentSelectorDropdown` to use the same `CommandList` + `PromptInputButton` pattern as `ModelSelectorDropdown`. Wire it into `MessageInput`'s `PromptInputTools` row. Remove `AgentSelectorTrigger` and `AgentSelectorDialog`. Add `onAgentChange` prop to `MessageInput` and `ChatView` for existing sessions.

**Tech Stack:** React 19, Next.js 16 App Router, `useRemoteAgents` hook, `CommandList` pattern components from `@/components/patterns`, `PromptInputButton` from `@/components/ai-elements/prompt-input`.

---

### Task 1: Add i18n keys

**Files:**
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`

**Step 1: Add keys to en.ts**

Find the `composer` section and add after `manageProviders`:

```typescript
'agentSelector.search': 'Search agents...',
'agentSelector.default': 'Default',
'agentSelector.manageAgents': 'Manage Agents',
```

**Step 2: Add keys to zh.ts**

Same location in zh.ts:

```typescript
'agentSelector.search': '搜索 Agent...',
'agentSelector.default': '默认',
'agentSelector.manageAgents': '管理 Agent',
```

**Step 3: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat(i18n): add agent selector keys"
```

---

### Task 2: Rewrite AgentSelectorDropdown

**Files:**
- Rewrite: `src/components/chat/AgentSelectorDropdown.tsx`

**Reference:** `src/components/chat/ModelSelectorDropdown.tsx` — exact same pattern (PromptInputButton trigger, CommandList dropdown, outside-click close, search filter).

**Step 1: Write the new component**

Replace the entire file content with:

```tsx
'use client';

import { useRef, useState, useEffect, useCallback } from 'react';
import { CaretDown } from '@/components/ui/icon';
import { DynamicIcon } from '@/components/ui/dynamic-icon';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import { PromptInputButton } from '@/components/ai-elements/prompt-input';
import { getAgentVisualBranding } from '@/lib/agent-branding';
import {
  CommandList,
  CommandListSearch,
  CommandListItems,
  CommandListItem,
  CommandListFooter,
  CommandListFooterAction,
} from '@/components/patterns';
import type { RemoteAgent, LocalizedName } from '@/types';

interface AgentSelectorDropdownProps {
  agents: RemoteAgent[];
  currentAgentId: string | null;
  onAgentChange: (agentId: string | null) => void;
  resolveName: (name: LocalizedName) => string;
}

export function AgentSelectorDropdown({
  agents,
  currentAgentId,
  onAgentChange,
  resolveName,
}: AgentSelectorDropdownProps) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');

  const availableAgents = agents.filter((a) => a.enabled);

  const currentAgent = agents.find((a) => a.id === currentAgentId);
  const currentBranding = currentAgent
    ? getAgentVisualBranding(currentAgent.id, currentAgent.config)
    : null;
  const displayLabel = currentAgent
    ? resolveName(currentAgent.config.title)
    : t('chat.yiAssistant' as keyof import('@/i18n').TranslationKey);

  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setSearch('');
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [isOpen]);

  const handleSelect = useCallback((agentId: string | null) => {
    onAgentChange(agentId);
    setIsOpen(false);
    setSearch('');
  }, [onAgentChange]);

  const sq = search.toLowerCase();
  const filtered = availableAgents.filter((a) => {
    const name = resolveName(a.config.title).toLowerCase();
    return !sq || name.includes(sq);
  });

  return (
    <div className="relative" ref={menuRef}>
      <PromptInputButton onClick={() => setIsOpen((prev) => !prev)}>
        {currentAgent && currentBranding ? (
          <span className="shrink-0 w-3.5 h-3.5 flex items-center justify-center" style={{ color: currentBranding.color }}>
            <DynamicIcon name={currentAgent.config.iconName} fallback={currentBranding.icon} size={14} color={currentBranding.color} />
          </span>
        ) : (
          <span className="shrink-0 w-3.5 h-3.5 flex items-center justify-center text-primary">
            <DynamicIcon fallback={currentBranding?.icon ?? (() => null)} size={14} color={currentBranding?.color ?? 'currentColor'} />
          </span>
        )}
        <span className="text-xs max-w-[80px] truncate">{displayLabel}</span>
        <CaretDown size={10} className={cn('transition-transform duration-200', isOpen && 'rotate-180')} />
      </PromptInputButton>

      {isOpen && (
        <CommandList className="w-56 mb-1.5">
          <CommandListSearch
            placeholder={t('agentSelector.search' as keyof import('@/i18n').TranslationKey)}
            value={search}
            onChange={setSearch}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setIsOpen(false);
                setSearch('');
              }
            }}
          />
          <CommandListItems>
            <div className="py-0.5">
              <CommandListItem
                active={currentAgentId === null}
                onClick={() => handleSelect(null)}
                className="justify-between"
              >
                <span className="text-xs flex items-center gap-1.5">
                  {t('chat.yiAssistant' as keyof import('@/i18n').TranslationKey)}
                </span>
                {currentAgentId === null && <span className="text-xs">&#10003;</span>}
              </CommandListItem>
            </div>
            {filtered.map((agent) => {
              const isActive = currentAgentId === agent.id;
              const branding = getAgentVisualBranding(agent.id, agent.config);
              const name = resolveName(agent.config.title);
              const isDefault = agent.isDefault;
              const isZh = t('nav.settings' as keyof import('@/i18n').TranslationKey) === '设置';
              return (
                <div className="py-0.5" key={agent.id}>
                  <CommandListItem
                    active={isActive}
                    onClick={() => handleSelect(agent.id)}
                    className="justify-between"
                  >
                    <span className="text-xs flex items-center gap-1.5">
                      <span className="shrink-0 w-3.5 h-3.5 flex items-center justify-center" style={{ color: branding.color }}>
                        <DynamicIcon name={agent.config.iconName} fallback={branding.icon} size={14} color={branding.color} />
                      </span>
                      {name}
                      {isDefault && (
                        <span className="text-[9px] px-1 py-0 rounded bg-primary/10 text-primary font-medium">
                          {isZh ? '默认' : 'Default'}
                        </span>
                      )}
                    </span>
                    {isActive && <span className="text-xs">&#10003;</span>}
                  </CommandListItem>
                </div>
              );
            })}
            {filtered.length === 0 && (
              <div className="px-3 py-3 text-center text-xs text-muted-foreground">
                No agents found
              </div>
            )}
          </CommandListItems>
          <CommandListFooter>
            <CommandListFooterAction onClick={() => { setIsOpen(false); setSearch(''); }}>
              {t('agentSelector.manageAgents' as keyof import('@/i18n').TranslationKey)}
            </CommandListFooterAction>
          </CommandListFooter>
        </CommandList>
      )}
    </div>
  );
}
```

**Step 2: Verify no TypeScript errors**

Run: `npm run typecheck`

**Step 3: Commit**

```bash
git add src/components/chat/AgentSelectorDropdown.tsx
git commit -m "feat: rewrite AgentSelectorDropdown with CommandList pattern"
```

---

### Task 3: Wire AgentSelectorDropdown into MessageInput

**Files:**
- Modify: `src/components/chat/MessageInput.tsx`

**Step 1: Add imports**

Add after the existing `ModelSelectorDropdown` import (line 19):

```typescript
import { AgentSelectorDropdown } from './AgentSelectorDropdown';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
```

**Step 2: Add onAgentChange prop**

Add to `MessageInputProps` interface after `agentId` (line 71):

```typescript
/** Callback when agent changes */
onAgentChange?: (agentId: string | null) => void;
```

**Step 3: Destructure new prop**

Add `onAgentChange` to the destructured props in the component function (after `agentId` on line 104):

```typescript
onAgentChange,
```

**Step 4: Call useRemoteAgents hook**

Add after line 157 (the `useProviderModels` call):

```typescript
const { agents, resolveName } = useRemoteAgents();
```

**Step 5: Render AgentSelectorDropdown in PromptInputTools**

Insert **before** the ModelSelectorDropdown block (before line 452 `<ModelSelectorDropdown>`), inside `<PromptInputTools>`:

```tsx
{/* Agent selector */}
<AgentSelectorDropdown
  agents={agents}
  currentAgentId={agentId ?? null}
  onAgentChange={onAgentChange ?? (() => {})}
  resolveName={resolveName}
/>
```

**Step 6: Verify no TypeScript errors**

Run: `npm run typecheck`

**Step 7: Commit**

```bash
git add src/components/chat/MessageInput.tsx
git commit -m "feat: wire AgentSelectorDropdown into MessageInput"
```

---

### Task 4: Update ChatView to pass agent change through

**Files:**
- Modify: `src/components/chat/ChatView.tsx`

**Step 1: Add state for agent switching**

After `const [selectedEffort, setSelectedEffort]` (line 123), add:

```typescript
const [currentAgentId, setCurrentAgentId] = useState(agentId);
```

**Step 2: Pass to MessageInput**

In the `<MessageInput>` block (around line 417), change the `agentId` prop from:

```tsx
agentId={agentId}
```

to:

```tsx
agentId={currentAgentId}
onAgentChange={setCurrentAgentId}
```

**Step 3: Verify typecheck**

Run: `npm run typecheck`

**Step 4: Commit**

```bash
git add src/components/chat/ChatView.tsx
git commit -m "feat: ChatView passes agent change handler to MessageInput"
```

---

### Task 5: Remove AgentSelectorTrigger and AgentSelectorDialog from new chat page

**Files:**
- Modify: `src/app/chat/page.tsx`
- Delete: `src/components/chat/AgentSelectorTrigger.tsx`
- Delete: `src/components/chat/AgentSelectorDialog.tsx`

**Step 1: Remove imports from page.tsx**

Remove these two import lines (lines 18-19):

```typescript
import { AgentSelectorDialog } from '@/components/chat/AgentSelectorDialog';
import { AgentSelectorTrigger } from '@/components/chat/AgentSelectorTrigger';
```

**Step 2: Remove AgentSelectorTrigger and Dialog JSX**

Remove the block from lines 448-464:

```tsx
{/* Agent selector — centered above input */}
<div className="flex justify-center pb-2">
  <AgentSelectorTrigger
    selectedAgentId={selectedAgentId}
    onClick={() => setAgentDialogOpen(true)}
  />
</div>

{/* Agent selector dialog */}
<AgentSelectorDialog
  open={agentDialogOpen}
  onOpenChange={setAgentDialogOpen}
  onSelectAgent={(agentId) => {
    setSelectedAgentId(agentId);
    setAgentDialogOpen(false);
  }}
/>
```

**Step 3: Remove `agentDialogOpen` state and related imports**

Remove (line 135):

```typescript
const [agentDialogOpen, setAgentDialogOpen] = useState(false);
```

Also remove the `useAgentActivationStates` import if it was only used by the Dialog. Check if it's used elsewhere in the file — if only used by Dialog/Trigger, remove it.

**Step 4: Pass onAgentChange to MessageInput**

In the `<MessageInput>` block (around line 466), add:

```tsx
onAgentChange={setSelectedAgentId}
```

**Step 5: Delete unused files**

```bash
rm src/components/chat/AgentSelectorTrigger.tsx
rm src/components/chat/AgentSelectorDialog.tsx
```

**Step 6: Verify no TypeScript errors or broken imports**

Run: `npm run typecheck`

**Step 7: Commit**

```bash
git add -A
git commit -m "refactor: remove AgentSelectorTrigger/Dialog, agent selection via input bar"
```

---

### Task 6: Lint and typecheck

**Step 1: Run lint**

Run: `npm run lint`

Fix any issues.

**Step 2: Run typecheck**

Run: `npm run typecheck`

Fix any issues.

**Step 3: Final commit if fixes needed**

```bash
git add -A
git commit -m "fix: lint and typecheck cleanup"
```

---

## File Summary

| Action | File |
|--------|------|
| Modify | `src/i18n/en.ts` |
| Modify | `src/i18n/zh.ts` |
| Rewrite | `src/components/chat/AgentSelectorDropdown.tsx` |
| Modify | `src/components/chat/MessageInput.tsx` |
| Modify | `src/components/chat/ChatView.tsx` |
| Modify | `src/app/chat/page.tsx` |
| Delete | `src/components/chat/AgentSelectorTrigger.tsx` |
| Delete | `src/components/chat/AgentSelectorDialog.tsx` |
