# Bash Command-Level Risk Mapping

## Context

`TOOL_RISK_LEVELS` in `permission-policy.ts` classifies `Bash` as `high` risk. All Bash invocations require the same high-level permission approval, even trusted CLI tools like `officecli` that are bundled and sandbox-safe.

## Goal

Allow specific Bash commands (starting with `officecli`) to be classified as `medium` risk, while all other Bash commands remain `high`.

## Design

### `BASH_COMMAND_RISK_MAP`

New constant in `permission-policy.ts`:

```typescript
const BASH_COMMAND_RISK_MAP: Record<string, RiskLevel> = {
  officecli: 'medium',
};
```

Key = first token of the Bash command string. Extensible: add more entries without code logic changes.

### `getRiskLevel` signature change

```typescript
// Before
getRiskLevel(toolName: string): RiskLevel

// After
getRiskLevel(toolName: string, input?: unknown): RiskLevel
```

When `toolName === 'Bash'` and `input` contains a `command` string:
1. Extract first token (split by whitespace, take `[0]`)
2. Look up in `BASH_COMMAND_RISK_MAP`
3. Return mapped level, or fall through to original tool-level logic (`high`)

### Callers updated (3 sites)

1. `createCanUseToolHandler` — pass `input` to `getRiskLevel(toolName, input)`
2. `src/lib/bridge/permission-broker.ts:206` — pass tool input
3. `src/app/api/chat/permission/route.ts:56` — pass tool input

### Tests

Update `src/__tests__/unit/permission-policy.test.ts`:
- `Bash` + `officecli ...` → `medium`
- `Bash` + `rm -rf /` → `high`
- `Bash` + no input → `high`

## Scope

- Only `permission-policy.ts` + test + 2 caller sites
- No UI changes
- No type changes
