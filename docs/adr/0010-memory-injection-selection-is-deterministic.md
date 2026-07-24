# Memory injection selection is deterministic

Each Memory Record has a Memory Importance score. For each scope, prompt construction selects records by `importance DESC`, `updatedAt DESC`, then `recordId ASC` until its budget is reached; automation may mutate importance, but rendering never asks a model to choose records.
