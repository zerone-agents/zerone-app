# Cron Model Selection ID Design

## Goal

Allow Cron tasks to select and execute distinct catalog entries that share a `modelId` by preserving their `selectionId` end to end.

## Data model

`model` remains the provider-facing model ID. `modelSelectionId` is the provider-catalog selection identity. A Cron task stores both with its `providerId`; existing tasks without `modelSelectionId` remain valid and resolve through the current provider fallback.

## Selection UI

Cron create and edit dialogs use a selection value derived from `providerId` and `selectionId`. This keeps React keys and Radix values unique while allowing multiple entries with the same `modelId`. Selecting an entry persists its model ID and selection ID.

## Persistence and execution

Add nullable `model_selection_id` to `cron_tasks`. Storage load, add, save, and update preserve it. The Cron API accepts it for POST and PATCH. The headless executor includes it when creating its hidden session so the existing chat runtime resolves the intended catalog entry.

## Catalog behavior

Catalog entries are not deduplicated by `modelId`; `selectionId` distinguishes valid variants. Only exact duplicate selection identities within a provider are suppressed when producing UI entries.

## Verification

Tests cover two catalog entries with the same `modelId` and different selection IDs, persistence round-trip, API forwarding, and hidden-session creation. Existing Cron and provider tests remain green.
