# Cron Execution Unread Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Cron toasts with persistent unread indicators for completed execution records.

**Architecture:** Add `read_at` to execution storage and expose read/count operations through API. React hooks derive task and navigation dots from server aggregates and mark only a selected terminal record read.

**Tech Stack:** TypeScript, SQLite, Next.js route handlers, React, node:test.

## Global Constraints

- Never clear unread state by opening Cron, Tools, or a task history.
- Existing executions migrate as read.
- No page-level Cron trigger toast remains.

---

### Task 1: Persist unread state

**Files:** `src/lib/db/migrations.ts`, `src/lib/db/cron.ts`, `src/types/index.ts`, database tests.

- [ ] Add failing migration and aggregate-count tests.
- [ ] Add `read_at`, terminal status policy, mark-read, per-task and total count queries.
- [ ] Run database tests.

### Task 2: Expose read and aggregate APIs

**Files:** Cron execution routes, `src/lib/cron/cron-service.ts`, API tests.

- [ ] Add failing route tests for read mutation and counts.
- [ ] Add `PATCH` read handling and unread-count endpoint/service method.
- [ ] Run API tests.

### Task 3: Render and clear indicators

**Files:** Cron client/hooks, task card/history, NavRail, AppShell, component tests.

- [ ] Add failing tests for terminal read behavior and toast removal.
- [ ] Reload unread aggregates on runtime events; mark only selected terminal records read.
- [ ] Render orange dots on records, cards, Crons, and Tools; remove `useCronScheduler` toast wiring.
- [ ] Run targeted tests, typecheck, and Electron build.
