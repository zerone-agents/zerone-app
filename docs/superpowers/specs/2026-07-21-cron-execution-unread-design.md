# Cron Execution Unread Design

## Goal

Replace transient Cron trigger toasts with persistent unread indicators for completed executions that require user attention.

## State model

`cron_executions.read_at` is nullable. New terminal executions (`succeeded`, `failed`, `interrupted`, and `timeout`) retain `NULL`; non-terminal and skipped executions are never unread. A user marks one execution read only by selecting it in that task's history view. Existing executions migrate as read to avoid creating a backlog of historical notifications.

## UI

Each unread terminal execution has an orange dot beside its history row. A task card displays an orange dot when any of its executions are unread. The Crons sub-navigation item and its Tools parent display the same aggregate orange dot whenever at least one unread Cron execution exists. Opening a page, expanding Tools, or entering task history does not alter read state.

## Data flow

The database exposes unread counts grouped by task and globally. A Cron execution update broadcasts through the existing runtime WebSocket; client hooks reload aggregate data. Selecting an execution calls a dedicated read endpoint and refreshes history plus unread aggregates.

## Verification

Tests cover migrations, terminal-status unread policy, read mutation, aggregate counts, and client event mapping. Typecheck and Electron build remain green.
