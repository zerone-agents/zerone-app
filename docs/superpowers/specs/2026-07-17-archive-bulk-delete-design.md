# Archive Bulk Delete Design

## Goal

Allow users to permanently delete multiple archived sessions from the Archives settings page in one confirmed operation.

## Interaction

- Archives gains a Select action that enters selection mode.
- Selection mode shows a checkbox for every archived session, a Select all control, the selected count, Cancel, and Delete selected.
- Select all applies to every archived session currently loaded in the page.
- Delete selected is disabled when no sessions are selected.
- Exiting selection mode clears the selection without changing archived sessions.

## Deletion flow

- Delete selected opens one destructive confirmation dialog.
- The dialog states the exact number of conversations that will be permanently deleted, including their messages.
- Confirming uses the existing `DELETE /api/chat/sessions/:id` endpoint once per selected session; no bulk-delete API is added.
- Successful deletions are removed from the visible archive list and the selected ID set.
- Failed deletions remain visible and selected, and the page presents an error message. A successful partial result is never rolled back.

## State boundaries

- Bulk deletion only affects sessions whose status is already `archived` and which are currently loaded by `ArchiveSection`.
- Individual Restore and permanent-delete controls remain available outside selection mode; selection mode replaces per-row actions with checkboxes.
- The existing permanent-delete confirmation remains the sole confirmation in individual mode; bulk mode has its own single confirmation.

## Tests

- Unit-test the pure bulk-delete result reducer: successful IDs are removed while failed IDs remain selected.
- Verify selection-mode helper behavior for select-all, clear, and selected-count semantics.
- Run TypeScript checks and the complete unit suite.

## Non-goals

- No server-side bulk-delete endpoint.
- No pagination or deletion of unloaded archived sessions.
- No undo after permanent deletion.
