# Cron Model Selection ID Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Preserve a Cron task's provider catalog selection identity from the dialog to headless execution.

**Architecture:** Extend the application-owned Cron task shape with `modelSelectionId`; persist it in SQLite and forward it through API and session creation. Catalog variants remain distinct by selection ID.

**Tech Stack:** TypeScript, SQLite, Next.js route handlers, React, node:test.

## Global Constraints

- Preserve compatibility with existing tasks that have no selection ID.
- Do not modify the Open Agent SDK's Cron type.

---

### Task 1: Preserve catalog variants

**Files:**
- Modify: `src/lib/provider-service.ts`
- Modify: `src/__tests__/unit/provider-service.test.ts`

- [ ] Add a failing test with two `k3` entries using different `selectionId` values.
- [ ] Verify both entries are returned, then change catalog deduplication to use `selectionId || modelId`.
- [ ] Run the provider service test.

### Task 2: Store the selection ID on Cron tasks

**Files:**
- Modify: `src/types/index.ts`
- Modify: `src/lib/cron/cron-storage.ts`
- Modify: `src/__tests__/unit/cron-service.test.ts`

- [ ] Add a failing persistence round-trip test for `modelSelectionId`.
- [ ] Add nullable `model_selection_id` migration, row mapping, and add/save/update support.
- [ ] Run the Cron storage/service tests.

### Task 3: Forward selection through API and execution

**Files:**
- Modify: `src/app/api/cron/route.ts`
- Modify: `src/lib/cron/headless-executor.ts`
- Modify: API and executor unit tests.

- [ ] Add failing tests for POST/PATCH and hidden-session request payloads.
- [ ] Forward `modelSelectionId` to storage and as `model_selection_id` when creating the hidden chat session.
- [ ] Run targeted tests.

### Task 4: Select variants in both Cron dialogs

**Files:**
- Modify: `src/lib/cron/model-selection.ts`
- Modify: `src/components/cron/CronTaskCreateDialog.tsx`
- Modify: `src/components/cron/CronTaskEditDialog.tsx`
- Modify: `src/__tests__/unit/cron-model-selection.test.ts`

- [ ] Add failing helper tests proving selection IDs distinguish same-model variants.
- [ ] Use provider ID plus selection ID for item keys and values; persist selected model and selection ID.
- [ ] Run targeted tests, typecheck, and Electron build.
