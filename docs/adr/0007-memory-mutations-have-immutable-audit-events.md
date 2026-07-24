# Memory mutations have immutable audit events

Every Memory Record mutation appends a Memory Audit Event with complete before and after values, expected and committed revisions, actor, session and workspace context, timestamp, and supporting message references. Rollback is a new revision; Dreaming never removes audit events.
