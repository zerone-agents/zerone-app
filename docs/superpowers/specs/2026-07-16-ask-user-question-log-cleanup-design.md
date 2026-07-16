# AskUserQuestion Log Cleanup

## Goal

Stop emitting routine AskUserQuestion lifecycle logs, including user-provided answers.

## Scope

Remove normal-path console output from `agent-client.ts` and `question-registry.ts` for question registration, SSE delivery, waiting, resolution, and answers. Preserve question registration, SSE events, pending-question accounting, and answer resolution behavior.

## Validation

Add a source-level unit test asserting the removed diagnostic markers are absent, then run unit tests and TypeScript type checking.
