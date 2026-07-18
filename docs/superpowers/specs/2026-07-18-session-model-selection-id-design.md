# Session Model Selection ID Design

## Goal

Persist the exact provider-catalog model alias selected for a conversation when
multiple aliases share one LLM-facing `modelId`. The persisted identity must
survive session navigation, app restart, catalog reordering, and cloud sync.

## Contract

The control-panel provider API now returns this additive catalog shape:

```json
{
  "selectionId": "kimi-k3-2",
  "modelId": "kimi-k3",
  "displayName": "Kimi-K3 (1M)",
  "contextWindow": 1000000
}
```

`selectionId` is stable and provider-local. `modelId` remains the only value
sent to the LLM API.

## Data Model

Add nullable `model_selection_id` to `chat_sessions` and expose it as
`model_selection_id?: string` on `ChatSession` and session request types.

Database initialization includes the column for new installations. Existing
databases receive it through an idempotent `ALTER TABLE ... ADD COLUMN` step,
because the current `CREATE TABLE IF NOT EXISTS` schema installation does not
add new columns to an existing table.

The local provider-model entry exposes `selectionId`. Catalog entries use the
remote value; custom database-only models use their existing model ID as a
backward-compatible identity because duplicates are not supported there.

## Session Flow

1. The selector identifies an option with `(providerId, selectionId)`.
2. It sends `modelId` and `selectionId` when creating or updating a session.
3. The session stores `model` and `model_selection_id` separately.
4. The selector, context indicator, overflow guard, and display lookup resolve
   the exact entry by `selectionId`; the agent runtime receives `model` only.
5. Forked sessions copy `model_selection_id` alongside `model` and provider.

## Sync and Compatibility

`POST /api/v1/chat/push` receives an additive `model_selection_id` in each
session payload. The desktop sync engine includes it whenever present.

Sessions created before this change have no selection ID. They resolve by the
first catalog entry with the stored `modelId`. A missing remote `selectionId`
also falls back to `modelId`, preserving behavior with an older catalog.

No localStorage model-alias preference is used. It cannot synchronize or remain
stable across catalog changes.

## Tests

- catalog sync preserves remote `selectionId`, including duplicate `modelId`s;
- database migration and create/update/fork preserve `model_selection_id`;
- model selection resolves the selected alias's context window;
- sync payload includes the selection ID when set and remains compatible when
  absent.
