# Stream Trace Log Cleanup

## Goal

Remove routine `[stream-trace]` output while retaining warning-level stream and WebSocket diagnostics.

## Scope

Delete only `console.log` calls whose message starts with `[stream-trace]` across the stream registry, WebSocket client/server, session stream manager, queue drainer, and visible-session hook. Preserve every `[stream-trace]` `console.warn` call and all control flow.

## Validation

Add a source-level unit test that scans the affected files for `[stream-trace]` `console.log` calls, then run unit tests and TypeScript type checking.
