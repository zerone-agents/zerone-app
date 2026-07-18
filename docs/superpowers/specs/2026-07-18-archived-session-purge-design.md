# Archived session permanent purge design

## Goal

Make permanent deletion from **Settings → Archives** remove every local resource
owned by the archived Zerone session, rather than only deleting its
`chat_sessions` row.

## Scope

The permanent-delete operation will remove, in this order:

1. The SDK transcript through `@zerone-agent/open-agent-sdk`'s
   `deleteSession(sdkSessionId)`, when the session has an SDK session ID.
2. The session-owned temporary workspace recorded in `workspace_directory`, but
   only when it resolves inside `~/.zerone/workspace/<zeroneSessionId>`.
3. In-memory/session-scoped runtime state: stream registry state, conversation
   state, pending questions, queued messages, permission approvals, and related
   transient caches.
4. Database state. `chat_sessions` is deleted last so existing foreign keys
   cascade messages, tasks, drafts, permission requests, media context events,
   and channel bindings. Tables without a foreign key to the session (such as
   outbound channel references and the FTS message index) are explicitly
   cleaned where necessary.

The operation applies only to sessions whose status is `archived`. User project
directories (`working_directory`) and any user-bound workspace are never
deleted. The desktop app currently does not upload local conversation history to
Console, so no remote deletion request belongs in this operation.

## Architecture

Introduce a server-only session purge service as the single lifecycle owner for
permanent deletion. `DELETE /api/chat/sessions/[id]` validates that the session
exists and is archived, then delegates to this service. The existing archive
single-delete and bulk-delete UI paths remain unchanged and therefore share the
same cleanup behavior automatically.

The purge service receives a complete `ChatSession` and performs idempotent
cleanup steps. Missing SDK transcripts or workspaces are successful no-ops.
Before removing a workspace, it canonicalizes the candidate path and the
approved workspace root, then requires the candidate to be exactly the
session's expected child directory. This prevents a malformed database value
from deleting an arbitrary directory.

## Failure behavior

The operation is fail-closed. If SDK transcript deletion, workspace deletion,
or a required runtime cleanup fails, the database record is retained and the API
returns an error. A retry can safely resume because already-completed file
operations are idempotent. The UI keeps the archived session visible and uses
its existing error state for both single and bulk deletion failures.

Database deletion is the final step. It runs in a transaction that removes any
non-cascading session references and then deletes `chat_sessions`; failure
rolls back those database changes.

## Runtime behavior

Archived sessions are normally idle. The purge service still defensively clears
all application-owned in-memory entries for the session so an old websocket or
pending callback cannot repopulate state after deletion. This cleanup does not
abort unrelated sessions.

## Tests

Automated coverage will establish that:

- a successful purge invokes SDK deletion, removes a safe temporary workspace,
  clears runtime state, and removes database records;
- a missing SDK transcript or workspace does not block deletion;
- an SDK or workspace cleanup failure retains the archived database row;
- an unsafe or user-bound workspace path is not removed;
- active sessions are rejected by the permanent-delete route;
- archive bulk deletion reports partial failures while successful sessions are
  removed.
