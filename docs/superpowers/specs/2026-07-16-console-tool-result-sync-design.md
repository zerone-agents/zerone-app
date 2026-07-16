# Console Tool Result Sync Adaptation

## Goal

Make cloud chat-history uploads pair tool results with tool uses in the control-panel UI without changing any local message flow.

## Scope

At the `/api/v1/chat/push` serialization boundary only, transform persisted local `tool_result` blocks from `tool_use_id` to the control-panel persisted field `toolUseId`. Preserve `content`, `is_error`, metadata, all non-tool blocks, plain-text messages, local SQLite content, SSE payloads, WebSocket snapshots, and local rendering.

## Validation

Add unit tests for sync payload conversion: paired tool use/result blocks, non-tool blocks, and malformed or plain-text message content. Verify the source transformation does not mutate the input message content.
