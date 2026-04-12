# Web Mode Authentication Design

**Date:** 2026-04-12
**Status:** Approved

## Overview

Add web mode authentication support for Yi-One, enabling login when running in browser-only mode (`npm run dev` without Electron). Uses browser OAuth redirect flow with localStorage token storage.

## Requirements

1. **Web mode login:** When `window.electronAPI` is unavailable, provide alternative authentication
2. **OAuth redirect:** Use browser redirect to OAuth backend, callback handled by API route
3. **Token storage:** localStorage (base64 encoded, suitable for development/debugging)
4. **Minimal changes:** Keep Electron mode unchanged, only add web-specific layer
5. **Same backend:** Use existing OAuth backend at `https://oauth.yioneai.cn:8443`

## Approach

Create a minimal web auth layer that mimics `electronAPI.auth` interface, allowing existing components (AuthGuard, AuthRequiredState) to work with minimal modifications.

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         Frontend Components                      │
│  AuthGuard.tsx → detect environment → electronAPI or webAuth    │
│  AuthRequiredState.tsx → login() → redirect or IPC              │
└─────────────────────────────────────────────────────────────────┘
                              │
        ┌─────────────────────┴─────────────────────┐
        │                                           │
   Electron Mode                               Web Mode
        │                                           │
┌───────┴───────┐                           ┌───────┴───────┐
│ electronAPI   │                           │ webAuth.ts    │
│ .auth.login() │                           │ .login()      │
│ .auth.getUser │                           │ .getUserInfo()│
│ via IPC       │                           │ via API fetch │
└───────┬───────┘                           └───────┬───────┘
        │                                           │
┌───────┴───────┐                           ┌───────┴───────┐
│ Electron Main │                           │ API Routes    │
│ auth-window.ts│                           │ /api/auth/*   │
│ auth.ts       │                           │               │
│ safeStorage   │                           │ localStorage  │
└───────────────┘                           └───────────────┘
        │                                           │
        └─────────────────────┬─────────────────────┘
                              │
                    ┌─────────┴─────────┐
                    │ OAuth Backend     │
                    │ oauth.yioneai.cn  │
                    │ :8443             │
                    └───────────────────┘
```

## Web Auth Flow

1. User clicks Login → AuthRequiredState.handleLogin()
2. Web mode detected → webAuth.login() called
3. GET `/api/auth/login` → returns OAuth URL with redirect_uri
4. Browser redirects to OAuth URL
5. OAuth backend completes authentication
6. Redirect to `/api/auth/callback?code=xxx&state=xxx`
7. API route: exchange code for token via backend `/auth/callback`
8. Store tokens in localStorage, redirect to `/`
9. AuthGuard checks localStorage → authenticated

## localStorage Data Structure

```typescript
interface WebAuthTokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;  // Unix timestamp (ms)
  user_info: UserInfo;
}

// Key: 'web_auth_tokens'
// Encoding: base64 (simple obfuscation for development)
```

## API Routes

| Route | Method | Description |
|-------|--------|-------------|
| `/api/auth/login` | GET | Returns OAuth login URL with redirect_uri |
| `/api/auth/callback` | GET | Handles OAuth callback, exchanges code, stores token, redirects |
| `/api/auth/logout` | POST | Clears localStorage, calls backend logout |
| `/api/auth/userinfo` | GET | Validates token, returns user info from localStorage or backend |

## Environment Detection

```typescript
// src/lib/web-auth.ts
export const isWebMode = typeof window !== 'undefined' && !window.electronAPI?.auth;
```

## Files to Create

| File | Purpose |
|------|---------|
| `src/lib/web-auth.ts` | Web auth core logic, mimics electronAPI.auth interface |
| `src/app/api/auth/login/route.ts` | Returns OAuth login URL |
| `src/app/api/auth/callback/route.ts` | OAuth callback handler |
| `src/app/api/auth/logout/route.ts` | Logout handler |

## Files to Modify

| File | Change |
|------|--------|
| `src/components/layout/AuthGuard.tsx` | Add web mode detection, use webAuth |
| `src/components/chat/AuthRequiredState.tsx` | Add web mode login redirect logic |

## Error Handling

| Scenario | Handling |
|----------|----------|
| OAuth callback fails | Show error message, redirect to login |
| Token expired | Clear localStorage, redirect to login |
| Network error | Show connection failed message |
| Invalid code | Show login failed message |

## Security Considerations

- localStorage is not secure against XSS attacks
- base64 encoding is obfuscation only, not encryption
- Suitable for development/debugging, NOT for production
- Production should use HttpOnly cookies or backend session management

## Reference

- Existing Electron auth: `electron/auth-window.ts`, `electron/auth.ts`
- OAuth backend: `https://oauth.yioneai.cn:8443`
- AuthGuard: `src/components/layout/AuthGuard.tsx`