# Memory mutations use optimistic concurrency

Every update or delete names the Memory Record and its expected Memory Revision. If it is stale, the write is rejected with the current state; neither the UI nor automated agents silently overwrite or merge natural-language memory.
