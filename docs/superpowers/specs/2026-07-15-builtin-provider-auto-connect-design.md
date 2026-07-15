# Builtin Provider Auto-connect Design

## Goal

On a fresh installation, automatically create the Zerone Working Plan builtin provider before the provider settings and model selector render their provider data.

## Scope

- Treat an empty `api_providers` table as an uninitialized provider configuration.
- Create the first builtin preset from the synchronized catalog exactly once when that condition is observed.
- Set the newly created provider as the default provider so new sessions resolve it without additional configuration.
- Perform the initialization from the provider service query path used by both `/api/providers` and `/api/providers/models`.

## Non-goals

- Do not overwrite an existing provider, default provider, or global default model.
- Do not add a network health check or alter the remote provider catalog sync flow.
- Do not change the explicit Connect button flow.

## Design

`ensureProviderExists()` remains the idempotent initialization boundary. When it creates a builtin provider, it will set that provider as the default provider. `getProviders()` and `getAllModelGroups()` will call it before reading provider records. This makes the settings page and the chat model selector observe the same initialized state on first load, rather than relying on a later request to `resolveProvider()`.

The existing `builtin_provider_dismissed` marker is intentionally not consulted: its current meaning is a record of a disconnected builtin provider, while an empty provider table is treated as requiring a usable baseline configuration.

## Error Handling

Provider routes retain their existing `try/catch` behavior. If no builtin catalog entry exists, initialization is a no-op and the API returns an empty provider list as it does today.

## Verification

Unit tests will prove that querying providers and querying model groups both initialize an empty database, preserve existing providers, and set the created builtin provider as default.
