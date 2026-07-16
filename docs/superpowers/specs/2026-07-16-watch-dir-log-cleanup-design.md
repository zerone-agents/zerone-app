# Watch Directory Log Cleanup

## Goal

Stop emitting routine `[watch-dir]` logs during normal directory watcher operation.

## Scope

Remove the four `console.log` calls in the watch-directory API route that report watcher startup, file events, event dispatch, and SSE delivery. Preserve error handling and externally observable SSE behavior.

## Validation

Add a unit test that asserts the route source contains no `[watch-dir]` marker, then run the relevant unit tests and type check.
