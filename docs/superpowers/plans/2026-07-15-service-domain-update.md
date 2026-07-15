# Service Domain Update Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the default Agents API and official website YiOne domains with their Zerone domains.

**Architecture:** Preserve the existing environment-variable override and URL consumers. Change only the Agents API fallback host and the settings-page official website link, using a slash-free API base to match existing path concatenation.

**Tech Stack:** Electron 40, TypeScript, React 19, npm scripts

## Global Constraints

- Preserve the `AGENTS_API_URL` environment override.
- Store the Agents API default as `https://console.zerone.life` without a trailing slash.
- Store the official website link as `https://agent-use.zerone.life/`.
- Keep OAuth, CDN, API paths, synchronization behavior, and historical documents unchanged.

---

### Task 1: Update Service Domains

**Files:**
- Modify: `electron/config.ts:19`
- Modify: `src/components/settings/AboutSection.tsx:76`

**Interfaces:**
- Consumes: `process.env.AGENTS_API_URL?: string`
- Produces: `getAgentsApiUrl(): string` with `https://console.zerone.life` as the unconfigured default and an official website anchor pointing to `https://agent-use.zerone.life/`

- [ ] **Step 1: Confirm the old active values exist**

Run:

```bash
rg -n "middle-ground\.yioneai\.cn|www\.yioneai\.cn" electron/config.ts src/components/settings/AboutSection.tsx
```

Expected: two matches, one in each file.

- [ ] **Step 2: Replace the Agents API fallback**

Change `electron/config.ts` to:

```typescript
agentsApiUrl: process.env.AGENTS_API_URL || 'https://console.zerone.life',
```

- [ ] **Step 3: Replace the official website link**

Change `src/components/settings/AboutSection.tsx` to:

```tsx
{ href: 'https://agent-use.zerone.life/', icon: <Globe size={16} />, label: t('settings.officialWebsite') },
```

- [ ] **Step 4: Verify the active domain values**

Run:

```bash
rg -n "middle-ground\.yioneai\.cn|www\.yioneai\.cn|console\.zerone\.life|agent-use\.zerone\.life" electron/config.ts src/components/settings/AboutSection.tsx
```

Expected: exactly two matches, both using the Zerone domains.

- [ ] **Step 5: Run the complete test suite**

Run:

```bash
npm test
```

Expected: exit code 0 with all tests passing.

- [ ] **Step 6: Commit the implementation**

```bash
git add electron/config.ts src/components/settings/AboutSection.tsx
git commit -m "fix: update service domains"
```
