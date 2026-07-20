# Global Default Model Selection ID Design

## Goal

Make the global default model identify a specific provider catalogue entry when
multiple entries share an LLM-facing `modelId`.

## Data model

The global settings store three related values:

- `default_model_provider`: provider identity.
- `default_model_selection_id`: provider-local catalogue identity.
- `default_model`: LLM-facing model name used only after the selected entry has
  been resolved.

The authoritative selection identity is `(default_model_provider,
default_model_selection_id)`. `default_model` is a consistency check and the
value sent to the agent runtime; it is not used to choose an alias.

## Save and load behavior

Selecting a global default in Settings saves all three values. The UI identifies
each option by its `selectionId`, so aliases with the same `modelId` remain
distinct.

When creating a new conversation or resolving a provider default, the app
looks up the entry by provider and `selectionId`. The entry is valid only when
its `modelId` equals the stored `default_model`. A valid entry supplies the
session's `model` and `model_selection_id`.

## Invalid and legacy settings

An old setting with no `default_model_selection_id` is ambiguous. It is cleared
instead of selecting the first entry with the same `modelId`. Settings are also
cleared when the provider disappears, the selection ID is absent from the
catalogue, or the matched entry's `modelId` has changed.

After clearing an invalid default, new conversations may use the existing
automatic first-available-model fallback, but that fallback must not be saved
as the user's explicit default.

All paths that clear a global default (automatic selection and provider
deletion) clear all three settings.

## Boundaries and audit

`selectionId` is used for catalogue/UI identity, persistence, exact matching,
and session metadata. `modelId` remains required for API and agent runtime
calls. Existing session selection, session PATCH, sync, selector display, and
context-window resolution already follow this division and need no behavior
change.

## Tests

Tests cover saving a default alias, bootstrapping a new session from that exact
alias, legacy/default mismatch cleanup, and preserving `modelId` as the
runtime-facing model value.
