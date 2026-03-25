# Marketplace Install/Update Flow Design

## Context

The current marketplace install button (`POST /api/skills/marketplace/install`) spawns `npx skills add` with uncertain CLI parameters. The backend returns SSE but the frontend treats it as a regular fetch, so `res.ok` fires before the process completes. User gets no feedback on success/failure.

**New approach:** Delegate installation to Claude Code Agent. The button opens a confirmation dialog, then navigates to a new chat session where the user sends a pre-filled prompt for the Agent to handle installation via the `skill-market` skill.

## Design

### Flow

```
Click Install/Update → Confirm Dialog → Create Session → Navigate to /chat/{id} → User sends prompt → Agent installs
```

### 1. Confirmation Dialog

A simple dialog component with:
- Skill name
- Action label ("Install" or "Update")
- Pre-filled prompt shown in a readonly textarea: `使用 skill-market 安装 <skill-name>`
- Cancel / Confirm buttons

### 2. Session Creation & Navigation

On confirm:
1. Call `POST /api/chat/sessions` with `working_directory` = user's home (or current project dir)
2. Navigate to `/chat/{new-session-id}?prefill=<encoded-prompt>`
3. The chat page reads `prefill` query param and pre-fills the message input

**Note:** The existing `POST /api/chat/sessions` API and `ChatView`/`MessageInput` do not support pre-filling the input. Two options:
- **Option A (recommended):** Pass `prefill` as URL search param. `MessageInput` reads it on mount and sets the textarea value.
- **Option B:** Store prefill in a temporary location (localStorage/sessionStorage) and read it in ChatView.

We go with Option A since it's self-contained and survives page refresh.

### 3. Auto-refresh on Return

When the user navigates back to the Skills settings page (tab becomes visible again), re-fetch the local skills list. This is already partially handled by `fetchSkills` in `SkillsManager`. Add a visibility-change listener or re-fetch when the tab regains focus.

## Files to Modify

| File | Change |
|------|--------|
| `src/components/skills/MarketplacePlaceholder.tsx` | Replace `handleInstall` with dialog trigger; remove `installing` state |
| `src/components/skills/InstallSkillDialog.tsx` | **New** — confirmation dialog |
| `src/app/api/skills/marketplace/install/route.ts` | **Delete** — no longer needed |
| `src/components/chat/MessageInput.tsx` | Read `prefill` query param, set initial textarea value |
| `src/components/skills/SkillsManager.tsx` | Add visibility-change listener to re-fetch skills |

## Dialog Wireframe

```
┌─────────────────────────────────────┐
│  Install Skill                      │
│                                     │
│  Install "agentuse-share" from the  │
│  Zerone Skill Market?               │
│                                     │
│  ┌─────────────────────────────┐    │
│  │ 使用 skill-market 安装       │    │
│  │ agentuse-share              │    │
│  └─────────────────────────────┘    │
│                                     │
│           [Cancel]  [Install]       │
└─────────────────────────────────────┘
```

## Verification

1. Click "Install" on a marketplace skill → dialog appears with correct prompt
2. Click "Cancel" → dialog closes, nothing happens
3. Click "Install" → navigates to new chat session, input pre-filled
4. Send the pre-filled message → Agent runs skill-market installation
5. Navigate back to Skills settings → installed skill list is updated
6. Click "Update" on an already-installed skill → dialog says "Update" instead of "Install"
