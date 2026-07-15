# Stream Generation Synchronization Design

## Goal

Ensure a queued request in an existing session can render from sequence one immediately, even when frames from the completed request arrive after the new request starts.

## Root Cause

The stream runtime resets its per-session sequence for every request. The client clears its local sequence after the backend accepts a new request, but an in-flight snapshot from the previous runtime can arrive afterwards and restore the old, higher sequence. The client then drops every new-generation frame until its sequence exceeds the stale value.

## Design

Every WebSocket frame that participates in stream ordering carries the server runtime's `startedAt`. When a local stream generation begins, the client records that generation's minimum accepted `startedAt`. Before a received frame is allowed to advance the per-session sequence, the WebSocket client rejects frames whose `startedAt` is earlier than that boundary.

Snapshots already contain `startedAt`. The WebSocket server adds the same field to UI event frames, so old events cannot advance the sequence either. The stream manager sets the boundary when it creates a local generation and clears the sequence before it attaches or refreshes the WebSocket subscription.

## Data Flow

`startStream` creates a local generation → records its local start boundary and resets its sequence → subscribes to WS → backend creates a runtime with a later/equal `startedAt` → WS accepts only frames from that generation → the visible-session pump renders the authoritative snapshot.

`Reconnecting` remains exclusively a transport state: it is shown only after a WebSocket close/error and until a valid snapshot arrives on the replacement connection. A generation-ordering failure remains an active transport and must not masquerade as reconnection.

## Error Handling

Frames that omit `startedAt` retain compatibility and are processed normally. Frames carrying an earlier generation timestamp are ignored with a stream-trace warning and cannot update the accepted sequence. This makes stale delivery harmless without changing server runtime persistence or queue semantics.

## Tests

The WebSocket client test simulates a completed generation at a high sequence, starts a new generation, delivers the stale frame late, then verifies that a sequence-one snapshot from the new generation reaches the handler. The server test verifies UI event frames include their runtime `startedAt`.
