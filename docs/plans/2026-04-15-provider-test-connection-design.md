# Provider Test Connection — Design

## Goal

Before connecting a third-party provider, the user must test the connection. The "Connect" button is disabled until the test passes.

## Test Logic

1. Validate all `required` fields have values (client-side)
2. Send a minimal chat request to the remote API:
   - **anthropic protocol**: `POST {base_url}/v1/messages` with `x-api-key` header, `anthropic-version: 2023-06-01`
   - **openai protocol**: `POST {base_url}/chat/completions` with `Authorization: Bearer` header
   - Body: `{ model: firstDefaultModel, messages: [{role: "user", content: "hi"}], max_tokens: 5 }`
3. HTTP 200 = success; any other result = failure with error message
4. 15-second timeout

## API

**`POST /api/providers/test`**

Request:
```json
{
  "preset_key": "anthropic-thirdparty",
  "base_url": "https://api.anthropic.com",
  "api_key": "sk-...",
  "model": "claude-sonnet-4-20250514"
}
```

Response (success):
```json
{ "ok": true }
```

Response (failure):
```json
{ "ok": false, "error": "401 Unauthorized: invalid API key" }
```

Backend resolves protocol/authStyle from `provider-catalog.ts` via `preset_key`.

## UI Changes (PresetConnectDialog.tsx)

- New state: `testStatus: 'idle' | 'testing' | 'success' | 'error'`
- Button order: `[ Cancel ] [ Test ] [ Connect ]`
- Test button: validates required fields first, then calls API
- Connect button: `disabled={testStatus !== 'success'}`
- Test result shown below buttons with status colors
- Only shown for non-builtin presets

## Files

| File | Action |
|------|--------|
| `src/app/api/providers/test/route.ts` | New — test connection endpoint |
| `src/components/settings/PresetConnectDialog.tsx` | Modify — add Test button + state + Connect gate |
