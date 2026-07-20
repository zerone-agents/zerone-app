# New Chat Provider Bootstrap Design

## Goal

Prevent a fresh installation from showing catalog models while rejecting the first message because New Chat cached provider availability before catalog synchronization completed.

## Decision

New Chat will use one client bootstrap operation. It will attempt to synchronize the remote provider catalog, then read the local model groups and select a default provider/model from that post-sync state. The page treats a non-empty provider ID and model as its send-ready condition.

The existing `/api/setup` provider count is not suitable as a send gate because it can be observed before catalog synchronization creates the builtin provider.

## Data Flow

`NewChatPage` → `bootstrapDefaultProvider()` → catalog sync (best effort) → `/api/providers/models` + global options → `{ model, provider_id, model_selection_id }` → page state and send readiness.

If remote synchronization is unavailable, the bootstrap still resolves existing local providers. If no valid model group exists, the message input remains disabled and sending reports the existing unavailable-provider copy.

## Validation

Unit tests will prove that bootstrap waits for catalog synchronization before reading model groups and that a returned provider/model is the source of the readiness decision. Existing provider catalog tests cover the IPC synchronization failure path.
