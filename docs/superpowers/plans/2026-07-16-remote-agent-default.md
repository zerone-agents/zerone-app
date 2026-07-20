# Remote Agent Default Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Resolve chat Agent selection exclusively from the remote Agent catalog.

**Architecture:** Add one pure Agent-resolution helper shared by the composer and new-chat page. The selector displays remote Agent entries directly, including `general`, and derives its fallback display from the remote `isDefault` entry instead of the legacy Yiwan label.

**Tech Stack:** TypeScript, React 19, node:test.

## Global Constraints

- Do not change remote Agent API contracts or database schema.
- Do not persist synthetic local Agent IDs.
- Treat a remote `isDefault` Agent as the fallback for empty or unknown legacy IDs.

---

### Task 1: Add remote default Agent resolution

**Files:**
- Create: `src/lib/agent-selection.ts`
- Create: `src/__tests__/unit/agent-selection.test.ts`

- [x] Write a failing test that verifies an exact remote ID wins, while empty
  and unknown IDs resolve to the remote `isDefault` entry.
- [x] Implement `resolveRemoteAgentId(agents, agentId): string | null` and
  `getRemoteDefaultAgent(agents): RemoteAgent | null`.
- [x] Run the focused test until it passes.

### Task 2: Use remote resolution in the chat Agent selector

**Files:**
- Modify: `src/components/chat/AgentSelectorDropdown.tsx`
- Create: `src/__tests__/unit/agent-selector-remote-default.test.ts`

- [x] Write a failing source-level test asserting no Yiwan translation fallback,
  no `general` filtering, and use of the shared resolution helper.
- [x] Remove the synthetic `null` default item and stale cache replacement.
- [x] Render the remote default Agent for legacy/empty selections.
- [x] Run focused selector tests until they pass.

### Task 3: Persist the remote default ID for new sessions

**Files:**
- Modify: `src/app/chat/page.tsx`

- [x] Resolve the remote default before passing the Agent ID to the composer and
  before creating a new session.
- [x] Preserve historical session IDs while using the remote default for their
  display and subsequent user choices.
- [ ] Run `npm run test` and commit the implementation.
