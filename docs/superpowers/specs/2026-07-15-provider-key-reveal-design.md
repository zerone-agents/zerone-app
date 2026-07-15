# Provider Key Reveal Design

## Goal

Synchronize usable, unmasked API keys for remote provider presets without exposing them through the settings UI.

## Data Flow

1. The renderer loads the provider catalog through Electron's authenticated `agents:fetch` IPC handler.
2. For every remote preset, the renderer calls a dedicated Electron `agents:reveal-provider-key` IPC handler with its numeric id.
3. Electron validates the numeric id and issues `POST /api/v1/admin/providers/:id/reveal-key` with its stored Bearer token.
4. A successful `data.apiKey` replaces that preset's masked `lockedApiKey` in the in-memory synchronization payload.
5. The local provider sync route persists the payload into SQLite. Existing provider APIs continue masking keys before returning them to the renderer.

## Error Handling

Each reveal request is independent. A failed reveal logs only its status and leaves the catalog's original key value unchanged, allowing other providers and the catalog sync to complete. The implementation never logs an API key.

## Security Constraints

- Electron attaches the stored JWT as a Bearer token; no token is exposed to renderer code.
- The IPC bridge exposes a dedicated reveal operation rather than a generic remote POST capability, validates the numeric provider id, and only sends the fixed reveal path to the configured Agents API URL.
- Full keys are never returned by `/api/providers` and are not logged.
- The remote service remains the audit authority for every successful reveal request.

## Verification

Unit tests cover the request method, successful key replacement, and failure fallback without exposing key values in log assertions.
