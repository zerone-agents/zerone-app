# Replace @anthropic-ai/claude-agent-sdk with @codeany/open-agent-sdk

**Date**: 2026-04-09
**Status**: Approved

## Background

Replace `@anthropic-ai/claude-agent-sdk` (Anthropic's proprietary SDK that wraps the Claude Code CLI subprocess) with `@codeany/open-agent-sdk` (open-source, in-process agent SDK with no CLI dependency).

## Scope

8 source files + package.json need modification. No database schema changes. No i18n changes.

## Type Mapping

| Original (claude-agent-sdk) | Replacement (open-agent-sdk) | Notes |
|---|---|---|
| `query()` | `query()` | Same signature |
| `Options` | `AgentOptions` | Renamed |
| `SDKAssistantMessage` | `SDKAssistantMessage` | Same name |
| `SDKUserMessage` | `UserMessage` | Renamed |
| `SDKResultMessage` | `SDKResultMessage` | Same name |
| `SDKResultSuccess` | `SDKResultMessage` (check `subtype === 'success'`) | Merged into one type |
| `SDKPartialAssistantMessage` | `SDKPartialMessage` | Renamed |
| `stream_event` message type | `partial_message` message type | Renamed |
| `SDKSystemMessage` | `SDKSystemMessage` | `permission_mode` field (snake_case) |
| `SDKToolProgressMessage` | Removed | Feature removed |
| `Query` interface | `Agent` class | Renamed |
| `PermissionResult` | `CanUseToolResult` | Renamed |
| `PermissionUpdate` | `any` / custom interface | Not exported |
| `PermissionMode` | `PermissionMode` | Same, adds `auto` |
| `AgentDefinition` | `AgentDefinition` | Same name |
| `McpStdioServerConfig` | `McpStdioConfig` | Renamed |
| `McpSSEServerConfig` | `McpSseConfig` | Renamed |
| `McpHttpServerConfig` | `McpHttpConfig` | Renamed |
| `McpServerConfig` | `McpServerConfig` | Same name |
| `ModelInfo` | `ModelInfo` | Same name |
| `SlashCommand` | N/A | Removed, return empty |
| `AccountInfo` | N/A | Removed, return empty |
| `McpServerStatus` | N/A | Removed, return empty |
| `createSdkMcpServer`, `tool` | Same | Direct replacement |

## Per-File Changes

### 1. `package.json`
- Replace `@anthropic-ai/claude-agent-sdk` with `@codeany/open-agent-sdk`

### 2. `src/lib/claude-client.ts` (largest change)
- Replace all imports from `@anthropic-ai/claude-agent-sdk` → `@codeany/open-agent-sdk`
- `Options` → `AgentOptions`
- `SDKUserMessage` → `UserMessage`
- `SDKPartialAssistantMessage` → `SDKPartialMessage`
- `McpStdioServerConfig` → `McpStdioConfig`, etc.
- `stream_event` case → `partial_message` case with updated field access
- `systemPrompt: { type: 'preset', preset: 'claude_code' }` → `{ type: 'preset', preset: 'default' }`
- Remove `pathToClaudeCodeExecutable` option (no CLI dependency)
- Remove `allowDangerouslySkipPermissions` option
- Remove `findClaudePath()`, `resolveScriptFromCmd()`, related binary lookup logic
- Remove `stderr` callback option
- Remove `tool_progress` case block
- `canUseTool` callback: `(toolName, input, opts)` → `(tool, input)` without opts
- `SDKResultSuccess` → use `SDKResultMessage` with `subtype === 'success'`

### 3. `src/lib/agent-sdk-capabilities.ts` (simplified)
- `Query` → `Agent`
- Disable all capability queries (`supportedModels()`, `supportedCommands()`, `accountInfo()`, `mcpServerStatus()`)
- Remove `SlashCommand`, `AccountInfo`, `McpServerStatus` type imports; use local empty interfaces
- `captureCapabilities()` becomes a no-op
- All `getCached*()` functions return empty arrays/null

### 4. `src/lib/conversation-registry.ts`
- `Query` → `Agent`

### 5. `src/lib/agent-sdk-agents.ts`
- `AgentDefinition` → same, just change import path

### 6. `src/lib/widget-guidelines.ts`
- `createSdkMcpServer`, `tool` → same, just change import path

### 7. `src/lib/permission-registry.ts`
- `PermissionResult` → `CanUseToolResult`

### 8. `src/lib/bridge/permission-broker.ts`
- `PermissionUpdate` → remove import, use `unknown[]` for `updatedPermissions`

### 9. `src/app/api/chat/structured/route.ts`
- `query`, `Options`, `SDKResultSuccess` → `query`, `AgentOptions`, `SDKResultMessage`

### 10. `src/app/api/chat/permission/route.ts`
- `PermissionResult`, `PermissionUpdate` → `CanUseToolResult`, `unknown`

### 11. `src/app/api/chat/mode/route.ts`
- `PermissionMode` → same, just change import path

## Removed Features
- **Tool progress tracking**: No `SDKToolProgressMessage`, tool timeout auto-abort removed
- **CLI binary resolution**: No subprocess, no `.cmd` wrapper parsing
- **stderr capture**: No subprocess stderr to capture
- **Capability queries**: `supportedModels()`, `supportedCommands()`, `accountInfo()`, `mcpServerStatus()` disabled, return empty values

## Testing Plan
1. `npm run typecheck` — verify all type errors resolved
2. `npm run lint` — verify no lint issues
3. `npm run test:unit` — verify unit tests pass
4. Manual testing: `npm run dev` → create conversation, send message, verify streaming, tool execution, permissions
