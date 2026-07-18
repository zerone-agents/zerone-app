# Session Archive Design

## Goal

Replace sidebar session deletion with reversible archiving. Archived sessions are managed from Settings, where users can restore them or permanently delete them.

## Scope

- Reuse the existing `chat_sessions.status` values: `active` and `archived`.
- Keep archived sessions, their messages, and related records intact until permanent deletion.
- Add an Archive section to Settings.
- Preserve the existing single-session `DELETE` endpoint for permanent deletion from the Archive section only.

## Data and API

`getAllSessions()` will return only visible active sessions (`hidden = 0` and `status = 'active'`). A dedicated archived-session query will return visible archived sessions, ordered by most recently updated first.

`PATCH /api/chat/sessions/:id` will accept `status: 'active' | 'archived'` and update the status. Archiving also clears `pinned`, so a restored session does not unexpectedly reappear in the pinned section.

`DELETE /api/chat/sessions/:id` remains a physical deletion. It is invoked only from the archive management UI and uses the existing SQLite foreign-key cascade behavior to remove dependent records.

## Sidebar behavior

- The sidebar action remains in the existing position but is labelled and tooled as Archive rather than Delete.
- Clicking it archives the session immediately, retaining the lightweight inline confirmation interaction currently used for deletion.
- The archived session is removed from the local list without waiting for polling.
- If it is the current route, navigation chooses the newest remaining active session in the same project; if none exists, it navigates to `/chat`.
- Local streaming/message queues for that session are cleared after a successful archive, matching the existing removal behavior.

## Archive settings section

Settings gains an Archive navigation entry and an `ArchiveSection` component.

- It loads archived sessions from the sessions API with an explicit archive status filter.
- Each row shows session title, project name (when available), and relative last-updated time.
- Restore changes status to active and refreshes the archive list.
- Permanent delete opens a destructive confirmation dialog that states it cannot be undone, then calls the existing `DELETE` endpoint and removes the row after success.
- An empty state explains that archived conversations appear there.

## Error handling

- API routes validate `status` and return 400 for values other than `active` or `archived`.
- Missing sessions return 404.
- UI actions keep their affected row disabled while a request is pending and leave it unchanged if the request fails.

## Internationalization

Add matching Chinese and English labels for archive, restore, permanent delete, archive management, confirmation text, and the empty state.

## Tests

- Unit tests for active versus archived session queries and status updates, including pin clearing on archive.
- API tests for filtering and status validation.
- Component-level or focused unit tests for sidebar archive navigation and archive management actions where existing test conventions support them.

## Non-goals

- No automatic archival or retention period.
- No bulk archive/restore/delete in this iteration.
- No change to hidden system sessions or their purpose.
