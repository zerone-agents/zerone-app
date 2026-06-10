# Agent Selector in Input Bar

Date: 2026-06-09

## Summary

Add an Agent selector dropdown to the message input bar, positioned left of the Model selector. Replaces the existing Dialog-based agent picker on the new chat page and extends agent switching to existing sessions.

## Context

- Agent selection currently only exists on `/chat` (new chat) via a centered pill button above the input that opens a full-screen Dialog
- Existing sessions (`/chat/[id]`) have no agent switching UI — agent is fixed from session data
- The input bar footer uses `PromptInputTools` with tools arranged left-to-right: `[AttachFile] [Folder] [SlashCmd] [ModelSelector] [Effort?] ... [ContextUsage] [Submit]`
- An unused `AgentSelectorDropdown` component exists (Radix Popover-based) but is not wired into the input

## Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Scope | All pages (new + existing sessions) | User should be able to switch agents mid-session |
| Interaction | Dropdown menu (CommandList pattern) | Consistent with ModelSelector |
| Trigger style | Agent icon + name + CaretDown | Visual parity with ModelSelector |
| Existing Dialog | Remove | Replaced by input bar dropdown, less clutter |
| Agent switch behavior | Immediate, no new session | Next message uses new agent |
| Implementation | New component modeled after ModelSelectorDropdown | Clean code, same proven pattern |

## Component Design

### AgentSelectorDropdown (rewrite)

File: `src/components/chat/AgentSelectorDropdown.tsx`

Pattern: `PromptInputButton` trigger + `CommandList` floating panel (same as ModelSelectorDropdown).

```
Trigger: [AgentIcon(14px)] [AgentName(truncated)] [CaretDown]
         font-mono text-xs, same styling as ModelSelector trigger

Dropdown (w-64, bottom-full mb-1.5):
  ┌────────────────────────────┐
  │ 🔍 Search agents...        │  CommandListSearch
  ├────────────────────────────┤
  │ ✓ [icon] Agent Name        │  Selected: checkmark
  │          Default badge      │  Default agent badge
  │   [icon] Agent Name        │  Others: no checkmark
  │          Agent description  │  Gray description text
  │   ...                      │
  ├────────────────────────────┤
  │ Manage Agents →            │  Footer link
  └────────────────────────────┘
```

Props:
```typescript
interface AgentSelectorDropdownProps {
  agents: RemoteAgent[];
  currentAgentId: string;
  onAgentChange: (agentId: string) => void;
}
```

Data: `useRemoteAgents()` called in `MessageInput`, passed as prop.

### Layout Change

Before:
```
[AttachFile] [Folder] [SlashCmd] [ModelSelector] [Effort?] ... [ContextUsage] [Submit]
```

After:
```
[AttachFile] [Folder] [SlashCmd] [AgentSelector] [ModelSelector] [Effort?] ... [ContextUsage] [Submit]
```

Agent selector inserted between SlashCmd and ModelSelector in `PromptInputTools`.

### Files to Delete

- `src/components/chat/AgentSelectorTrigger.tsx` — centered pill above input
- `src/components/chat/AgentSelectorDialog.tsx` — full-screen Dialog

### Files to Modify

| File | Change |
|------|--------|
| `src/components/chat/AgentSelectorDropdown.tsx` | Rewrite: CommandList + PromptInputButton pattern |
| `src/components/chat/MessageInput.tsx` | Call `useRemoteAgents()`, render `AgentSelectorDropdown` in tools row, pass `onAgentChange` callback |
| `src/app/chat/page.tsx` | Remove `AgentSelectorTrigger` + `AgentSelectorDialog`, agent state managed by MessageInput |
| `src/app/chat/[id]/page.tsx` | Pass `session.agent_id` as initial agent, allow switching via MessageInput |
| `src/components/chat/ChatView.tsx` | Pass `agentId` + `onAgentChange` through to MessageInput |
| `src/i18n/en.ts` | Add `agentSelector.search`, `agentSelector.default`, `agentSelector.manageAgents` |
| `src/i18n/zh.ts` | Add corresponding Chinese translations |

### i18n Keys

| Key | EN | ZH |
|-----|----|----|
| `agentSelector.search` | Search agents... | 搜索 Agent... |
| `agentSelector.default` | Default | 默认 |
| `agentSelector.manageAgents` | Manage Agents | 管理 Agent |

## Data Flow

```
useRemoteAgents() → agents: RemoteAgent[]
                    ↓
         MessageInput (state: selectedAgentId)
                    ↓
         AgentSelectorDropdown (display + selection)
                    ↓
         onAgentChange(agentId) → updates selectedAgentId
                    ↓
         Next message sent with new agentId
```

Existing session init: `session.agent_id` → initial `selectedAgentId` → can be changed via dropdown.
