# Agent SDK 2.0.0 → 3.3.1

Published npm `latest` verified as 3.3.1 on 2026-09-05. Scope: issue #160 plus all intervening SDK changes. Both dependency files pin 3.3.1.

| SDK change | App adaptation or verification |
| --- | --- |
| #50: narrower compaction exports | App uses public `compactSessionStream`; no removed constants or internal imports. |
| #53: `enqueueNow` | Cron adapter returns a durable claim snapshot; `runNow` waits for completion. Manual claims persist with a null scheduled occurrence and do not consume scheduled runs. |
| #55: transcript timestamps | Rich-input integration test verifies serialization preserves content, IDs and timestamps, then resumes the saved session. |
| #58: SDK Cron shutdown barrier | App owns its SQLite coordinator/runtime instead of instantiating SDK CronService. Existing shutdown, timeout, sleep and admission tests remain applicable; no SDK file-lock lifecycle is used. |
| #65: tool-list wildcards | App delegation gate recognizes `*` and trailing-prefix wildcards. Policies now live under capabilities; SDK continues to apply allowlists to built-ins and denylists to the merged pool. |
| #62: `AgentInput` | Prompt builder returns the public type and passes it directly to `query`; no string cast. Text, images, ordinary files, mixed attachments, continuation and resume covered. |
| #69: offline Cron maintenance | No consumer: App uses SQLite storage, not the SDK file-backed maintenance runtime. |
| #73: isolated agent capabilities | Main, memory-summary, dreaming and configured child definitions migrate their policies. Child skills are explicitly materialized from their selected names; parent custom tools and MCP tools are not implicitly copied. Low-level tests use `RuntimeEnvironment` and the new resolver signature. |
| #75: protected-query default | App accepts the SDK default of four protected queries. |
| #79 / #82: sanitized MCP failures | Provided by the upgraded SDK; App diagnostics retain sanitized messages/fields and omit raw causes. |
| #84: query terminology | No `maxSessionTurns`, `protectedTurns`, old truncation helper or removed tuning-constant consumers remain. `maxTurns` remains the LLM iteration budget. |
| #88: stdio stderr policy | App config type and translation preserve `inherit` / `ignore`; omission uses SDK defaults. |
| #91 / #92: compaction result retention | Public compaction call remains compatible. App accepts four protected queries and two tool-result-protected queries; pruning and no-query guards are SDK-owned. |
| #78: diagnostics sink | Chat, background agents and structured queries inject an App sink at construction; child contexts remain attached. Debug/trace stay quiet and raw causes are not written. |
| #98: undefined query overrides | Inherited fix; continuation and resumed-session integration paths pass. |

Attachment storage and UI remain unchanged. Image integration verifies PNG conversion and 1536-pixel resizing. No new remote upload API or upload directory layout is introduced.

## Validation

- TypeScript and the production Turbopack build, including standalone dependency tracing.
- Electron compilation.
- 1172 `src` unit tests pass with the Node test runner's `--test-force-exit` option. The ordinary test command leaves processes alive in last-conversation-config, session-archive-api and session-model-selection tests.
- Four additional tests under `electron/ipc/__tests__/cron-handlers.test.ts` fail because their target `electron/ipc/cron-handlers.ts` is absent in the existing HEAD. These tests are outside the configured unit-test glob.
- Model integration uses an offline OpenAI-compatible streaming response; no live model or interactive UI smoke test was performed.
