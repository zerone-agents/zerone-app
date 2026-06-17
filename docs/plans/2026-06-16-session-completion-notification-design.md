# Session Completion Notification Design

## Goal
Notify users when a non-active chat session finishes streaming, mirroring the existing tool-call permission-request notification flow.

## Requirements
- Only trigger when the completed session is **not** the currently focused/active session.
- Show an in-app top banner notification.
- Show a native OS notification when the window is not focused.
- Clicking the notification navigates to the completed session.
- Use a light-green visual style for the completed state.

## Existing Mechanism to Reuse
- `window.dispatchEvent(new CustomEvent('stream-session-event', { detail: event }))` is already emitted on stream completion with `type: 'completed'`.
- `useSessionNotifications.ts` already handles `permission-request` and `user-question` events using:
  - `notification-queue.ts` for the single-item banner queue
  - `api.notification.show` for native notifications
  - `fetchSessionMeta` for session title/project
  - `handleNavigate` to jump to the session

## Proposed Changes

### 1. Extend notification type
File: `src/lib/notification-queue.ts`
- Add `'completed'` to the `NotificationItem.type` union.

### 2. Handle completion events
File: `src/hooks/useSessionNotifications.ts`
- Add a handler for `detail.type === 'completed'`.
- Build a `NotificationItem` with:
  - `id`: `completed-${sessionId}`
  - `type`: `'completed'`
  - `summary`: a localized "Session completed" label
  - `sessionId`, `sessionTitle`, `projectName`
- Skip enqueue when the session is the active session.
- Fetch meta and trigger native notification when `!document.hasFocus()`, identical to permission/question flow.
- Auto-dismiss any existing completed notification for the same session if a new stream starts on it (optional, can be omitted).

### 3. Render completed notification
File: `src/components/layout/SessionNotification.tsx`
- Import a success/completion icon (e.g., `CheckCircle` from `@/components/ui/icon`).
- When `notification.type === 'completed'`:
  - Use `CheckCircle` icon.
  - Label: localized `notification.completed`.
  - Apply light-green semantic styling using `--status-success-*` colors:
    - `border-l-status-success`
    - `border-status-success/30`
    - `bg-status-success/10`
    - icon `text-status-success-foreground`

### 4. i18n keys
Files: `src/i18n/en.ts`, `src/i18n/zh.ts`
- Add `notification.completed`: "Session completed" / "会话已完成"

### 5. Edge cases
- Multiple sessions completing while away: existing queue handles one-at-a-time banner; native notifications are fired for each.
- Active session completes: no banner, no native notification (current page already shows the result).
- No title/project: fallback to `chatList.noProject` already in use.

## Migration / Risks
- No backend or stream-manager changes required; event already emitted.
- Reuses queue, so no new global state.
- Visual color must use status-success tokens; raw colors are disallowed by lint.

## Verification
- `npm run typecheck`
- `npm run lint`
- Manual: start a stream in another session and wait for it to finish; verify banner and native notification appear.
