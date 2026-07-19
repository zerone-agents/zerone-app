# Session model display-name cache design

## Goal

Avoid briefly showing a session's raw LLM `modelId` while switching sessions before the provider catalogue has loaded. The selector should immediately show the previously resolved catalogue `displayName` when available.

## Scope

This change is presentation-only. It does not alter provider catalogue identity, session database schema, API request payloads, LLM model selection, or Console sync.

## Data model

`CachedSessionInfo` gains an optional `modelDisplayName` field. It is an in-memory session-cache hint only and is not persisted to SQLite or remote services.

## Data flow

1. When a session page has both session metadata and a resolved catalogue model option, it caches that option's display label as `modelDisplayName` alongside `model`, `providerId`, and `modelSelectionId`.
2. On a cache hit during session navigation, the page passes the cached display name to the chat model selector.
3. While provider model options are empty or the selected catalogue entry is unavailable, the selector renders the cached display name.
4. Once the catalogue arrives, the selector resolves its authoritative option using `(providerId, selectionId, modelId)` and replaces the cached hint with the option label.
5. If the cache contains no display name (legacy entries, cold load, or unknown model), the selector retains the current safe fallback: raw `modelId`.

## Consistency and errors

- A cached name may be stale after a remote rename; catalogue data always wins once loaded.
- A cached name never affects model selection, context-window calculation, or the model passed to the LLM.
- Model changes must update the cache hint so later switches do not show the previous alias name.

## Tests

Add focused coverage for selector label resolution:

- Uses cached display name before catalogue options load.
- Uses catalogue label once the exact option is present.
- Falls back to raw `modelId` when neither source provides a label.
