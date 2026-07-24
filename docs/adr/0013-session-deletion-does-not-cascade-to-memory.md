# Session deletion does not cascade to memory

Deleting or purging a chat session never deletes or purges committed Memory Records. Memory Audit Events retain any now-unresolvable source identifiers without copying chat content; memory purge remains a separate memory-management operation.
