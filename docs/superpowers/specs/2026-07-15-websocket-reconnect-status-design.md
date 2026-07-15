# WebSocket Reconnect Status Design

## Goal

When the multiplexed chat WebSocket disconnects while a session is still running, the active chat must explicitly show that the client is reconnecting. The connection interruption must not change the backend runtime phase or imply that the LLM task failed.

## Current State

`chat-websocket-client.ts` already implements server-driven ping/pong handling, a 15-second liveness timeout, exponential-backoff reconnects, and resubscription with each session's latest sequence. It currently exposes only a boolean connected value. `ChatView` derives its running label from the session snapshot, so a transport interruption can leave the UI showing the last task status, such as Waiting, even though snapshot delivery has stopped.

## Design

### Connection state

The WebSocket client will expose a typed transport state:

- `connecting`: the initial connection is being established.
- `connected`: the socket is open and subscriptions are receiving data.
- `reconnecting`: a previously opened connection closed or failed and retry is scheduled or in progress.

The client will notify connection listeners only when this state changes. Opening the socket starts resubscription but does not by itself mark recovery complete. The first valid snapshot changes the transport to `connected`. An unexpected close after a successful connection changes it to `reconnecting`. The first connection remains `connecting` so a newly opened chat does not falsely report that a connection was lost.

### Recovery boundary

Socket open alone is not sufficient to clear the reconnecting indicator. After opening, the client resubscribes with `sinceSeq`, and the transport remains in recovery until the first valid `snapshot` is received for an active subscription. This prevents a brief false-connected state while the UI is still waiting for authoritative server state.

If several sessions share the socket, the first valid snapshot proves that the multiplexed connection and subscription protocol are functioning. Each visible session still renders only its own snapshot data.

### UI derivation

The session snapshot remains authoritative and is not mutated by connection changes. `ChatView` combines:

- an active or reconnecting session snapshot, and
- the WebSocket transport recovery state.

While both conditions hold, the normal task status is replaced with the localized text “Reconnecting…” / “正在重新连接…”. Existing streamed content, tool blocks, permission prompts, and the stop action remain visible and usable. Terminal sessions do not show a reconnecting label.

This keeps transport state out of the session store and avoids overwriting backend `statusText` values.

## Failure Handling

- Ping timeout closes the socket and enters reconnecting state.
- Connection errors use the existing exponential retry schedule.
- Resubscription continues to send the last accepted `sinceSeq` for each session.
- A malformed message does not end recovery; only a valid snapshot does.
- If no sessions remain subscribed, reconnect attempts stop as they do today.

## Testing

Unit tests will cover:

1. Initial connection state transitions from connecting to connected after the first valid snapshot.
2. An unexpected close transitions to reconnecting and schedules a retry.
3. Reopening the socket does not clear reconnecting until a valid snapshot arrives.
4. Resubscription preserves the latest `sinceSeq`.
5. The UI status derivation shows reconnecting only for an active visible session and preserves the normal status for terminal sessions.

## Out of Scope

- Changing the backend SSE idle watchdog.
- Treating a WebSocket disconnect as task failure.
- Persisting transport state in SQLite or the session snapshot store.
- Changing retry delays or server heartbeat intervals.
