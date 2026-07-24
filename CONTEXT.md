# Zerone Memory

Zerone Memory preserves durable knowledge for agent conversations across sessions, users, and working directories. It separates authoritative records from the human-readable views presented to users and agents.

## Language

**Memory Record**:
A versioned, durable unit of remembered knowledge with a stable identity, scope, content, and provenance.
_Avoid_: Memory line, Markdown entry

**Memory Scope**:
The visibility boundary of a Memory Record: global, user, or workspace.
_Avoid_: Target, bucket

For project and environment facts, workspace scope overrides global scope. User scope contains user preferences and does not override project facts.

**Workspace Identity**:
A stable identifier derived from one canonical absolute working directory, independent of its display name or storage filename. Moving or cloning a directory creates a new Workspace Identity.
_Avoid_: Escaped path, workspace filename

**Memory Projection**:
A read-only, human-readable Markdown representation derived from authoritative Memory Records; it is not the source of truth.
_Avoid_: Memory database, authoritative file

**Memory Editor**:
The structured UI for creating, updating, and deleting Memory Records through revision-aware commands.
_Avoid_: Markdown editor, direct file editor

**Memory Revision**:
The version of a Memory Record used to reject a mutation based on stale state. A rejected revision conflict requires an explicit reread and a new decision.
_Avoid_: Last write wins, automatic merge

**Memory Automation**:
An Agent-driven process, including conversation-time writing, Summary, and Dreaming, that may silently create, revise, or delete Memory Records within its granted scopes.
_Avoid_: Approval queue, candidate memory

**Injection Set**:
The bounded subset of Memory Records included in an Agent's prompt for a scope.
_Avoid_: All memory, permanent prompt

**Memory Archive**:
Durable, searchable Memory Records that are not in the Injection Set because of their lower current importance.
_Avoid_: Deleted memory, expired memory

**Summary**:
A workspace-local Memory Automation that condenses an inactive conversation only into its associated workspace scope.
_Avoid_: Global summarizer

**Dreaming**:
A cross-scope Memory Automation that consolidates, deduplicates, archives, and promotes Memory Records.
_Avoid_: Workspace summarizer

**Memory Audit Event**:
An immutable record of one Memory Record mutation, including its before and after values, revisions, actor, scope context, timestamp, and supporting message references.
_Avoid_: Footprint, mutable history

**Memory Projection Job**:
An idempotent post-commit task that renders Markdown from committed Memory Records without changing their authority or transaction outcome.
_Avoid_: File transaction, source-of-truth write

**Memory Source Reference**:
An optional session or message identifier attached to a Memory Audit Event as evidence. It may become unavailable when the source conversation is deleted without changing the record or event.
_Avoid_: Copied transcript, cascading memory ownership

**Memory Deletion**:
A reversible removal of a Memory Record from retrieval and injection that preserves its auditability.
_Avoid_: Forget, purge

**Memory Purge**:
An irreversible privacy operation that removes a Memory Record's content and audit payloads while retaining only non-identifying proof that the purge occurred.
_Avoid_: Delete, archive

**Memory Search**:
An explicit, scope-authorized query over active and archived Memory Records that returns a bounded set of identified results.
_Avoid_: Automatic archive injection, chat search

**Memory Importance**:
A durable score used with update time and record identity to deterministically select Memory Records for an Injection Set.
_Avoid_: Implicit prompt relevance, random selection

**Memory Budget**:
The fixed character limit for an Injection Set. It is measured in characters rather than model-specific tokens.
_Avoid_: Token budget, dynamic tokenizer limit

Each global scope, user scope, and workspace scope owns an independent Memory Budget.
