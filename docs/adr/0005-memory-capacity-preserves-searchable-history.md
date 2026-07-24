# Memory capacity preserves searchable history

When an Injection Set reaches its budget, automation first removes explicitly superseded records, then merges duplicates, then archives lower-importance records; if it remains full, it rejects the new record. It must not evict the oldest record merely because it is old.
