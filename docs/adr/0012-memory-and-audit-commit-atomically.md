# Memory and audit commit atomically

A Memory Record mutation and its Memory Audit Event commit in one SQLite transaction. Markdown is rendered later by an idempotent Memory Projection Job; projection failure may make the file stale but never reverses or replays committed authority data.
