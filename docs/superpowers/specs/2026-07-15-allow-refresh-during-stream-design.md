# Allow Refresh During Streaming Design

## Goal

Allow the renderer page to reload while one or more chat sessions are actively streaming.

## Root Cause

`AppShell` registers a `beforeunload` handler whenever `activeStreamingSessions` is non-empty. The handler calls `preventDefault()` and assigns `returnValue`, causing Electron reload actions and browser refresh shortcuts to be blocked or confirmed. This protection belonged to the former renderer-owned stream architecture.

## Design

Remove only the `AppShell` effect that derives a `beforeunload` listener from `activeStreamingSessions`.

The backend Session Runtime remains the owner of active LLM streams. After reload, the renderer checks stream status, reconnects the multiplexed WebSocket, resubscribes with `sinceSeq`, and restores the authoritative snapshot. Refresh therefore does not stop or fail the backend task.

Window close, application quit, server shutdown, and Electron lifecycle handlers remain unchanged. This change does not introduce a new setting or confirmation dialog.

## Testing

Add a focused regression test that verifies `AppShell` no longer registers `beforeunload` based on active streaming sessions. Run the complete unit suite, typecheck, lint, and `git diff --check` before completion.

## Out of Scope

- Changing Electron close or quit behavior.
- Changing WebSocket reconnect or snapshot recovery.
- Changing backend SSE lifetime or idle watchdog behavior.
- Adding protection for unsaved non-streaming form data.
