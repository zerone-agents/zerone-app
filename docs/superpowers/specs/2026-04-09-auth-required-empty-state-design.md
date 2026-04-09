# Auth Required Empty State Design

Date: 2026-04-09

## Background

The app currently has no login gating in the chat area. Users can access the chat interface without logging in. The only login entry point is the avatar dropdown in NavRail. We need to show a blank page with a login prompt when the user is not logged in, completely replacing the chat interface.

## Decision

**Approach B: New independent component** — Create a dedicated `AuthRequiredState` component that completely replaces the chat area when the user is not logged in.

Chosen over extending `ChatEmptyState` (approach A) because login gating is a different concern from "missing directory/provider" empty states. Keeping them separate avoids mixing responsibilities and keeps ChatEmptyState focused on chat-specific onboarding.

## Design

### New Component: `AuthRequiredState`

**File:** `src/components/chat/AuthRequiredState.tsx`

Layout mirrors SetupWizard (`src/components/setup-wizard/SetupWizard.tsx`):
- Full area centered: `flex flex-1 items-center justify-center`
- Content area: `max-w-sm text-center`
- Three elements vertically stacked:
  1. Icon: `UserCircle` from `@/components/ui/icon`
  2. Title: `t('auth.loginRequired')` — "请先登录" / "Login required"
  3. Login button: `t('auth.login')` — "登录" / "Login"
- Button onClick calls `window.electronAPI.auth.login()`, then calls `onLoginSuccess()` callback on success

**Props:**
```typescript
interface AuthRequiredStateProps {
  onLoginSuccess: () => void;
}
```

### Page Changes

**`src/app/chat/page.tsx` (NewChatPage):**
- Import and call `useUserInfo()`
- When `userInfo === null && !loading`: return `<AuthRequiredState onLoginSuccess={refresh} />`, replacing the entire page
- When logged in: render existing chat UI as before

**`src/app/chat/[id]/page.tsx` (ChatSessionPage):**
- Same logic: import `useUserInfo`, return `<AuthRequiredState />` when not logged in
- Existing session remains loaded; once logged in and `refresh()` is called, the component re-renders and shows the chat

### Auth State Source

Use the existing `useUserInfo` hook directly in both page components. No new global auth context or state library needed. This is consistent with how NavRail already consumes auth state.

### i18n

No new keys needed. Existing keys cover the UI:
- `auth.loginRequired` — title
- `auth.login` — button label

### Transition After Login

Automatic. After `window.electronAPI.auth.login()` resolves successfully, the component calls the `onLoginSuccess` callback which triggers `useUserInfo.refresh()`. The page re-renders with `userInfo` populated, showing the normal chat interface.

## Files Changed

| File | Change |
|------|--------|
| `src/components/chat/AuthRequiredState.tsx` | **New** — login prompt component |
| `src/app/chat/page.tsx` | Add auth check, return AuthRequiredState when not logged in |
| `src/app/chat/[id]/page.tsx` | Add auth check, return AuthRequiredState when not logged in |

## Out of Scope

- Global auth context/provider (not needed for this feature)
- Web/browser auth (auth only works in Electron via IPC)
- Blocking app startup for auth check
