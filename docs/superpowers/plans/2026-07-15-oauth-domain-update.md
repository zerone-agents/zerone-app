# OAuth Domain Update Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `https://oauth.zerone.life` the default OAuth backend and the documented example value.

**Architecture:** Preserve the existing environment-variable override and OAuth endpoint construction. Change only the fallback host in Electron configuration and the matching example environment value.

**Tech Stack:** Electron 40, TypeScript, npm scripts

## Global Constraints

- Keep all OAuth endpoint paths unchanged.
- Keep `AUTH_TENANT=default-tenant` unchanged.
- Keep the `yi-one://` callback protocol unchanged.
- Explicit `AUTH_BACKEND_URL` values must continue to override the fallback.

---

### Task 1: Update the Default OAuth Domain

**Files:**
- Modify: `electron/config.ts:18`
- Modify: `.env.example:5`

**Interfaces:**
- Consumes: `process.env.AUTH_BACKEND_URL?: string`
- Produces: `getBackendUrl(): string` and `getLoginWindowUrl(): string` with `https://oauth.zerone.life` as the unconfigured default host

- [ ] **Step 1: Confirm the old active values exist**

Run:

```bash
rg -n "oauth\.yioneai\.cn" electron/config.ts .env.example
```

Expected: two matches, one in each file.

- [ ] **Step 2: Replace the runtime fallback**

Change `electron/config.ts` to:

```typescript
backendUrl: process.env.AUTH_BACKEND_URL || 'https://oauth.zerone.life',
```

- [ ] **Step 3: Replace the example environment value**

Change `.env.example` to:

```dotenv
AUTH_BACKEND_URL=https://oauth.zerone.life
```

- [ ] **Step 4: Confirm active configuration is synchronized**

Run:

```bash
rg -n "oauth\.(yioneai\.cn|zerone\.life)" electron/config.ts .env.example
```

Expected: two active `oauth.zerone.life` matches. The commented local-development URLs remain unchanged.

- [ ] **Step 5: Run static verification**

Run:

```bash
npm run typecheck
```

Expected: exit code 0 with no TypeScript errors.

- [ ] **Step 6: Commit the implementation**

```bash
git add electron/config.ts .env.example
git commit -m "fix: update default OAuth domain"
```
