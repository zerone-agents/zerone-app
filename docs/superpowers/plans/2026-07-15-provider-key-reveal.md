# Provider Key Reveal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace masked remote provider keys with audited reveal responses before persisting the catalog locally.

**Architecture:** Add a dedicated authenticated Electron IPC handler for provider-key reveal. The client catalog synchronizer performs independent reveal operations and produces a new preset array before calling the existing local sync route.

**Tech Stack:** TypeScript, Electron IPC, React client code, node:test.

## Global Constraints

- Never log or return a plaintext API key from a local provider API.
- Continue catalog synchronization if any one reveal request fails.
- Use the configured Agents API URL and Electron-owned Bearer token only.

---

### Task 1: Add a dedicated authenticated reveal IPC

**Files:**
- Modify: `electron/main.ts`
- Modify: `electron/preload.ts`
- Modify: `src/types/electron.d.ts`

- [ ] Add `agents:reveal-provider-key(providerId: number)`, validate a positive integer id, and POST to the fixed reveal endpoint with the existing Authorization header.

### Task 2: Reveal keys during catalog synchronization

**Files:**
- Modify: `src/lib/ipc-fetch.ts`
- Modify: `src/lib/provider-catalog-client.ts`
- Test: `src/__tests__/unit/provider-catalog-client.test.ts`

- [ ] Write failing tests for successful POST reveal replacement and a failed reveal retaining the catalog value.
- [ ] Add a typed client wrapper around the dedicated reveal IPC and reveal each numeric preset id independently.
- [ ] Run the focused test red, then green, then the full verification suite.
