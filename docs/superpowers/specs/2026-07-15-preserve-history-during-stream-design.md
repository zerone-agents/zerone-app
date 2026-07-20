# Preserve History During Stream Design

## Goal

Starting a new message stream must not remove the preceding, completed assistant reply from the conversation, so the viewport does not jump by the height of the prior turn.

## Scope

`MessageList` renders persisted conversation messages and a separate streaming placeholder. While a stream is active, the placeholder represents only the in-progress response. Persisted assistant messages remain visible until the normal completion refresh replaces the placeholder with the saved response.

## Chosen Approach

Remove the active-stream condition that hides the last persisted assistant message. Keep the existing automatic scroll behavior: a newly submitted message and its streaming placeholder continue to move the viewport to the conversation bottom.

This is preferred over adding a stream-to-message identifier because the current runtime protocol does not expose such an identifier, and it is unnecessary for avoiding the incorrect historical-message suppression.

## Error Handling

The existing finalized, stopped, and error snapshot paths remain unchanged. The change only affects the presentation of already-persisted assistant messages while a different generation is active.

## Verification

Add a unit-level source contract that proves the last assistant message is not conditionally suppressed by `isStreaming`, then run the full unit suite, typecheck, lint, and diff check.
